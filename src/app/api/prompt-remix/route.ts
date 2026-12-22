import { NextRequest, NextResponse } from 'next/server'
import { ImageGenerationProvider, isImageGenerationProvider } from '@/lib/openai'
import {
  createPromptRemixJob,
  processPromptRemixJob,
  PromptRemixAuthorizationError,
  PromptRemixInputError,
} from '@/lib/prompt-remix-jobs'
import { logger } from '@/lib/logger'
import * as Sentry from '@sentry/nextjs'
import { getPromptRemixUserId } from '@/lib/prompt-remix-auth'

export async function POST(request: NextRequest) {
  return Sentry.startSpan(
    {
      op: 'http.server',
      name: 'POST /api/prompt-remix',
    },
    async (span) => {
      try {
        const parsedBody: unknown = await request.json()
        if (typeof parsedBody !== 'object' || parsedBody === null) {
          return NextResponse.json({ error: 'A valid imageId, imageUrl, and prompt are required.' }, { status: 400 })
        }
        const body = parsedBody as Record<string, unknown>
        const { imageUrl, remixPrompt, prompts, imageId } = body as {
          imageUrl?: string
          remixPrompt?: string
          prompts?: string[]
          imageId?: string
          provider?: ImageGenerationProvider | string
        }

        const provider = isImageGenerationProvider(body.provider)
          ? body.provider
          : undefined

        span.setAttribute('hasImageUrl', Boolean(imageUrl))
        span.setAttribute('hasRemixPrompt', Boolean(remixPrompt))
        span.setAttribute('hasPrompts', Boolean(prompts))
        span.setAttribute('imageProvider', provider ?? 'default')

        if (typeof imageId !== 'string' || imageId.trim() === '' || typeof imageUrl !== 'string' || imageUrl.trim() === '') {
          return NextResponse.json(
            { error: 'A valid imageId and imageUrl are required.' },
            { status: 400 }
          )
        }

        // Support both single remixPrompt and batch prompts[]
        const promptsToProcess = prompts || (remixPrompt ? [remixPrompt] : [])

        if (!Array.isArray(promptsToProcess) || promptsToProcess.length === 0
          || promptsToProcess.some(prompt => typeof prompt !== 'string' || prompt.trim() === '')) {
          return NextResponse.json(
            { error: 'At least one non-empty remix prompt is required.' },
            { status: 400 }
          )
        }

        // Enforce max 10 prompts
        if (promptsToProcess.length > 10) {
          return NextResponse.json(
            { error: 'Too many prompts: maximum 10 prompts allowed per request.' },
            { status: 400 }
          )
        }

        const userId = await getPromptRemixUserId(request)

        if (!userId) {
          return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
        }

        span.setAttribute('promptCount', promptsToProcess.length)

        const job = await createPromptRemixJob({
          imageId,
          imageUrl,
          prompts: promptsToProcess,
          provider,
          userId,
        })

        span.setAttribute('jobId', job.id)

        void processPromptRemixJob(job.id, userId).catch((error) => {
          logger.error('Prompt remix job processing failed', { error, jobId: job.id })
          Sentry.captureException(error)
        })

        return NextResponse.json({
          success: true,
          job,
        })
      } catch (error) {
        if (error instanceof PromptRemixAuthorizationError) {
          return NextResponse.json({ error: error.message }, { status: 403 })
        }
        if (error instanceof PromptRemixInputError) {
          return NextResponse.json({ error: error.message }, { status: 400 })
        }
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
