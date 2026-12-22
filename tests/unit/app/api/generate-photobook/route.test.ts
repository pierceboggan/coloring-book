import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  imageIn: vi.fn(),
  enqueuePhotobookJob: vi.fn(),
  processPhotobookQueue: vi.fn(),
  after: vi.fn(),
}))

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return { ...actual, after: mocks.after }
})

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mocks.authGetUser },
  })),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        in: mocks.imageIn,
      })),
    })),
  },
}))

vi.mock('@/lib/photobook/queue', () => ({
  enqueuePhotobookJob: mocks.enqueuePhotobookJob,
  processPhotobookQueue: mocks.processPhotobookQueue,
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: vi.fn((_options, callback) => callback({
    setStatus: vi.fn(),
    setAttribute: vi.fn(),
  })),
  captureException: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}))

import { POST } from '@/app/api/generate-photobook/route'

function createRequest(body: string | Record<string, unknown>) {
  return new NextRequest('http://localhost/api/generate-photobook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'sb-access-token=session-token',
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

describe('POST /api/generate-photobook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })
    mocks.imageIn.mockResolvedValue({ data: [], error: null })
    mocks.enqueuePhotobookJob.mockResolvedValue({
      id: 'job-1',
      status: 'queued',
      created_at: '2026-01-01T00:00:00Z',
    })
  })

  it('requires a verified session before processing the request', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await POST(createRequest({
      imageIds: ['11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      title: 'My Book',
      userId: 'victim-user',
    }))

    expect(response.status).toBe(401)
    expect(mocks.imageIn).not.toHaveBeenCalled()
    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON and malformed requests', async () => {
    const malformedJsonResponse = await POST(createRequest('{'))
    expect(malformedJsonResponse.status).toBe(400)
    await expect(malformedJsonResponse.json()).resolves.toEqual({
      error: 'Request body must be valid JSON',
    })

    const malformedRequestResponse = await POST(createRequest({
      images: [{ id: 'image-1' }],
      title: 'My Book',
      userId: 'victim-user',
    }))
    expect(malformedRequestResponse.status).toBe(400)
    expect(mocks.imageIn).not.toHaveBeenCalled()
    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('rejects malformed image IDs before querying the database', async () => {
    const response = await POST(createRequest({
      imageIds: ['not-a-uuid'],
      title: 'My Book',
    }))

    expect(response.status).toBe(400)
    expect(mocks.imageIn).not.toHaveBeenCalled()
  })

  it('enforces the 20-page photobook limit before querying images', async () => {
    const response = await POST(createRequest({
      imageIds: Array.from(
        { length: 21 },
        (_, index) => `${index.toString().padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`
      ),
      title: 'My Book',
    }))

    expect(response.status).toBe(400)
    expect(mocks.imageIn).not.toHaveBeenCalled()
    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('rejects images owned by another user', async () => {
    mocks.imageIn.mockResolvedValue({
      data: [{
        id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        user_id: 'different-user',
        name: 'Other image',
        coloring_page_url: 'https://example.com/other.png',
        status: 'completed',
      }],
      error: null,
    })

    const response = await POST(createRequest({
      imageIds: ['11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      title: 'My Book',
    }))

    expect(response.status).toBe(403)
    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('queues only database-verified image data and the authenticated user ID', async () => {
    mocks.imageIn.mockResolvedValue({
      data: [{
        id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        user_id: 'authenticated-user',
        name: 'Verified name',
        coloring_page_url: 'https://example.com/verified.png',
        status: 'completed',
      }],
      error: null,
    })

    const response = await POST(createRequest({
      imageIds: ['11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      title: '  My Book  ',
      userId: 'victim-user',
      images: [{
        id: 'image-1',
        name: 'Forged name',
        coloring_page_url: 'https://attacker.example/forged.png',
      }],
    }))

    expect(response.status).toBe(200)
    expect(mocks.imageIn).toHaveBeenCalledWith('id', ['11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])
    expect(mocks.enqueuePhotobookJob).toHaveBeenCalledWith({
      images: [{
        id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        name: 'Verified name',
        coloring_page_url: 'https://example.com/verified.png',
      }],
      title: 'My Book',
      userId: 'authenticated-user',
    })
    expect(mocks.after).toHaveBeenCalledOnce()
  })
})
