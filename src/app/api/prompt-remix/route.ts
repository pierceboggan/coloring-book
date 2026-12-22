import { createServerClient } from '@supabase/ssr'
import * as Sentry from '@sentry/nextjs'
import { NextRequest, NextResponse } from 'next/server'

import { isImageGenerationProvider } from '@/lib/openai'
import { createPromptRemixJob, processPromptRemixJob } from '@/lib/prompt-remix-jobs'
import { logger } from '@/lib/logger'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import type { ImageGenerationProvider } from '@/lib/openai'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
const MAX_PROMPTS_PER_REQUEST = 10
const USER_HOURLY_PROMPT_BUDGET = 20
const GLOBAL_HOURLY_PROMPT_BUDGET = 200

interface PromptRemixRequestBody {
  imageUrl: string
  imageId?: string
  remixPrompt?: string
  prompts?: string[]
  provider?: ImageGenerationProvider | string
}

interface PromptRemixBudget {
  allowed: boolean
  retry_after_seconds: number
}

function isPromptRemixRequestBody(value: unknown): value is PromptRemixRequestBody {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const body = value as Record<string, unknown>

  return typeof body.imageUrl === 'string'
    && body.imageUrl.trim() !== ''
    && (body.imageId === undefined || (typeof body.imageId === 'string' && body.imageId.trim() !== ''))
    && (body.remixPrompt === undefined || typeof body.remixPrompt === 'string')
    && (body.prompts === undefined || (
      Array.isArray(body.prompts) && body.prompts.every(prompt => typeof prompt === 'string')
    ))
    && (body.provider === undefined || typeof body.provider === 'string')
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
    logger.error('Failed to verify Supabase session for prompt remix', { error })
    return null
  }

  return user?.id ?? null
}

export async function POST(request: NextRequest) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'POST /api/prompt-remix',
    },
    async (span) => {
      try {
        let body: PromptRemixRequestBody

        try {
          const parsedBody: unknown = await request.json()

          if (!isPromptRemixRequestBody(parsedBody)) {
            return NextResponse.json(
              { error: 'A valid imageUrl and prompt or prompts array are required.' },
              { status: 400 }
            )
          }

          body = parsedBody
        } catch {
          return NextResponse.json(
            { error: 'Request body must be valid JSON' },
            { status: 400 }
          )
        }

        const promptsToProcess = body.prompts ?? (body.remixPrompt ? [body.remixPrompt] : [])

        if (promptsToProcess.length === 0 || promptsToProcess.some(prompt => prompt.trim() === '')) {
          return NextResponse.json(
            { error: 'At least one non-empty remix prompt is required.' },
            { status: 400 }
          )
        }

        if (promptsToProcess.length > MAX_PROMPTS_PER_REQUEST) {
          return NextResponse.json(
            { error: `Too many prompts: maximum ${MAX_PROMPTS_PER_REQUEST} prompts allowed per request.` },
            { status: 400 }
          )
        }

        const userId = await getAuthenticatedUserId(request)

        if (!userId) {
          return NextResponse.json(
            { error: 'Authentication required' },
            { status: 401 }
          )
        }

        const provider = isImageGenerationProvider(body.provider)
          ? body.provider
          : undefined

        span.setAttribute('hasImageUrl', true)
        span.setAttribute('promptCount', promptsToProcess.length)
        span.setAttribute('imageProvider', provider ?? 'default')
        span.setAttribute('userId', userId)

        const { data: budgetRows, error: budgetError } = await supabaseAdmin.rpc(
          'reserve_prompt_remix_budget',
          {
            p_user_id: userId,
            p_prompt_count: promptsToProcess.length,
            p_user_hourly_limit: USER_HOURLY_PROMPT_BUDGET,
            p_global_hourly_limit: GLOBAL_HOURLY_PROMPT_BUDGET,
          }
        )

        if (budgetError) {
          throw budgetError
        }

        const budget = Array.isArray(budgetRows)
          ? budgetRows[0] as PromptRemixBudget | undefined
          : undefined

        if (!budget) {
          throw new Error('Prompt remix budget reservation returned no result')
        }

        if (!budget.allowed) {
          const retryAfter = Math.max(1, budget.retry_after_seconds)

          return NextResponse.json(
            { error: 'Prompt remix generation limit reached. Please try again later.' },
            {
              status: 429,
              headers: { 'Retry-After': String(retryAfter) },
            }
          )
        }

        const job = await createPromptRemixJob({
          imageId: body.imageId,
          imageUrl: body.imageUrl,
          prompts: promptsToProcess,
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
        return NextResponse.json(
          {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to generate prompt remix',
          },
          { status: 500 }
        )
      }
    }
  )
}
