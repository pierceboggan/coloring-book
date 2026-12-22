import { createServerClient } from '@supabase/ssr'
import * as Sentry from '@sentry/nextjs'
import { NextRequest, NextResponse } from 'next/server'
import { isIP } from 'node:net'
import {
  ImageDetailLevel,
  ImageGenerationProvider,
  createDefaultColoringPrompt,
  evaluateImageProviders,
  isImageGenerationProvider,
} from '@/lib/openai'
import type { Database } from '@/lib/supabase'
import { logger } from '@/lib/logger'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
const MAX_REQUEST_BYTES = 8 * 1024
const MAX_PROMPT_LENGTH = 2_000
const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAX_REQUESTS = 5
const userEvaluationRequests = new Map<string, number[]>()

interface EvaluationRequestBody {
  imageUrl?: unknown
  prompt?: unknown
  age?: unknown
  detail?: unknown
  providers?: unknown
}

class InvalidRequestError extends Error {}
class RequestTooLargeError extends Error {}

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

async function readJsonBody(request: NextRequest): Promise<unknown> {
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new InvalidRequestError('Invalid content length')
    }
    if (Number(contentLength) > MAX_REQUEST_BYTES) {
      throw new RequestTooLargeError('Request body is too large')
    }
  }

  if (!request.body) {
    throw new InvalidRequestError('Request body must be valid JSON')
  }

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }

    totalBytes += value.byteLength
    if (totalBytes > MAX_REQUEST_BYTES) {
      await reader.cancel()
      throw new RequestTooLargeError('Request body is too large')
    }

    chunks.push(value)
  }

  const bytes = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown
  } catch {
    throw new InvalidRequestError('Request body must be valid JSON')
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDetailLevel(value: unknown): ImageDetailLevel | undefined {
  if (value === undefined) {
    return undefined
  }
  if (value === 'low' || value === 'auto' || value === 'high') {
    return value
  }
  throw new InvalidRequestError('Invalid detail level')
}

function parseProviders(value: unknown): ImageGenerationProvider[] {
  if (value === undefined) {
    return ['openai', 'gemini']
  }

  const entries = typeof value === 'string' ? [value] : value
  if (!Array.isArray(entries)
    || entries.length < 1
    || entries.length > 2
    || !entries.every(isImageGenerationProvider)
    || new Set(entries).size !== entries.length) {
    throw new InvalidRequestError('Invalid providers')
  }

  return entries
}

function validateImageUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2_048) {
    throw new InvalidRequestError('A valid imageUrl is required')
  }

  let url: URL
  let trustedOrigin: URL
  try {
    url = new URL(value)
    trustedOrigin = new URL(supabaseUrl)
  } catch {
    throw new InvalidRequestError('Invalid imageUrl')
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (url.protocol !== 'https:'
    || trustedOrigin.protocol !== 'https:'
    || url.origin !== trustedOrigin.origin
    || isIP(hostname) !== 0
    || hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
    || url.username !== ''
    || url.password !== ''
    || url.search !== ''
    || url.hash !== '') {
    throw new InvalidRequestError('imageUrl must reference a public Supabase images object')
  }

  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(url.pathname)
  } catch {
    throw new InvalidRequestError('Invalid imageUrl')
  }

  const storagePrefix = '/storage/v1/object/public/images/'
  const objectPath = decodedPath.slice(storagePrefix.length)
  if (!decodedPath.startsWith(storagePrefix)
    || objectPath.length === 0
    || /%2f|%5c/i.test(url.pathname)
    || decodedPath.includes('\\')
    || decodedPath.includes('\0')
    || objectPath.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new InvalidRequestError('imageUrl must reference a public Supabase images object')
  }

  return url.toString()
}

function checkRateLimit(userId: string, now = Date.now()): number | null {
  const windowStart = now - RATE_LIMIT_WINDOW_MS
  const recentRequests = (userEvaluationRequests.get(userId) ?? [])
    .filter((timestamp) => timestamp > windowStart)

  if (recentRequests.length >= RATE_LIMIT_MAX_REQUESTS) {
    userEvaluationRequests.set(userId, recentRequests)
    return Math.max(1, Math.ceil((recentRequests[0] + RATE_LIMIT_WINDOW_MS - now) / 1_000))
  }

  recentRequests.push(now)
  userEvaluationRequests.set(userId, recentRequests)

  if (userEvaluationRequests.size > 10_000) {
    for (const [key, timestamps] of userEvaluationRequests) {
      if (timestamps.every((timestamp) => timestamp <= windowStart)) {
        userEvaluationRequests.delete(key)
      }
    }
  }

  return null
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
          return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
        }

        const retryAfter = checkRateLimit(userId)
        if (retryAfter !== null) {
          return NextResponse.json(
            { error: 'Rate limit exceeded. Try again later.' },
            { status: 429, headers: { 'Retry-After': String(retryAfter) } },
          )
        }

        const parsedBody = await readJsonBody(request)
        if (!isRecord(parsedBody)) {
          throw new InvalidRequestError('Request body must be a JSON object')
        }

        const body: EvaluationRequestBody = parsedBody
        const imageUrl = validateImageUrl(body.imageUrl)
        if (body.prompt !== undefined
          && (typeof body.prompt !== 'string' || body.prompt.length > MAX_PROMPT_LENGTH)) {
          throw new InvalidRequestError(`prompt must be a string of at most ${MAX_PROMPT_LENGTH} characters`)
        }
        if (body.age !== undefined && (typeof body.age !== 'number' || !Number.isFinite(body.age))) {
          throw new InvalidRequestError('age must be a finite number')
        }

        const requestedAge = typeof body.age === 'number' ? Math.round(body.age) : undefined
        const clampedAge = requestedAge
          ? Math.min(12, Math.max(2, requestedAge))
          : undefined

        const providersToEvaluate = parseProviders(body.providers)
        span.setAttribute('imageProviderCount', providersToEvaluate.length)
        span.setAttribute('agePreference', clampedAge ?? 'unspecified')

        const promptFromBody = typeof body.prompt === 'string' && body.prompt.trim().length > 0
          ? body.prompt.trim()
          : undefined

        const detailFromBody = parseDetailLevel(body.detail)
        const { prompt: defaultPrompt, detailLevel: defaultDetail } = createDefaultColoringPrompt(clampedAge)
        const promptToUse = promptFromBody ?? defaultPrompt
        const detailToUse: ImageDetailLevel = detailFromBody ?? (promptFromBody ? 'high' : defaultDetail)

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
        if (error instanceof InvalidRequestError) {
          return NextResponse.json({ error: error.message }, { status: 400 })
        }
        if (error instanceof RequestTooLargeError) {
          return NextResponse.json({ error: error.message }, { status: 413 })
        }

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
