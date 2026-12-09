import { NextRequest, NextResponse } from 'next/server'
import { after } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import {
  enqueuePhotobookJob,
  processPhotobookQueue,
} from '@/lib/photobook/queue'
import { MAX_PHOTOBOOK_PAGES } from '@/lib/photobook/types'
import type { PhotobookImage, PhotobookJobPayload } from '@/lib/photobook/types'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getAuthenticatedUserId } from '@/lib/server-auth'
import { logger } from '@/lib/logger'

type PhotobookImageRow = {
  id: string
  user_id: string
  name: string | null
  coloring_page_url: string | null
  status: string
  archived_at: string | null
}

// Accept `imageIds`, or the legacy `images: [{ id }]` shape. Client-provided URLs are ignored.
function extractImageIds(body: Record<string, unknown>): string[] | null {
  const rawIds = Array.isArray(body.imageIds)
    ? body.imageIds
    : Array.isArray(body.images)
      ? body.images.map(image =>
          image && typeof image === 'object' ? (image as Record<string, unknown>).id : undefined
        )
      : null

  if (!rawIds || !rawIds.every(id => typeof id === 'string' && id)) {
    return null
  }

  return Array.from(new Set(rawIds as string[]))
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
          span.setStatus({ code: 2, message: 'unauthenticated' })
          return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
        }

        let body: Record<string, unknown>
        try {
          body = await request.json()
        } catch {
          span.setStatus({ code: 2, message: 'invalid_argument' })
          return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400 })
        }

        if (body?.userId !== undefined && body.userId !== null && body.userId !== userId) {
          span.setStatus({ code: 2, message: 'permission_denied' })
          return NextResponse.json(
            { error: 'You do not have permission to create photobooks for this user' },
            { status: 403 }
          )
        }

        const imageIds = extractImageIds(body ?? {})
        const title = typeof body?.title === 'string' && body.title.trim() ? body.title.trim() : 'My Coloring Book'

        span.setAttribute('photobook.imageCount', imageIds?.length ?? 0)
        span.setAttribute('photobook.hasTitle', Boolean(title))
        span.setAttribute('photobook.userId', userId)

        if (!imageIds || imageIds.length === 0) {
          span.setStatus({ code: 2, message: 'invalid_argument' })
          return NextResponse.json(
            { error: 'No images provided' },
            { status: 400 }
          )
        }

        if (imageIds.length > MAX_PHOTOBOOK_PAGES) {
          span.setStatus({ code: 2, message: 'invalid_argument' })
          return NextResponse.json(
            { error: `Photobooks are limited to ${MAX_PHOTOBOOK_PAGES} pages` },
            { status: 400 }
          )
        }

        const { data: rows, error: imagesError } = await supabaseAdmin
          .from('images')
          .select('id, user_id, name, coloring_page_url, status, archived_at')
          .in('id', imageIds)

        if (imagesError) {
          throw new Error('Failed to load photobook images')
        }

        const rowsById = new Map(
          ((rows ?? []) as PhotobookImageRow[]).map(row => [row.id, row])
        )

        const images: PhotobookImage[] = []
        for (const id of imageIds) {
          const row = rowsById.get(id)

          if (!row || row.user_id !== userId) {
            logger.warn('❌ Rejected photobook with images not owned by user', { userId })
            span.setStatus({ code: 2, message: 'permission_denied' })
            return NextResponse.json(
              { error: 'You do not have permission to use one or more of these images' },
              { status: 403 }
            )
          }

          if (row.status !== 'completed' || !row.coloring_page_url || row.archived_at) {
            span.setStatus({ code: 2, message: 'invalid_argument' })
            return NextResponse.json(
              { error: 'All photobook images must be completed, unarchived coloring pages' },
              { status: 400 }
            )
          }

          images.push({
            id: row.id,
            name: row.name ?? 'Coloring page',
            coloring_page_url: row.coloring_page_url,
          })
        }

        const payload: PhotobookJobPayload = {
          images,
          title,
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