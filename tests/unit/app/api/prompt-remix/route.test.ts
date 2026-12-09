import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  imageMaybeSingle: vi.fn(),
  assertApprovedImageUrl: vi.fn(),
  countRecentPromptRemixGenerations: vi.fn(),
  createPromptRemixJob: vi.fn(),
  processPromptRemixJob: vi.fn(),
  getPromptRemixJobForUser: vi.fn(),
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: (_options: unknown, callback: (span: { setAttribute: () => void }) => unknown) =>
    callback({ setAttribute: () => {} }),
  captureException: vi.fn(),
}))

vi.mock('@/lib/api-auth', () => ({
  getAuthenticatedUser: mocks.getAuthenticatedUser,
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({ maybeSingle: mocks.imageMaybeSingle })),
      })),
    })),
  },
}))

vi.mock('@/lib/image-source', async () => {
  const actual = await vi.importActual<typeof import('@/lib/image-source')>('@/lib/image-source')
  return { ...actual, assertApprovedImageUrl: mocks.assertApprovedImageUrl }
})

vi.mock('@/lib/openai', () => ({
  isImageGenerationProvider: (value: unknown) => value === 'openai' || value === 'gemini',
}))

vi.mock('@/lib/prompt-remix-jobs', () => ({
  MAX_PROMPTS_PER_JOB: 10,
  MAX_PROMPT_LENGTH: 1000,
  getDailyPromptRemixGenerationLimit: () => 50,
  countRecentPromptRemixGenerations: mocks.countRecentPromptRemixGenerations,
  createPromptRemixJob: mocks.createPromptRemixJob,
  processPromptRemixJob: mocks.processPromptRemixJob,
  getPromptRemixJobForUser: mocks.getPromptRemixJobForUser,
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { POST as createJob } from '@/app/api/prompt-remix/route'
import { GET as getJob } from '@/app/api/prompt-remix/[jobId]/route'
import { POST as resumeJob } from '@/app/api/prompt-remix/[jobId]/resume/route'
import { ImageSourceError } from '@/lib/image-source'

const OWNED_IMAGE = {
  id: 'image-1',
  user_id: 'user-1',
  original_url: 'https://project.supabase.co/storage/v1/object/public/images/user-1/photo.png',
}

function postRequest(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/prompt-remix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/prompt-remix', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'user-1' })
    mocks.imageMaybeSingle.mockResolvedValue({ data: OWNED_IMAGE, error: null })
    mocks.assertApprovedImageUrl.mockResolvedValue(new URL(OWNED_IMAGE.original_url))
    mocks.countRecentPromptRemixGenerations.mockResolvedValue(0)
    mocks.createPromptRemixJob.mockResolvedValue({ id: 'job-1', status: 'queued' })
    mocks.processPromptRemixJob.mockResolvedValue(null)
  })

  it('requires authentication', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(null)

    const response = await createJob(postRequest({ imageId: 'image-1', remixPrompt: 'At the beach' }))

    expect(response.status).toBe(401)
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
  })

  it('rejects images owned by another user', async () => {
    mocks.imageMaybeSingle.mockResolvedValue({ data: { ...OWNED_IMAGE, user_id: 'user-2' }, error: null })

    const response = await createJob(postRequest({ imageId: 'image-1', remixPrompt: 'At the beach' }))

    expect(response.status).toBe(404)
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
  })

  it('uses the owned image record URL instead of the client-supplied URL', async () => {
    const response = await createJob(postRequest({
      imageId: 'image-1',
      imageUrl: 'http://169.254.169.254/latest/meta-data',
      prompts: ['At the beach', 'In space'],
    }))

    expect(response.status).toBe(200)
    expect(mocks.assertApprovedImageUrl).toHaveBeenCalledWith(OWNED_IMAGE.original_url)
    expect(mocks.createPromptRemixJob).toHaveBeenCalledWith({
      userId: 'user-1',
      imageId: 'image-1',
      imageUrl: OWNED_IMAGE.original_url,
      prompts: ['At the beach', 'In space'],
      provider: undefined,
    })
    expect(mocks.processPromptRemixJob).toHaveBeenCalledWith('job-1')
  })

  it('does not attach variants to the image when saveVariants is false', async () => {
    await createJob(postRequest({ imageId: 'image-1', remixPrompt: 'At the beach', saveVariants: false }))

    expect(mocks.createPromptRemixJob).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      imageId: undefined,
    }))
  })

  it('rejects image records whose URL is not approved storage', async () => {
    mocks.assertApprovedImageUrl.mockRejectedValue(new ImageSourceError('bad host'))

    const response = await createJob(postRequest({ imageId: 'image-1', remixPrompt: 'At the beach' }))

    expect(response.status).toBe(400)
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
  })

  it('enforces the daily per-user generation limit', async () => {
    mocks.countRecentPromptRemixGenerations.mockResolvedValue(49)

    const response = await createJob(postRequest({ imageId: 'image-1', prompts: ['One', 'Two'] }))

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBeTruthy()
    expect(mocks.createPromptRemixJob).not.toHaveBeenCalled()
  })

  it('rejects more than ten prompts', async () => {
    const response = await createJob(postRequest({
      imageId: 'image-1',
      prompts: Array.from({ length: 11 }, (_, index) => `Prompt ${index}`),
    }))

    expect(response.status).toBe(400)
  })
})

