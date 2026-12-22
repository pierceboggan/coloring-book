import { createServerClient } from '@supabase/ssr'
import { NextRequest, NextResponse } from 'next/server'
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
    logger.error('Failed to verify Supabase session', error)
    return null
  }

  return user?.id ?? null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim())
}

export async function POST(request: NextRequest) {
  logger.info('API route /api/family-albums called')

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { error: 'Request body must be valid JSON' },
      { status: 400 }
    )
  }

  if (!isRecord(body)) {
    return NextResponse.json(
      { error: 'A valid title and imageIds array are required' },
      { status: 400 }
    )
  }

  const {
    title,
    description,
    imageIds,
    coverImageId,
    expiresAt,
    commentsEnabled,
    downloadsEnabled,
  } = body

  if (
    typeof title !== 'string' ||
    !title.trim() ||
    !isStringArray(imageIds) ||
    imageIds.length === 0 ||
    new Set(imageIds).size !== imageIds.length ||
    (description !== undefined && description !== null && typeof description !== 'string') ||
    (coverImageId !== undefined &&
      coverImageId !== null &&
      (typeof coverImageId !== 'string' || !imageIds.includes(coverImageId))) ||
    (expiresAt !== undefined && expiresAt !== null && typeof expiresAt !== 'string') ||
    (commentsEnabled !== undefined && typeof commentsEnabled !== 'boolean') ||
    (downloadsEnabled !== undefined && typeof downloadsEnabled !== 'boolean')
  ) {
    return NextResponse.json(
      { error: 'A valid title, imageIds array, and album options are required' },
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

  const parsedExpiresAt = expiresAt !== undefined && expiresAt !== null
    ? new Date(expiresAt)
    : null
  if (parsedExpiresAt && Number.isNaN(parsedExpiresAt.getTime())) {
    return NextResponse.json(
      { error: 'Invalid expiration date' },
      { status: 400 }
    )
  }

  try {
    const { data: ownedImages, error: ownershipError } = await supabaseAdmin
      .from('images')
      .select('id')
      .in('id', imageIds)
      .eq('user_id', userId)

    if (ownershipError) {
      logger.error('Failed to verify album image ownership', ownershipError)
      throw new Error(`Failed to verify image ownership: ${ownershipError.message}`)
    }

    if (!ownedImages || ownedImages.length !== imageIds.length) {
      return NextResponse.json(
        { error: 'You do not have permission to add one or more images to this album' },
        { status: 403 }
      )
    }

    const shareCode = generateShareCode()
    logger.info('Creating family album in database...')

    const { data: albumData, error: albumError } = await supabaseAdmin
      .from('family_albums')
      .insert({
        title: title.trim(),
        description: description ?? '',
        user_id: userId,
        share_code: shareCode,
        created_at: new Date().toISOString(),
        cover_image_id: coverImageId ?? null,
        expires_at: parsedExpiresAt ? parsedExpiresAt.toISOString() : null,
        comments_enabled: commentsEnabled ?? true,
        downloads_enabled: downloadsEnabled ?? true,
      })
      .select()
      .single()

    if (albumError) {
      logger.error('Failed to create album', albumError)
      throw new Error(`Failed to create album: ${albumError.message}`)
    }

    const albumImageInserts = imageIds.map(imageId => ({
      album_id: albumData.id,
      image_id: imageId,
      created_at: new Date().toISOString(),
    }))

    const { error: imageError } = await supabaseAdmin
      .from('album_images')
      .insert(albumImageInserts)

    if (imageError) {
      logger.error('Failed to add images to album', imageError)
      throw new Error(`Failed to add images to album: ${imageError.message}`)
    }

    logger.info('Family album created successfully')

    return NextResponse.json({
      success: true,
      album: {
        id: albumData.id,
        title: albumData.title,
        description: albumData.description,
        shareCode: albumData.share_code,
        shareUrl: `${process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'}/album/${albumData.share_code}`,
        coverImageId: albumData.cover_image_id,
        expiresAt: albumData.expires_at,
        commentsEnabled: albumData.comments_enabled,
        downloadsEnabled: albumData.downloads_enabled,
      },
    })
  } catch (error) {
    logger.error('Error creating family album', error)
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to create family album',
        success: false,
      },
      { status: 500 }
    )
  }
}

export async function GET(request: NextRequest) {
  const userId = await getAuthenticatedUserId(request)
  if (!userId) {
    return NextResponse.json(
      { error: 'Authentication required' },
      { status: 401 }
    )
  }

  try {
    logger.info('Fetching family albums for authenticated user', userId)

    const { data: albums, error } = await supabaseAdmin
      .from('family_albums')
      .select(`
        *,
        album_images (
          images (
            id,
            name,
            original_url,
            coloring_page_url,
            status
          )
        )
      `)
      .eq('user_id', userId)
      .order('created_at', { ascending: false })

    if (error) {
      logger.error('Failed to fetch albums', error)
      throw new Error(`Failed to fetch albums: ${error.message}`)
    }

    logger.info('Fetched albums', albums?.length || 0)
    return NextResponse.json({
      success: true,
      albums: albums || [],
    })
  } catch (error) {
    logger.error('Error fetching family albums', error)
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to fetch family albums',
        success: false,
      },
      { status: 500 }
    )
  }
}

function generateShareCode(): string {
  return Math.random().toString(36).substring(2, 15) +
    Math.random().toString(36).substring(2, 15)
}
