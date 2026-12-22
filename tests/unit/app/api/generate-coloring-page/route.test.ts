import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  imageSingle: vi.fn(),
  imageIdEq: vi.fn(),
  generateColoringPageDetailed: vi.fn(),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    auth: { getUser: mocks.authGetUser },
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: mocks.imageIdEq,
      })),
    })),
  },
}))

vi.mock('@/lib/openai', () => ({
  generateColoringPageDetailed: mocks.generateColoringPageDetailed,
  isImageGenerationProvider: vi.fn(() => false),
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: vi.fn((_options, callback) => callback({ setAttribute: vi.fn() })),
  captureException: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { POST } from '@/app/api/generate-coloring-page/route'

function createRequest(body: string, authorization = 'Bearer valid-token') {
  return new NextRequest('http://localhost/api/generate-coloring-page', {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json',
    },
    body,
  })
}

describe('POST /api/generate-coloring-page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.imageIdEq.mockReturnValue({ single: mocks.imageSingle })
  })

  it('rejects unauthenticated requests', async () => {
    const response = await POST(createRequest('{}', ''))

    expect(response.status).toBe(401)
    expect(mocks.imageSingle).not.toHaveBeenCalled()
  })

  it('returns 400 for malformed JSON', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'owner' } },
      error: null,
    })

    const response = await POST(createRequest('{'))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Request body must be valid JSON',
    })
    expect(mocks.imageSingle).not.toHaveBeenCalled()
  })

  it('rejects attempts to process another user\'s image', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'requester' } },
      error: null,
    })
    mocks.imageSingle.mockResolvedValue({
      data: {
        id: 'image-id',
        user_id: 'owner',
        original_url: 'https://example.com/original.png',
      },
      error: null,
    })

    const response = await POST(createRequest('{"imageId":"image-id"}'))

    expect(response.status).toBe(403)
    expect(mocks.generateColoringPageDetailed).not.toHaveBeenCalled()
  })
})
