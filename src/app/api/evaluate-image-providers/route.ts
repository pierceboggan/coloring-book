import { NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import {
  ImageDetailLevel,
  ImageGenerationProvider,
  createDefaultColoringPrompt,
  evaluateImageProviders,
  isImageGenerationProvider,
} from '@/lib/openai'
import { getAuthenticatedUser, isAdminUser } from '@/lib/api-auth'
import { assertApprovedImageUrl, ImageSourceError } from '@/lib/image-source'
import { createRateLimiter, rateLimitExceededResponse } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

const MAX_PROMPT_LENGTH = 4000

// Each evaluation calls every requested provider, so keep the burst small.
const evaluationRateLimiter = createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000 })

interface EvaluationRequestBody {
  imageId?: string
  imageUrl?: string
  prompt?: string
  age?: number
  detail?: ImageDetailLevel | string
  providers?: (ImageGenerationProvider | string)[]
}

function parseDetailLevel(value: unknown): ImageDetailLevel | undefined {
  if (value === 'low' || value === 'auto' || value === 'high') {
    return value
  }
  return undefined
}

function parseProviders(value: unknown): ImageGenerationProvider[] {
  if (!value) {
    return []
  }

  if (typeof value === 'string' && isImageGenerationProvider(value)) {
    return [value]
  }

  if (Array.isArray(value)) {
    return Array.from(new Set(value.filter(isImageGenerationProvider)))
  }

  return []
}

function canEvaluateProviders(user: { id: string; email?: string }) {
  return process.env.NODE_ENV === 'development' || isAdminUser(user)
}

export async function POST(request: NextRequest) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'POST /api/evaluate-image-providers',
    },
    async (span) => {
      try {
        const user = await getAuthenticatedUser(request)

        if (!user) {
          return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 })
        }

        if (!canEvaluateProviders(user)) {
          logger.warn('Non-admin user attempted provider evaluation', { userId: user.id })
          return NextResponse.json(
            { success: false, error: 'Provider evaluation is restricted to administrators.' },
            { status: 403 },
          )
        }

        const rateLimit = evaluationRateLimiter.check(user.id)
        if (!rateLimit.allowed) {
          return rateLimitExceededResponse(rateLimit.retryAfterSeconds)
        }

        let body: EvaluationRequestBody
        try {
          body = await request.json() as EvaluationRequestBody
        } catch {
          return NextResponse.json({ success: false, error: 'Request body must be valid JSON' }, { status: 400 })
        }

        if (typeof body !== 'object' || body === null) {
          return NextResponse.json({ success: false, error: 'Request body must be a JSON object' }, { status: 400 })
        }

        const { imageId, providers: providerInput } = body
        let sourceUrl: string | undefined

        if (typeof imageId === 'string' && imageId.trim() !== '') {
          const { data: image, error: imageError } = await supabaseAdmin
            .from('images')
            .select('id, user_id, original_url')
            .eq('id', imageId)
            .maybeSingle()

          if (imageError) {
            throw imageError
          }

          if (!image || image.user_id !== user.id) {
            return NextResponse.json({ success: false, error: 'Image not found' }, { status: 404 })
          }

          sourceUrl = image.original_url
        } else if (typeof body.imageUrl === 'string' && body.imageUrl.trim() !== '') {
          sourceUrl = body.imageUrl.trim()
        }

        if (!sourceUrl) {
          return NextResponse.json(
            { success: false, error: 'Missing required field: imageId or imageUrl is required.' },
            { status: 400 },
          )
        }

        try {
          await assertApprovedImageUrl(sourceUrl)
        } catch (error) {
          if (error instanceof ImageSourceError) {
            logger.warn('Rejected provider evaluation image source', { userId: user.id, reason: error.message })
            return NextResponse.json({ success: false, error: error.message }, { status: 400 })
          }
          throw error
        }

        if (typeof body.prompt === 'string' && body.prompt.length > MAX_PROMPT_LENGTH) {
          return NextResponse.json(
            { success: false, error: `Prompt must be ${MAX_PROMPT_LENGTH} characters or fewer.` },
            { status: 400 },
          )
        }

        const requestedAge = typeof body.age === 'number' && Number.isFinite(body.age)
          ? Math.round(body.age)
          : undefined

        const clampedAge = requestedAge
          ? Math.min(12, Math.max(2, requestedAge))
          : undefined

        const providers = parseProviders(providerInput)
        const providersToEvaluate = providers.length > 0
          ? providers
          : (['openai', 'gemini'] as ImageGenerationProvider[])

        span.setAttribute('imageProviderCount', providersToEvaluate.length)
        span.setAttribute('agePreference', clampedAge ?? 'unspecified')

        const promptFromBody = typeof body.prompt === 'string' && body.prompt.trim().length > 0
          ? body.prompt.trim()
          : undefined

        const detailFromBody = parseDetailLevel(body.detail)

        const { prompt: defaultPrompt, detailLevel: defaultDetail } = createDefaultColoringPrompt(clampedAge)

        const promptToUse = promptFromBody ?? defaultPrompt
        const detailToUse: ImageDetailLevel = detailFromBody ?? (promptFromBody ? 'high' : defaultDetail)

        const evaluationResults = await evaluateImageProviders(sourceUrl, promptToUse, providersToEvaluate, {
          detail: detailToUse,
        })

        return NextResponse.json({
          success: true,
          prompt: promptToUse,
          detail: detailToUse,
          results: evaluationResults.map((entry) => {
            if (!entry.success) {
              return {
                provider: entry.provider,
                success: false as const,
                error: entry.error,
              }
            }

            return {
              provider: entry.provider,
              success: true as const,
              publicUrl: entry.result?.publicUrl,
              storagePath: entry.result?.storagePath,
              metadata: entry.result?.metadata,
            }
          }),
        })
      } catch (error) {
        Sentry.captureException(error)
        logger.error('Evaluation error', error)
        return NextResponse.json(
          {
            success: false,
            error: 'Failed to evaluate image providers',
          },
          { status: 500 },
        )
      }
    },
  )
}
