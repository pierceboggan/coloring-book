import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import { logger } from '@/lib/logger'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
const coloringPageFilePattern = /^coloring-page-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/i
const imageIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest) {
  let body: unknown

  try {
    body = await request.json()
  } catch (error) {
    logger.warn('Invalid JSON requesting coloring-page signed URLs', { error })
    return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 })
  }

  if (
    typeof body !== 'object'
    || body === null
    || !Array.isArray((body as { imageIds?: unknown }).imageIds)
    || (body as { imageIds: unknown[] }).imageIds.length > 100
    || !(body as { imageIds: unknown[] }).imageIds.every(
      (imageId) => typeof imageId === 'string' && imageIdPattern.test(imageId)
    )
  ) {
    return NextResponse.json({ error: 'A list of valid image IDs is required' }, { status: 400 })
  }

  const imageIds = Array.from(new Set((body as { imageIds: string[] }).imageIds))
  if (imageIds.length === 0) {
    return NextResponse.json({ urls: {} })
  }

  const sessionClient = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll().map(({ name, value }) => ({ name, value }))
      },
    },
  })
  const { data: { user }, error: authError } = await sessionClient.auth.getUser()

  if (authError || !user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }

  const { data: images, error: imagesError } = await supabaseAdmin
    .from('images')
    .select('id, user_id, coloring_page_url')
    .in('id', imageIds)
    .eq('user_id', user.id)

  if (imagesError) {
    logger.error('Failed to verify image ownership for signed URLs', { error: imagesError })
    return NextResponse.json({ error: 'Unable to load images' }, { status: 500 })
  }

  if (!images || images.length !== imageIds.length) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const urls: Record<string, string> = {}
  for (const image of images) {
    const path = image.coloring_page_url
    const pathPrefix = `coloring-pages/${user.id}/`
    if (!path?.startsWith(pathPrefix) || !coloringPageFilePattern.test(path.slice(pathPrefix.length))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { data, error } = await supabaseAdmin.storage
      .from('coloring-pages')
      .createSignedUrl(path, 60 * 60)

    if (error || !data?.signedUrl) {
      logger.error('Failed to sign coloring-page URL', { error, imageId: image.id })
      return NextResponse.json({ error: 'Unable to access coloring page' }, { status: 500 })
    }

    urls[image.id] = data.signedUrl
  }

  return NextResponse.json({ urls })
}
