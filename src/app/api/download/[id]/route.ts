import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import { logger } from '@/lib/logger'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

async function getAuthenticatedUserId(request: NextRequest) {
  const supabase = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll().map(({ name, value }) => ({ name, value }))
      },
    },
  })

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  if (error) {
    logger.error('Failed to verify Supabase session', { error })
    return null
  }

  return user?.id ?? null
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: imageId } = await params

    if (!imageId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(imageId)) {
      return NextResponse.json(
        { error: 'A valid image ID is required' },
        { status: 400 }
      )
    }

    const userId = await getAuthenticatedUserId(request)

    if (!userId) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      )
    }

    // Get the image record to find the coloring page URL
    const { data: image, error: fetchError } = await supabaseAdmin
      .from('images')
      .select('*')
      .eq('id', imageId)
      .single()

    if (fetchError || !image) {
      logger.error('Image not found', fetchError)
      return NextResponse.json(
        { error: 'Image not found' },
        { status: 404 }
      )
    }

    if (image.user_id !== userId) {
      logger.warn('User attempted to download an image they do not own', {
        imageId,
        ownerId: image.user_id,
        requesterId: userId,
      })
      return NextResponse.json(
        { error: 'You do not have permission to download this image' },
        { status: 403 }
      )
    }

    if (!image.coloring_page_url) {
      return NextResponse.json(
        { error: 'Coloring page not ready yet' },
        { status: 404 }
      )
    }

    // Fetch the image from Supabase storage
    const response = await fetch(image.coloring_page_url)
    
    if (!response.ok) {
      throw new Error('Failed to fetch image from storage')
    }

    const imageBuffer = await response.arrayBuffer()
    const fileName = `coloring-page-${image.name.replace(/\.[^/.]+$/, '')}.png`

    // Return the image with proper download headers
    return new NextResponse(imageBuffer, {
      headers: {
        'Content-Type': 'image/png',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': imageBuffer.byteLength.toString(),
      },
    })

  } catch (error) {
    logger.error('Download API Error', error)
    return NextResponse.json(
      { 
        error: error instanceof Error ? error.message : 'Failed to download image',
        success: false 
      },
      { status: 500 }
    )
  }
}