import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getAuthenticatedUserId } from '@/lib/server-auth'
import { logger } from '@/lib/logger'

type DownloadableImage = {
  id: string
  user_id: string
  name: string | null
  coloring_page_url: string | null
}

function buildDownloadFileName(imageName: string | null | undefined): string {
  const baseName = (imageName ?? '')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 100)

  return `coloring-page-${baseName || 'image'}.png`
}

function isExpired(expiresAt: string | null): boolean {
  if (!expiresAt) return false
  const expiresDate = new Date(expiresAt)
  if (Number.isNaN(expiresDate.getTime())) return false
  return expiresDate.getTime() < Date.now()
}

async function isSharedInAlbum(shareCode: string, imageId: string): Promise<boolean> {
  const { data: album, error } = await supabaseAdmin
    .from('family_albums')
    .select('id, expires_at, downloads_enabled')
    .eq('share_code', shareCode)
    .single()

  if (error || !album) {
    return false
  }

  if (isExpired(album.expires_at) || album.downloads_enabled === false) {
    return false
  }

  const { data: albumImage, error: albumImageError } = await supabaseAdmin
    .from('album_images')
    .select('image_id')
    .eq('album_id', album.id)
    .eq('image_id', imageId)
    .maybeSingle()

  return !albumImageError && Boolean(albumImage)
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const imageId = params.id

    if (!imageId) {
      return NextResponse.json(
        { error: 'Image ID is required' },
        { status: 400 }
      )
    }

    const shareCode = request.nextUrl.searchParams.get('shareCode')
    const userId = shareCode ? null : await getAuthenticatedUserId(request)

    if (!shareCode && !userId) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    const { data: image, error: fetchError } = await supabaseAdmin
      .from('images')
      .select('id, user_id, name, coloring_page_url')
      .eq('id', imageId)
      .single<DownloadableImage>()

    if (fetchError || !image) {
      logger.error('Image not found', fetchError)
      return NextResponse.json(
        { error: 'Image not found' },
        { status: 404 }
      )
    }

    const authorized = shareCode
      ? await isSharedInAlbum(shareCode, image.id)
      : image.user_id === userId

    if (!authorized) {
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

    const response = await fetch(image.coloring_page_url)

    if (!response.ok) {
      throw new Error('Failed to fetch image from storage')
    }

    const imageBuffer = await response.arrayBuffer()
    const fileName = buildDownloadFileName(image.name)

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
      { error: 'Failed to download image', success: false },
      { status: 500 }
    )
  }
}