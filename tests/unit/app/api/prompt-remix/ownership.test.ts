import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  createPromptRemixJob: vi.fn(),
  getPromptRemixJob: vi.fn(),
  processPromptRemixJob: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mocks.authGetUser },
  })),
}))

vi.mock('@/lib/prompt-remix-jobs', () => ({
  createPromptRemixJob: mocks.createPromptRemixJob,
  getPromptRemixJob: mocks.getPromptRemixJob,
  processPromptRemixJob: mocks.processPromptRemixJob,
  PromptRemixAuthorizationError: class PromptRemixAuthorizationError extends Error {},
  PromptRemixInputError: class PromptRemixInputError extends Error {},
}))

vi.mock('@/lib/openai', () => ({
  isImageGenerationProvider: vi.fn(() => false),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn() },
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: vi.fn((_options, callback) => callback({ setAttribute: vi.fn() })),
  captureException: vi.fn(),
}))

import { POST } from '@/app/api/prompt-remix/route'
import { GET } from '@/app/api/prompt-remix/[jobId]/route'
import { POST as RESUME } from '@/app/api/prompt-remix/[jobId]/resume/route'

function createRequest(body: unknown) {
  return new NextRequest('http://localhost/api/prompt-remix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/prompt-remix ownership checks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rejects callers without a verified Supabase session', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await POST(createRequest({
      imageId: 'image-1',
      imageUrl: 'https://project.supabase.co/storage/v1/object/public/images/uploads/source.png',
      remixPrompt: 'A garden',
    }))

    expect(response.status).toBe(401)
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
    expect(mocks.processPromptRemixJob).not.toHaveBeenCalled()
  })

  it('rejects missing image ownership identifiers before checking authentication', async () => {
    const response = await POST(createRequest({
      imageUrl: 'https://project.supabase.co/storage/v1/object/public/images/uploads/source.png',
      remixPrompt: 'A garden',
    }))

    expect(response.status).toBe(400)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
  })

  it('rejects unauthenticated status and resume requests', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })
    const context = { params: Promise.resolve({ jobId: 'job-1' }) }
    const request = new NextRequest('http://localhost/api/prompt-remix/job-1')

    const statusResponse = await GET(request, context)
    const resumeResponse = await RESUME(request, context)

    expect(statusResponse.status).toBe(401)
    expect(resumeResponse.status).toBe(401)
    expect(mocks.getPromptRemixJob).not.toHaveBeenCalled()
    expect(mocks.processPromptRemixJob).not.toHaveBeenCalled()
  })
})
