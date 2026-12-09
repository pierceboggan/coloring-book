import { NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import {
  countRecentPromptRemixGenerations,
  getDailyPromptRemixGenerationLimit,
  getPromptRemixJobForUser,
  processPromptRemixJob,
} from '@/lib/prompt-remix-jobs'
import { getAuthenticatedUser } from '@/lib/api-auth'
import { createRateLimiter, rateLimitExceededResponse } from '@/lib/rate-limit'
import { logger } from '@/lib/logger'

const resumeRateLimiter = createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000 })
const DAY_MS = 24 * 60 * 60 * 1000

interface PromptRemixResumeContext {
  params: {
    jobId: string
  }
}

export async function POST(request: NextRequest, { params }: PromptRemixResumeContext) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'POST /api/prompt-remix/[jobId]/resume',
    },
    async (span) => {
      try {
        span.setAttribute('jobId', params.jobId)

        const user = await getAuthenticatedUser(request)
        if (!user) {
          return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 })
        }

        const rateLimit = resumeRateLimiter.check(user.id)
        if (!rateLimit.allowed) {
          return rateLimitExceededResponse(rateLimit.retryAfterSeconds)
        }

        const ownedJob = await getPromptRemixJobForUser(params.jobId, user.id)

        if (!ownedJob) {
          return NextResponse.json({ success: false, error: 'Job not found' }, { status: 404 })
        }

        if (ownedJob.status === 'failed') {
          // Resuming re-runs unfinished prompts, which spends provider credits again.
          const pendingGenerations = (ownedJob.results ?? []).filter(result => result.status !== 'succeeded').length
          const dailyLimit = getDailyPromptRemixGenerationLimit()
          const recentGenerations = await countRecentPromptRemixGenerations(user.id, new Date(Date.now() - DAY_MS))

          if (recentGenerations + pendingGenerations > dailyLimit) {
            return rateLimitExceededResponse(
              60 * 60,
              `Daily remix limit reached (${dailyLimit} generations per 24 hours). Please try again later.`,
            )
          }
        }

        const job = await processPromptRemixJob(ownedJob.id)

        if (!job) {
          return NextResponse.json({ success: false, error: 'Job not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true, job })
      } catch (error) {
        logger.error('Failed to resume prompt remix job', { error, jobId: params.jobId })
        Sentry.captureException(error)
        return NextResponse.json(
          { success: false, error: 'Unable to resume prompt remix job' },
          { status: 500 }
        )
      }
    }
  )
}
