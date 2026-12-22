import { createServerClient } from '@supabase/ssr'
import { after, NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import {
  enqueuePhotobookJob,
  processPhotobookQueue,
} from '@/lib/photobook/queue'
import type { PhotobookImage, PhotobookJobPayload } from '@/lib/photobook/types'
import type { Database } from '@/lib/supabase'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

const MAX_PHOTOBOOK_IMAGES = 20
const IMAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

interface PhotobookRequest {
  imageIds: string[]
  title: string
}

function isPhotobookRequest(value: unknown): value is PhotobookRequest {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const body = value as Record<string, unknown>
  return typeof body.title === 'string'
    && Array.isArray(body.imageIds)
    && body.imageIds.length > 0
    && body.imageIds.every((id) => typeof id === 'string' && IMAGE_ID_PATTERN.test(id))
    && new Set(body.imageIds).size === body.imageIds.length
}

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

export async function POST(request: NextRequest) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'POST /api/generate-photobook',
    },
    async (span) => {
      logger.info('API route /api/generate-photobook called')

      try {
        const userId = await getAuthenticatedUserId(request)
        if (!userId) {
          return NextResponse.json(
            { error: 'Authentication required' },
            { status: 401 }
          )
        }

        let requestBody: unknown
        try {
          requestBody = await request.json()
        } catch (error) {
          logger.warn('Failed to parse photobook request body', { error })
          return NextResponse.json(
            { error: 'Request body must be valid JSON' },
            { status: 400 }
          )
        }

        if (!isPhotobookRequest(requestBody)) {
          return NextResponse.json(
            { error: 'A title and a non-empty list of unique image IDs are required' },
            { status: 400 }
          )
        }

        if (requestBody.imageIds.length > MAX_PHOTOBOOK_IMAGES) {
          return NextResponse.json(
            { error: `A photobook can contain at most ${MAX_PHOTOBOOK_IMAGES} pages` },
            { status: 400 }
          )
        }

        const { data: imageRows, error: imageError } = await supabaseAdmin
          .from('images')
          .select('id, user_id, name, coloring_page_url, status')
          .in('id', requestBody.imageIds)

        if (imageError) {
          logger.error('Failed to verify photobook image ownership', { error: imageError })
          throw new Error('Failed to verify selected images')
        }

        if (imageRows?.some((image) => image.user_id !== userId)) {
          return NextResponse.json(
            { error: 'You do not have permission to use one or more selected images' },
            { status: 403 }
          )
        }

        if (!imageRows || imageRows.length !== requestBody.imageIds.length) {
          return NextResponse.json(
            { error: 'One or more selected images could not be found' },
            { status: 404 }
          )
        }

        if (imageRows.some((image) => image.status !== 'completed' || !image.coloring_page_url)) {
          return NextResponse.json(
            { error: 'All selected images must have completed coloring pages' },
            { status: 400 }
          )
        }

        const imagesById = new Map(imageRows.map((image) => [image.id, image]))
        const images: PhotobookImage[] = requestBody.imageIds.map((imageId) => {
          const image = imagesById.get(imageId)
          if (!image) throw new Error('Verified photobook image was not found')

          return {
            id: image.id,
            name: image.name,
            coloring_page_url: image.coloring_page_url,
          }
        })

        span.setAttribute('photobook.imageCount', images.length)
        span.setAttribute('photobook.hasTitle', Boolean(requestBody.title.trim()))

        const payload: PhotobookJobPayload = {
          images,
          title: requestBody.title.trim() || 'My Coloring Book',
          userId,
        }

        const job = await enqueuePhotobookJob(payload)
        span.setAttribute('photobook.jobId', job.id)
        span.setAttribute('photobook.queuedAt', job.created_at)

        after(async () => {
          try {
            await processPhotobookQueue()
          } catch (workerError) {
            logger.error('Photobook worker failed', { error: workerError, jobId: job.id })
            Sentry.captureException(workerError)
          }
        })

        return NextResponse.json({
          success: true,
          jobId: job.id,
          status: job.status,
          pollUrl: `/api/photobook-jobs/${job.id}`,
          totalCount: images.length,
        })
      } catch (error) {
        span.setStatus({ code: 2, message: 'internal_error' })
        logger.error('Error generating photobook', { error })
        Sentry.captureException(error)
        return NextResponse.json(
          {
            error: error instanceof Error ? error.message : 'Failed to generate photobook',
            success: false,
          },
          { status: 500 }
        )
      }
    }
  )
}
