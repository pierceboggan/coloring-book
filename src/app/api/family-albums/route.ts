import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getAuthenticatedUserId } from '@/lib/server-auth'
import { logger } from '@/lib/logger'

type CreateAlbumBody = {
  title?: unknown
  description?: unknown
  imageIds?: unknown
  userId?: unknown
  coverImageId?: unknown
  expiresAt?: unknown
  commentsEnabled?: unknown
  downloadsEnabled?: unknown
}

async function findUnownedImageIds(userId: string, imageIds: string[]): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from('images')
    .select('id')
    .eq('user_id', userId)
    .in('id', imageIds)

  if (error) {
    throw new Error(`Failed to verify image ownership: ${error.message}`)
  }

  const ownedIds = new Set((data ?? []).map((row: { id: string }) => row.id))
  return imageIds.filter(id => !ownedIds.has(id))
}

export async function POST(request: NextRequest) {
  logger.info('API route /api/family-albums called')

  try {
    const userId = await getAuthenticatedUserId(request)

    if (!userId) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    let body: CreateAlbumBody
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 })
    }

    const {
      title,
      description,
      imageIds,
      userId: requestedUserId,
      coverImageId,
      expiresAt,
      commentsEnabled,
      downloadsEnabled,
    } = body ?? {}

    if (requestedUserId !== undefined && requestedUserId !== null && requestedUserId !== userId) {
      return NextResponse.json(
        { error: 'You do not have permission to create albums for this user' },
        { status: 403 }
      )
    }

    if (
      typeof title !== 'string' ||
      !title.trim() ||
      !Array.isArray(imageIds) ||
      imageIds.length === 0 ||
      !imageIds.every(id => typeof id === 'string' && id)
    ) {
      return NextResponse.json(
        { error: 'Title and imageIds are required' },
        { status: 400 }
      )
    }

    if (coverImageId !== undefined && coverImageId !== null && typeof coverImageId !== 'string') {
      return NextResponse.json({ error: 'Invalid cover image' }, { status: 400 })
    }

    const uniqueImageIds = Array.from(new Set(imageIds as string[]))
    const idsToVerify = coverImageId && !uniqueImageIds.includes(coverImageId)
      ? [...uniqueImageIds, coverImageId]
      : uniqueImageIds

    const unownedIds = await findUnownedImageIds(userId, idsToVerify)
    if (unownedIds.length > 0) {
      logger.warn('❌ Rejected family album with images not owned by user', {
        userId,
        unownedCount: unownedIds.length,
      })
      return NextResponse.json(
        { error: 'You do not have permission to use one or more of these images' },
        { status: 403 }
      )
    }

    const parsedExpiresAt = typeof expiresAt === 'string' && expiresAt ? new Date(expiresAt) : null

    if (parsedExpiresAt && Number.isNaN(parsedExpiresAt.getTime())) {
      return NextResponse.json(
        { error: 'Invalid expiration date' },
        { status: 400 }
      )
    }

    const shareCode = generateShareCode()

    logger.info('Creating family album in database...')

    const { data: albumData, error: albumError } = await supabaseAdmin
      .from('family_albums')
      .insert({
        title: title.trim(),
        description: typeof description === 'string' ? description : '',
        user_id: userId,
        share_code: shareCode,
        created_at: new Date().toISOString(),
        cover_image_id: coverImageId || null,
        expires_at: parsedExpiresAt ? parsedExpiresAt.toISOString() : null,
        comments_enabled: typeof commentsEnabled === 'boolean' ? commentsEnabled : true,
        downloads_enabled: typeof downloadsEnabled === 'boolean' ? downloadsEnabled : true,
      })
      .select()
      .single()

    if (albumError || !albumData) {
      logger.error('Failed to create album', albumError)
      throw new Error('Failed to create album')
    }

    logger.info('Adding images to album...')

    const albumImageInserts = uniqueImageIds.map(imageId => ({
      album_id: albumData.id,
      image_id: imageId,
      created_at: new Date().toISOString()
    }))

    const { error: imageError } = await supabaseAdmin
      .from('album_images')
      .insert(albumImageInserts)

    if (imageError) {
      logger.error('Failed to add images to album', imageError)
      await supabaseAdmin.from('family_albums').delete().eq('id', albumData.id)
      throw new Error('Failed to add images to album')
    }

    logger.info('✅ Family album created successfully')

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
      }
    })

  } catch (error) {
    logger.error('Error creating family album', error)
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to create family album',
        success: false
      },
      { status: 500 }
    )
  }
}

export async function GET(request: NextRequest) {
  try {
    const userId = await getAuthenticatedUserId(request)

    if (!userId) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    const requestedUserId = request.nextUrl.searchParams.get('userId')
    if (requestedUserId && requestedUserId !== userId) {
      return NextResponse.json(
        { error: 'You do not have permission to view these albums' },
        { status: 403 }
      )
    }

    logger.info('Fetching family albums for user', userId)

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
      throw new Error('Failed to fetch albums')
    }

    logger.info('Fetched albums', albums?.length || 0)

    return NextResponse.json({
      success: true,
      albums: albums || []
    })

  } catch (error) {
    logger.error('Error fetching family albums', error)
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to fetch family albums',
        success: false
      },
      { status: 500 }
    )
  }
}

function generateShareCode(): string {
  return Math.random().toString(36).substring(2, 15) +
         Math.random().toString(36).substring(2, 15)
}