describe('GET /api/prompt-remix/[jobId]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('requires authentication', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(null)

    const response = await getJob(new NextRequest('http://localhost/api/prompt-remix/job-1'), {
      params: { jobId: 'job-1' },
    })

    expect(response.status).toBe(401)
    expect(mocks.getPromptRemixJobForUser).not.toHaveBeenCalled()
  })

  it('returns 404 for jobs the caller does not own', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'user-2' })
    mocks.getPromptRemixJobForUser.mockResolvedValue(null)

    const response = await getJob(new NextRequest('http://localhost/api/prompt-remix/job-1'), {
      params: { jobId: 'job-1' },
    })

    expect(response.status).toBe(404)
    expect(mocks.getPromptRemixJobForUser).toHaveBeenCalledWith('job-1', 'user-2')
  })

  it('returns jobs owned by the caller', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'user-1' })
    mocks.getPromptRemixJobForUser.mockResolvedValue({ id: 'job-1', user_id: 'user-1', status: 'completed' })

    const response = await getJob(new NextRequest('http://localhost/api/prompt-remix/job-1'), {
      params: { jobId: 'job-1' },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({ success: true, job: { id: 'job-1' } })
  })
})

describe('POST /api/prompt-remix/[jobId]/resume', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'user-1' })
  })

  it('does not resume jobs the caller does not own', async () => {
    mocks.getPromptRemixJobForUser.mockResolvedValue(null)

    const response = await resumeJob(
      new NextRequest('http://localhost/api/prompt-remix/job-1/resume', { method: 'POST' }),
      { params: { jobId: 'job-1' } },
    )

    expect(response.status).toBe(404)
    expect(mocks.processPromptRemixJob).not.toHaveBeenCalled()
  })

  it('blocks resuming a failed job past the daily generation limit', async () => {
    mocks.getPromptRemixJobForUser.mockResolvedValue({
      id: 'job-1',
      status: 'failed',
      results: [{ status: 'failed' }, { status: 'succeeded' }],
    })
    mocks.countRecentPromptRemixGenerations.mockResolvedValue(50)

    const response = await resumeJob(
      new NextRequest('http://localhost/api/prompt-remix/job-1/resume', { method: 'POST' }),
      { params: { jobId: 'job-1' } },
    )

    expect(response.status).toBe(429)
    expect(mocks.processPromptRemixJob).not.toHaveBeenCalled()
  })

  it('resumes an owned job', async () => {
    mocks.getPromptRemixJobForUser.mockResolvedValue({ id: 'job-1', status: 'queued', results: [] })
    mocks.processPromptRemixJob.mockResolvedValue({ id: 'job-1', status: 'completed' })

    const response = await resumeJob(
      new NextRequest('http://localhost/api/prompt-remix/job-1/resume', { method: 'POST' }),
      { params: { jobId: 'job-1' } },
    )

    expect(response.status).toBe(200)
    expect(mocks.processPromptRemixJob).toHaveBeenCalledWith('job-1')
  })
})
