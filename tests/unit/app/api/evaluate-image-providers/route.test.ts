import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  imageUserEq: vi.fn(),
  imageUrlEq: vi.fn(),
  imageMaybeSingle: vi.fn(),
  supabaseRpc: vi.fn(),
  evaluateImageProviders: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getUser: mocks.authGetUser,
    },
  })),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: mocks.imageUserEq,
      })),
    })),
    rpc: mocks.supabaseRpc,
  },
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: vi.fn((_options, callback) => callback({ setAttribute: vi.fn() })),
  captureException: vi.fn(),
}))

vi.mock('@/lib/openai', () => ({
  ImageDetailLevel: {},
  ImageGenerationProvider: {},
  createDefaultColoringPrompt: vi.fn(() => ({
    prompt: 'default prompt',
    detailLevel: 'auto',
  })),
  evaluateImageProviders: mocks.evaluateImageProviders,
  isImageGenerationProvider: vi.fn((provider: unknown) => provider === 'openai' || provider === 'gemini'),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
  },
}))

import { POST } from '@/app/api/evaluate-image-providers/route'

const imageUrl = 'https://project.supabase.co/storage/v1/object/public/images/user/image.png'

function createRequest(body: string) {
  return new NextRequest('http://localhost/api/evaluate-image-providers', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'sb-access-token=session-token',
    },
    body,
  })
}

describe('POST /api/evaluate-image-providers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })
    mocks.imageUserEq.mockReturnValue({
      eq: mocks.imageUrlEq,
    })
    mocks.imageUrlEq.mockReturnValue({
      maybeSingle: mocks.imageMaybeSingle,
    })
    mocks.imageMaybeSingle.mockResolvedValue({ data: { id: 'image-1' }, error: null })
    mocks.supabaseRpc.mockResolvedValue({
      data: [{ allowed: true, reason: 'allowed', retry_after_seconds: 0 }],
      error: null,
    })
    mocks.evaluateImageProviders.mockResolvedValue([])
  })

  it('rejects unauthenticated requests before parsing or evaluating', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await POST(createRequest('{'))

    expect(response.status).toBe(401)
    expect(mocks.imageMaybeSingle).not.toHaveBeenCalled()
    expect(mocks.supabaseRpc).not.toHaveBeenCalled()
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON and invalid request fields before reserving quota', async () => {
    const malformedResponse = await POST(createRequest('{'))

    expect(malformedResponse.status).toBe(400)

    const invalidResponse = await POST(createRequest(JSON.stringify({
      imageUrl,
      age: 99,
    })))

    expect(invalidResponse.status).toBe(400)
    expect(mocks.imageMaybeSingle).not.toHaveBeenCalled()
    expect(mocks.supabaseRpc).not.toHaveBeenCalled()
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('evaluates an owned image only after atomically reserving user quota', async () => {
    const response = await POST(createRequest(JSON.stringify({
      imageUrl,
      age: 7,
      providers: ['openai'],
    })))

    expect(response.status).toBe(200)
    expect(mocks.imageUserEq).toHaveBeenCalledWith('user_id', 'authenticated-user')
    expect(mocks.imageUrlEq).toHaveBeenCalledWith('original_url', imageUrl)
    expect(mocks.supabaseRpc).toHaveBeenCalledWith('reserve_provider_evaluation', {
      p_user_id: 'authenticated-user',
    })
    expect(mocks.evaluateImageProviders).toHaveBeenCalledWith(
      imageUrl,
      'default prompt',
      ['openai'],
      { detail: 'auto' },
    )
  })

  it('returns 429 and skips providers when the daily quota is exhausted', async () => {
    mocks.supabaseRpc.mockResolvedValue({
      data: [{ allowed: false, reason: 'daily_quota', retry_after_seconds: 3600 }],
      error: null,
    })

    const response = await POST(createRequest(JSON.stringify({ imageUrl })))

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('3600')
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })
})
