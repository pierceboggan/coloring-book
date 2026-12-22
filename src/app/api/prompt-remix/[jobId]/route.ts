import { NextRequest, NextResponse } from 'next/server'
import { getPromptRemixJob } from '@/lib/prompt-remix-jobs'
import { logger } from '@/lib/logger'
import * as Sentry from '@sentry/nextjs'
import { getPromptRemixUserId } from '@/lib/prompt-remix-auth'

interface PromptRemixJobRouteContext {
  params: Promise<{
    jobId: string
  }>
}

export async function GET(request: NextRequest, { params }: PromptRemixJobRouteContext) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'GET /api/prompt-remix/[jobId]',
    },
    async (span) => {
      const { jobId } = await params
      try {
        span.setAttribute('jobId', jobId)

        const userId = await getPromptRemixUserId(request)
        if (!userId) {
          return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 })
        }

        const job = await getPromptRemixJob(jobId, userId)

        if (!job) {
          return NextResponse.json({ success: false, error: 'Job not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true, job })
      } catch (error) {
        logger.error('Failed to fetch prompt remix job', { error, jobId })
        Sentry.captureException(error)
        return NextResponse.json(
          { success: false, error: 'Unable to fetch prompt remix job' },
          { status: 500 }
        )
      }
    }
  )
}
