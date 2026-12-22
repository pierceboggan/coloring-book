import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import * as Sentry from '@sentry/nextjs'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import { logger } from '@/lib/logger'
import {
  isPhotobookStoragePath,
  PHOTOBOOK_SIGNED_URL_TTL_SECONDS,
  PHOTOBOOK_STORAGE_BUCKET,
} from '@/lib/photobook/storage'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
const JOB_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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
  return Sentry.startSpan(
    {
      op: 'photobook.job_status',
      name: 'GET /api/photobook-jobs/[id]',
    },
    async (span) => {
      try {
        const { id: jobId } = await params

        if (!JOB_ID_PATTERN.test(jobId)) {
          span.setStatus({ code: 2, message: 'invalid_argument' })
          return NextResponse.json({ error: 'Invalid job ID' }, { status: 400 })
        }

        const userId = await getAuthenticatedUserId(request)
        if (!userId) {
          span.setStatus({ code: 2, message: 'unauthenticated' })
          return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
        }

        span.setAttribute('photobook.jobId', jobId)
        span.setAttribute('photobook.userId', userId)

        const { data: job, error } = await supabaseAdmin
          .from('photobook_jobs')
          .select('*')
          .eq('id', jobId)
          .eq('user_id', userId)
          .maybeSingle()

        if (error) {
          span.setStatus({ code: 2, message: 'internal_error' })
          logger.error('Failed to fetch photobook job', { error, jobId, userId })
          throw error
        }

        if (!job) {
          span.setStatus({ code: 2, message: 'not_found' })
          return NextResponse.json({ error: 'Photobook job not found' }, { status: 404 })
        }

        let downloadUrl: string | null = null
        if (job.status === 'completed') {
          if (!job.pdf_path || !isPhotobookStoragePath(job.pdf_path)) {
            throw new Error('Completed photobook job has an invalid storage path')
          }

          const { data, error: signedUrlError } = await supabaseAdmin.storage
            .from(PHOTOBOOK_STORAGE_BUCKET)
            .createSignedUrl(job.pdf_path, PHOTOBOOK_SIGNED_URL_TTL_SECONDS)

          if (signedUrlError) {
            throw signedUrlError
          }
          if (!data?.signedUrl) {
            throw new Error('Failed to create photobook download URL')
          }
          downloadUrl = data.signedUrl
        }

        return NextResponse.json({
          id: job.id,
          status: job.status,
          title: job.title,
          processedCount: job.processed_count ?? 0,
          totalCount: job.total_count ?? 0,
          downloadUrl,
          error: job.error_message,
          createdAt: job.created_at,
          startedAt: job.started_at,
          completedAt: job.completed_at,
        })
      } catch (error) {
        span.setStatus({ code: 2, message: 'internal_error' })
        logger.error('Error fetching photobook job status', { error })
        Sentry.captureException(error)
        return NextResponse.json(
          {
            error: error instanceof Error ? error.message : 'Failed to fetch photobook job status',
          },
          { status: 500 }
        )
      }
    }
  )
}
