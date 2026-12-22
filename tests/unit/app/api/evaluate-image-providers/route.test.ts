import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  createDefaultColoringPrompt: vi.fn(() => ({
    prompt: 'Create coloring page',
    detailLevel: 'auto',
  })),
  evaluateImageProviders: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mocks.authGetUser },
  })),
}))

vi.mock('@/lib/openai', () => ({
  createDefaultColoringPrompt: mocks.createDefaultColoringPrompt,
  evaluateImageProviders: mocks.evaluateImageProviders,
  isImageGenerationProvider: (value: unknown) => value === 'openai' || value === 'gemini',
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
  },
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: (_options: unknown, callback: (span: { setAttribute: () => void }) => unknown) => (
    callback({ setAttribute: vi.fn() })
  ),
  captureException: vi.fn(),
}))

import { POST } from '@/app/api/evaluate-image-providers/route'

const storageImageUrl = 'https://test.supabase.co/storage/v1/object/public/images/user/image.png'
let defaultUserId = 0

function createRequest(body: unknown, options: { userId?: string | null; rawBody?: string } = {}) {
  const userId = options.userId ?? `test-user-${++defaultUserId}`
  mocks.authGetUser.mockResolvedValue({
    data: { user: options.userId === null ? null : { id: userId } },
    error: null,
  })

  return new NextRequest('https://app.example.com/api/evaluate-image-providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: options.rawBody ?? JSON.stringify(body),
  })
}

describe('POST /api/evaluate-image-providers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.evaluateImageProviders.mockResolvedValue([])
  })

  it('requires an authenticated user before processing the request', async () => {
    const response = await POST(createRequest({ imageUrl: storageImageUrl }, { userId: null }))

    expect(response.status).toBe(401)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON and invalid request fields', async () => {
    const malformedResponse = await POST(createRequest(undefined, { rawBody: '{' }))
    expect(malformedResponse.status).toBe(400)

    const invalidProviderResponse = await POST(createRequest({
      imageUrl: storageImageUrl,
      providers: ['openai', 'unexpected'],
    }))
    expect(invalidProviderResponse.status).toBe(400)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it.each([
    'http://127.0.0.1/private.png',
    'https://attacker.example/image.png',
    'https://test.supabase.co/storage/v1/object/public/images/%2e%2e/private.png',
    'https://test.supabase.co/storage/v1/object/sign/images/user/image.png',
  ])('rejects untrusted image URL %s', async (imageUrl) => {
    const response = await POST(createRequest({ imageUrl }))

    expect(response.status).toBe(400)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('limits request body size before invoking paid providers', async () => {
    const response = await POST(createRequest({
      imageUrl: storageImageUrl,
      prompt: 'x'.repeat(9_000),
    }))

    expect(response.status).toBe(413)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('rate limits authenticated users after five evaluations per minute', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await POST(createRequest({ imageUrl: storageImageUrl }, {
        userId: 'rate-limited-user',
      }))
      expect(response.status).toBe(200)
    }

    const response = await POST(createRequest({ imageUrl: storageImageUrl }, {
      userId: 'rate-limited-user',
    }))
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBeTruthy()
    expect(mocks.evaluateImageProviders).toHaveBeenCalledTimes(5)
  })
})
