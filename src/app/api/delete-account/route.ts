import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

function getSupabaseStorageOrigin(): string {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!supabaseUrl) {
    throw new Error('Supabase storage URL is not configured')
  }

  return new URL(supabaseUrl).origin
}

function extractStoragePath(
  url: string | null,
  userId: string,
  storageOrigin: string
): string | null {
  if (!url) {
    return null
  }

  try {
    const parsedUrl = new URL(url)
    if (parsedUrl.username || parsedUrl.password) {
      return null
    }

    const encodedSegments = parsedUrl.pathname.split('/').filter(Boolean)
    const pathSegments = encodedSegments.map((segment) => decodeURIComponent(segment))
    const objectIndex = pathSegments.indexOf('object')
    if (objectIndex < 0) {
      return null
    }
    const objectType = pathSegments[objectIndex + 1]
    const bucket = pathSegments[objectIndex + 2]
    const objectSegments = pathSegments.slice(objectIndex + 3)

    if (
      parsedUrl.origin !== storageOrigin ||
      pathSegments.slice(0, objectIndex).join('/') !== 'storage/v1' ||
      !['public', 'sign', 'authenticated'].includes(objectType) ||
      bucket !== 'images' ||
      objectSegments.length < 3 ||
      objectSegments[0] !== 'users' ||
      objectSegments[1] !== userId ||
      objectSegments.some((segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        segment.includes('/') ||
        segment.includes('\\')
      )
    ) {
      return null
    }

    return objectSegments.join('/')
  } catch {
    return null
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization') || request.headers.get('Authorization')

    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Missing or invalid authorization header' }, { status: 401 })
    }

    const accessToken = authHeader.slice('Bearer '.length).trim()

    if (!accessToken) {
      return NextResponse.json({ error: 'Access token is required' }, { status: 401 })
    }

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(accessToken)

    if (userError || !user) {
      logger.error('Failed to verify user before account deletion', { error: userError })
      return NextResponse.json({ error: 'Unable to verify user session' }, { status: 401 })
    }

    const userId = user.id

    logger.info('Deleting account for user', { userId, email: user.email })
    const storageOrigin = getSupabaseStorageOrigin()

    const { data: userImages, error: fetchImagesError } = await supabaseAdmin
      .from('images')
      .select('id, original_url, coloring_page_url')
      .eq('user_id', userId)

    if (fetchImagesError) {
      logger.error('Failed to fetch user images before deletion', { error: fetchImagesError, userId })
      return NextResponse.json({ error: 'Unable to fetch user assets' }, { status: 500 })
    }

    const storagePaths = Array.from(
      new Set(
        (userImages ?? [])
          .flatMap((image) => [
            extractStoragePath(image.original_url, userId, storageOrigin),
            extractStoragePath(image.coloring_page_url, userId, storageOrigin),
          ])
          .filter((path): path is string => Boolean(path))
      )
    )

    if (storagePaths.length > 0) {
      const { error: storageRemoveError } = await supabaseAdmin.storage.from('images').remove(storagePaths)
      if (storageRemoveError) {
        logger.error('Failed to remove storage assets during account deletion', { error: storageRemoveError, userId })
        return NextResponse.json({ error: 'Unable to remove stored images' }, { status: 500 })
      }
    }

    const { error: deleteImagesError } = await supabaseAdmin.from('images').delete().eq('user_id', userId)

    if (deleteImagesError) {
      logger.error('Failed to delete database records during account deletion', { error: deleteImagesError, userId })
      return NextResponse.json({ error: 'Unable to remove image records' }, { status: 500 })
    }

    const { error: deleteUserError } = await supabaseAdmin.auth.admin.deleteUser(userId)

    if (deleteUserError) {
      logger.error('Failed to delete auth user during account deletion', { error: deleteUserError, userId })
      return NextResponse.json({ error: 'Unable to delete user account' }, { status: 500 })
    }

    logger.info('Account deletion completed successfully', { userId })

    return NextResponse.json({ success: true })
  } catch (error) {
    logger.error('Account deletion failed with unexpected error', { error })
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to delete account' },
      { status: 500 }
    )
  }
}
