import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import * as Sentry from '@sentry/nextjs'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import {
  ImageDetailLevel,
  ImageGenerationProvider,
  createDefaultColoringPrompt,
  evaluateImageProviders,
  isImageGenerationProvider,
} from '@/lib/openai'
import { logger } from '@/lib/logger'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
const maximumImageUrlLength = 2048
const maximumPromptLength = 2000

interface EvaluationRequestBody {
  imageUrl: string
  prompt?: string
  age?: number
  detail?: ImageDetailLevel
  providers?: ImageGenerationProvider[]
}

function isEvaluationRequestBody(value: unknown): value is EvaluationRequestBody {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  const body = value as Record<string, unknown>
  if (
    typeof body.imageUrl !== 'string'
    || body.imageUrl.length > maximumImageUrlLength
    || body.imageUrl.trim() !== body.imageUrl
    || (body.prompt !== undefined && (
      typeof body.prompt !== 'string'
      || body.prompt.trim().length === 0
      || body.prompt.length > maximumPromptLength
    ))
    || (body.age !== undefined && (
      typeof body.age !== 'number'
      || !Number.isInteger(body.age)
      || body.age < 2
      || body.age > 12
    ))
    || (body.detail !== undefined && body.detail !== 'low' && body.detail !== 'auto' && body.detail !== 'high')
  ) {
    return false
  }

  if (body.providers !== undefined) {
    if (
      !Array.isArray(body.providers)
      || body.providers.length > 2
      || !body.providers.every(isImageGenerationProvider)
      || new Set(body.providers).size !== body.providers.length
    ) {
      return false
    }
  }

  try {
    const imageUrl = new URL(body.imageUrl)
    if (imageUrl.protocol !== 'https:' || imageUrl.username || imageUrl.password) {
      return false
    }
  } catch {
    return false
  }

  return true
}

async function getAuthenticatedUserId(request: NextRequest): Promise<string | null> {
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
      name: 'POST /api/evaluate-image-providers',
    },
    async (span) => {
      try {
        const userId = await getAuthenticatedUserId(request)

        if (!userId) {
          return NextResponse.json(
            { error: 'Authentication required' },
            { status: 401 },
          )
        }

        let parsedBody: unknown
        try {
          parsedBody = await request.json()
        } catch {
          return NextResponse.json(
            { error: 'Request body must be valid JSON' },
            { status: 400 },
          )
        }

        if (!isEvaluationRequestBody(parsedBody)) {
          return NextResponse.json(
            { error: 'Invalid evaluation request' },
            { status: 400 },
          )
        }

        const body = parsedBody
        const { imageUrl } = body
        const providersToEvaluate = body.providers && body.providers.length > 0
          ? body.providers
          : ['openai', 'gemini'] as ImageGenerationProvider[]

        const { data: ownedImage, error: imageLookupError } = await supabaseAdmin
          .from('images')
          .select('id')
          .eq('user_id', userId)
          .eq('original_url', imageUrl)
          .maybeSingle()

        if (imageLookupError) {
          logger.error('Failed to verify image ownership for provider evaluation', { error: imageLookupError })
          return NextResponse.json(
            { error: 'Unable to verify image ownership' },
            { status: 503 },
          )
        }

        if (!ownedImage) {
          return NextResponse.json(
            { error: 'Image not found or you do not have permission to evaluate it' },
            { status: 403 },
          )
        }

        const { data: quotaRows, error: quotaError } = await supabaseAdmin.rpc(
          'reserve_provider_evaluation',
          { p_user_id: userId },
        )

        if (quotaError || !Array.isArray(quotaRows) || quotaRows.length !== 1) {
          logger.error('Failed to reserve provider evaluation quota', { error: quotaError })
          return NextResponse.json(
            { error: 'Unable to verify evaluation quota' },
            { status: 503 },
          )
        }

        const quota = quotaRows[0] as {
          allowed?: boolean
          reason?: string
          retry_after_seconds?: number
        }

        if (quota.allowed !== true) {
          const retryAfter = Number.isInteger(quota.retry_after_seconds)
            ? Math.max(1, quota.retry_after_seconds!)
            : 60
          return NextResponse.json(
            {
              error: quota.reason === 'daily_quota'
                ? 'Daily provider evaluation quota exceeded'
                : 'Provider evaluation rate limit exceeded',
              retryAfterSeconds: retryAfter,
            },
            {
              status: 429,
              headers: { 'Retry-After': String(retryAfter) },
            },
          )
        }

        span.setAttribute('userId', userId)
        span.setAttribute('imageProviderCount', providersToEvaluate.length)
        span.setAttribute('agePreference', body.age ?? 'unspecified')

        const promptFromBody = body.prompt?.trim()

        const { prompt: defaultPrompt, detailLevel: defaultDetail } = createDefaultColoringPrompt(body.age)

        const promptToUse = promptFromBody ?? defaultPrompt
        const detailToUse: ImageDetailLevel = body.detail ?? (promptFromBody ? 'high' : defaultDetail)

        const evaluationResults = await evaluateImageProviders(imageUrl, promptToUse, providersToEvaluate, {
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
            error: error instanceof Error ? error.message : 'Failed to evaluate image providers',
          },
          { status: 500 },
        )
      }
    },
  )
}
