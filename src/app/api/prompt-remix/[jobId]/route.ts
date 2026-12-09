import { NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import { getPromptRemixJobForUser } from '@/lib/prompt-remix-jobs'
import { getAuthenticatedUser } from '@/lib/api-auth'
import { createRateLimiter, rateLimitExceededResponse } from '@/lib/rate-limit'
import { logger } from '@/lib/logger'

// Clients poll every 2 seconds, so allow steady polling while blocking floods.
const statusRateLimiter = createRateLimiter({ limit: 120, windowMs: 60 * 1000 })

interface PromptRemixJobRouteContext {
  params: {
    jobId: string
  }
}

export async function GET(request: NextRequest, { params }: PromptRemixJobRouteContext) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'GET /api/prompt-remix/[jobId]',
    },
    async (span) => {
      try {
        span.setAttribute('jobId', params.jobId)

        const user = await getAuthenticatedUser(request)
        if (!user) {
          return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 })
        }

        const rateLimit = statusRateLimiter.check(user.id)
        if (!rateLimit.allowed) {
          return rateLimitExceededResponse(rateLimit.retryAfterSeconds)
        }

        const job = await getPromptRemixJobForUser(params.jobId, user.id)

        if (!job) {
          return NextResponse.json({ success: false, error: 'Job not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true, job })
      } catch (error) {
        logger.error('Failed to fetch prompt remix job', { error, jobId: params.jobId })
        Sentry.captureException(error)
        return NextResponse.json(
          { success: false, error: 'Unable to fetch prompt remix job' },
          { status: 500 }
        )
      }
    }
  )
}
