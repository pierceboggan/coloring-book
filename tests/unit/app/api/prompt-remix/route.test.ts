import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  reserveBudget: vi.fn(),
  createPromptRemixJob: vi.fn(),
  processPromptRemixJob: vi.fn(),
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
    rpc: mocks.reserveBudget,
  },
}))

vi.mock('@/lib/prompt-remix-jobs', () => ({
  createPromptRemixJob: mocks.createPromptRemixJob,
  processPromptRemixJob: mocks.processPromptRemixJob,
}))

vi.mock('@/lib/openai', () => ({
  isImageGenerationProvider: vi.fn(() => false),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
  },
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: vi.fn((_options, callback) => callback({ setAttribute: vi.fn() })),
  captureException: vi.fn(),
}))

import { POST } from '@/app/api/prompt-remix/route'

function createRequest(body: unknown) {
  return new NextRequest('http://localhost/api/prompt-remix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function createRawRequest(body: string) {
  return new NextRequest('http://localhost/api/prompt-remix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
}

describe('POST /api/prompt-remix', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    })
    mocks.reserveBudget.mockResolvedValue({
      data: [{ allowed: true, retry_after_seconds: 0 }],
      error: null,
    })
    mocks.createPromptRemixJob.mockResolvedValue({ id: 'job-1', status: 'queued' })
    mocks.processPromptRemixJob.mockResolvedValue(null)
  })

  it('rejects unauthenticated requests before reserving budget or creating jobs', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await POST(createRequest({
      imageUrl: 'https://example.com/image.png',
      remixPrompt: 'Add a garden',
    }))

    expect(response.status).toBe(401)
    expect(mocks.reserveBudget).not.toHaveBeenCalled()
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON and invalid request bodies', async () => {
    const malformedResponse = await POST(createRawRequest('{'))
    const invalidResponse = await POST(createRequest({
      imageUrl: 'https://example.com/image.png',
      prompts: ['Add a garden', 42],
    }))

    expect(malformedResponse.status).toBe(400)
    expect(invalidResponse.status).toBe(400)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
  })

  it('rejects batches that exceed the per-request generation budget', async () => {
    const response = await POST(createRequest({
      imageUrl: 'https://example.com/image.png',
      prompts: Array.from({ length: 11 }, (_, index) => `Prompt ${index}`),
    }))

    expect(response.status).toBe(400)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.reserveBudget).not.toHaveBeenCalled()
  })

  it('rejects users who exceed the hourly usage budget', async () => {
    mocks.reserveBudget.mockResolvedValue({
      data: [{ allowed: false, retry_after_seconds: 120 }],
      error: null,
    })

    const response = await POST(createRequest({
      imageUrl: 'https://example.com/image.png',
      prompts: ['Add a garden'],
    }))

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('120')
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
  })

  it('reserves the authenticated user and global budget before creating a job', async () => {
    const response = await POST(createRequest({
      imageId: 'image-1',
      imageUrl: 'https://example.com/image.png',
      prompts: ['Add a garden', 'Add a kite'],
    }))

    expect(response.status).toBe(200)
    expect(mocks.reserveBudget).toHaveBeenCalledWith('reserve_prompt_remix_budget', {
      p_user_id: 'user-1',
      p_prompt_count: 2,
      p_user_hourly_limit: 20,
      p_global_hourly_limit: 200,
    })
    expect(mocks.createPromptRemixJob).toHaveBeenCalledWith({
      imageId: 'image-1',
      imageUrl: 'https://example.com/image.png',
      prompts: ['Add a garden', 'Add a kite'],
      provider: undefined,
    })
    expect(mocks.processPromptRemixJob).toHaveBeenCalledWith('job-1')
  })
})
