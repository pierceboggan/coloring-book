import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

const STORAGE_BUCKET = 'images'
const PHOTOBOOK_STORAGE_BUCKET = 'photobooks'
const PHOTOBOOK_STORAGE_PATH_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i

function extractStoragePath(url: string | null, expectedBucket = STORAGE_BUCKET): string | null {
  if (!url) {
    return null
  }

  try {
    const parsedUrl = new URL(url)
    const pathSegments = parsedUrl.pathname.split('/').filter(Boolean)
    const storageOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL
      ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin
      : null
    const objectIndex = pathSegments.indexOf('object')
    const objectType = pathSegments[objectIndex + 1]
    const bucket = pathSegments[objectIndex + 2]

    if (
      objectIndex === -1 ||
      parsedUrl.origin !== storageOrigin ||
      pathSegments.slice(0, objectIndex).join('/') !== 'storage/v1' ||
      !objectType ||
      !['public', 'sign', 'authenticated'].includes(objectType) ||
      bucket !== expectedBucket ||
      objectIndex + 3 >= pathSegments.length
    ) {
      return null
    }

    const objectPath = decodeURIComponent(pathSegments.slice(objectIndex + 3).join('/'))
    return objectPath || null
  } catch (error) {
    logger.warn('Skipping invalid storage URL during account deletion', { error })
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

    const { data: userImages, error: fetchImagesError } = await supabaseAdmin
      .from('images')
      .select('id, original_url, coloring_page_url, variant_urls')
      .eq('user_id', userId)

    if (fetchImagesError) {
      logger.error('Failed to fetch user images before deletion', { error: fetchImagesError, userId })
      return NextResponse.json({ error: 'Unable to fetch user assets' }, { status: 500 })
    }

    const { data: regenerations, error: fetchRegenerationsError } = await supabaseAdmin
      .from('image_regenerations')
      .select('original_coloring_page_url, regenerated_coloring_page_url')
      .eq('user_id', userId)

    if (fetchRegenerationsError) {
      logger.error('Failed to fetch user image variants before deletion', { error: fetchRegenerationsError, userId })
      return NextResponse.json({ error: 'Unable to fetch user assets' }, { status: 500 })
    }

    const { data: photobookJobs, error: fetchPhotobookJobsError } = await supabaseAdmin
      .from('photobook_jobs')
      .select('pdf_path, pdf_url')
      .eq('user_id', userId)

    if (fetchPhotobookJobsError) {
      logger.error('Failed to fetch user photobook jobs before deletion', { error: fetchPhotobookJobsError, userId })
      return NextResponse.json({ error: 'Unable to fetch user assets' }, { status: 500 })
    }

    const { data: photobooks, error: fetchPhotobooksError } = await supabaseAdmin
      .from('photobooks')
      .select('pdf_url')
      .eq('user_id', userId)

    if (fetchPhotobooksError) {
      logger.error('Failed to fetch user photobooks before deletion', { error: fetchPhotobooksError, userId })
      return NextResponse.json({ error: 'Unable to fetch user assets' }, { status: 500 })
    }

    const storagePaths = Array.from(new Set([
      ...(userImages ?? []).flatMap((image) => [
        extractStoragePath(image.original_url),
        extractStoragePath(image.coloring_page_url),
        ...(image.variant_urls ?? []).map(extractStoragePath),
      ]),
      ...(regenerations ?? []).flatMap((regeneration) => [
        extractStoragePath(regeneration.original_coloring_page_url),
        extractStoragePath(regeneration.regenerated_coloring_page_url),
      ]),
      ...(photobookJobs ?? []).flatMap((job) => [
        job.pdf_path?.startsWith(`photobooks/photobook-${userId}-`) &&
        job.pdf_path.split('/').length === 2 &&
        job.pdf_path.endsWith('.pdf') &&
        !job.pdf_path.split('/').includes('..')
          ? job.pdf_path
          : null,
        extractStoragePath(job.pdf_url),
      ]),
      ...(photobooks ?? []).map((photobook) => extractStoragePath(photobook.pdf_url)),
    ].filter((path): path is string => Boolean(path))))

    const photobookStoragePaths = Array.from(new Set([
      ...(photobookJobs ?? []).flatMap((job) => [
        job.pdf_path && PHOTOBOOK_STORAGE_PATH_PATTERN.test(job.pdf_path) ? job.pdf_path : null,
        extractStoragePath(job.pdf_url, PHOTOBOOK_STORAGE_BUCKET),
      ]),
      ...(photobooks ?? []).flatMap((photobook) => [
        photobook.pdf_url && PHOTOBOOK_STORAGE_PATH_PATTERN.test(photobook.pdf_url)
          ? photobook.pdf_url
          : null,
        extractStoragePath(photobook.pdf_url, PHOTOBOOK_STORAGE_BUCKET),
      ]),
    ].filter((path): path is string => Boolean(path))))

    if (storagePaths.length > 0) {
      const { error: storageRemoveError } = await supabaseAdmin.storage.from(STORAGE_BUCKET).remove(storagePaths)
      if (storageRemoveError) {
        logger.error('Failed to remove storage assets during account deletion', { error: storageRemoveError, userId })
        return NextResponse.json({ error: 'Unable to remove stored images' }, { status: 500 })
      }
    }

    if (photobookStoragePaths.length > 0) {
      const { error: storageRemoveError } = await supabaseAdmin.storage
        .from(PHOTOBOOK_STORAGE_BUCKET)
        .remove(photobookStoragePaths)
      if (storageRemoveError) {
        logger.error('Failed to remove photobook assets during account deletion', { error: storageRemoveError, userId })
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
