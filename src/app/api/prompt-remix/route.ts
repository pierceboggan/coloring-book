import { NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import { isImageGenerationProvider } from '@/lib/openai'
import {
  MAX_PROMPT_LENGTH,
  MAX_PROMPTS_PER_JOB,
  countRecentPromptRemixGenerations,
  createPromptRemixJob,
  getDailyPromptRemixGenerationLimit,
  processPromptRemixJob,
} from '@/lib/prompt-remix-jobs'
import { getAuthenticatedUser } from '@/lib/api-auth'
import { assertApprovedImageUrl, ImageSourceError } from '@/lib/image-source'
import { createRateLimiter, rateLimitExceededResponse } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

const jobCreationRateLimiter = createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 })
const DAY_MS = 24 * 60 * 60 * 1000

function errorResponse(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status })
}

function parsePrompts(body: Record<string, unknown>): string[] | string {
  const raw = body.prompts !== undefined ? body.prompts : (body.remixPrompt !== undefined ? [body.remixPrompt] : [])

  if (!Array.isArray(raw) || raw.some(prompt => typeof prompt !== 'string')) {
    return 'Prompts must be strings.'
  }

  const prompts = (raw as string[]).map(prompt => prompt.trim()).filter(Boolean)

  if (prompts.length === 0) {
    return 'Missing required field: either remixPrompt or prompts array is required.'
  }

  if (prompts.length > MAX_PROMPTS_PER_JOB) {
    return `Too many prompts: maximum ${MAX_PROMPTS_PER_JOB} prompts allowed per request.`
  }

  if (prompts.some(prompt => prompt.length > MAX_PROMPT_LENGTH)) {
    return `Each prompt must be ${MAX_PROMPT_LENGTH} characters or fewer.`
  }

  return prompts
}

export async function POST(request: NextRequest) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'POST /api/prompt-remix',
    },
    async (span) => {
      try {
        const user = await getAuthenticatedUser(request)

        if (!user) {
          return errorResponse('Authentication required', 401)
        }

        const rateLimit = jobCreationRateLimiter.check(user.id)
        if (!rateLimit.allowed) {
          return rateLimitExceededResponse(rateLimit.retryAfterSeconds)
        }

        let body: Record<string, unknown>
        try {
          const parsed: unknown = await request.json()
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return errorResponse('Request body must be a JSON object', 400)
          }
          body = parsed as Record<string, unknown>
        } catch {
          return errorResponse('Request body must be valid JSON', 400)
        }

        const imageId = typeof body.imageId === 'string' ? body.imageId.trim() : ''
        const provider = isImageGenerationProvider(body.provider) ? body.provider : undefined
        // The remix playground generates throwaway previews; only the variants flow saves to the image.
        const saveVariants = body.saveVariants !== false

        span.setAttribute('hasImageId', Boolean(imageId))
        span.setAttribute('imageProvider', provider ?? 'default')

        if (!imageId) {
          return errorResponse('Missing required field: imageId is required.', 400)
        }

        const prompts = parsePrompts(body)
        if (typeof prompts === 'string') {
          return errorResponse(prompts, 400)
        }

        span.setAttribute('promptCount', prompts.length)

        const { data: image, error: imageError } = await supabaseAdmin
          .from('images')
          .select('id, user_id, original_url')
          .eq('id', imageId)
          .maybeSingle()

        if (imageError) {
          throw imageError
        }

        if (!image || image.user_id !== user.id) {
          logger.warn('Prompt remix requested for an image the user does not own', {
            imageId,
            userId: user.id,
          })
          return errorResponse('Image not found', 404)
        }

        try {
          await assertApprovedImageUrl(image.original_url)
        } catch (error) {
          if (error instanceof ImageSourceError) {
            logger.warn('Rejected prompt remix image source', { imageId, reason: error.message })
            return errorResponse('Image source is not allowed.', 400)
          }
          throw error
        }

        const dailyLimit = getDailyPromptRemixGenerationLimit()
        const recentGenerations = await countRecentPromptRemixGenerations(user.id, new Date(Date.now() - DAY_MS))

        if (recentGenerations + prompts.length > dailyLimit) {
          return rateLimitExceededResponse(
            60 * 60,
            `Daily remix limit reached (${dailyLimit} generations per 24 hours). Please try again later.`,
          )
        }

        const job = await createPromptRemixJob({
          userId: user.id,
          imageId: saveVariants ? image.id : undefined,
          imageUrl: image.original_url,
          prompts,
          provider,
        })

        span.setAttribute('jobId', job.id)

        void processPromptRemixJob(job.id).catch((error) => {
          logger.error('Prompt remix job processing failed', { error, jobId: job.id })
          Sentry.captureException(error)
        })

        return NextResponse.json({
          success: true,
          job,
        })
      } catch (error) {
        Sentry.captureException(error)
        logger.error('Prompt remix error', { error })
        return errorResponse('Failed to generate prompt remix', 500)
      }
    }
  )
}
