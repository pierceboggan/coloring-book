import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  jobMaybeSingle: vi.fn(),
  jobIdEq: vi.fn(),
  jobUserEq: vi.fn(),
  createSignedUrl: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mocks.authGetUser },
  })),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: mocks.jobIdEq,
      })),
    })),
    storage: {
      from: vi.fn(() => ({
        createSignedUrl: mocks.createSignedUrl,
      })),
    },
  },
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: vi.fn((_options, callback) => callback({ setStatus: vi.fn(), setAttribute: vi.fn() })),
  captureException: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn() },
}))

import { GET } from '@/app/api/photobook-jobs/[id]/route'

const jobId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const pdfPath = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.pdf'

function createRequest() {
  return new NextRequest(`http://localhost/api/photobook-jobs/${jobId}`, {
    headers: { Cookie: 'sb-access-token=session-token' },
  })
}

describe('GET /api/photobook-jobs/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.jobIdEq.mockReturnValue({ eq: mocks.jobUserEq })
    mocks.jobUserEq.mockReturnValue({ maybeSingle: mocks.jobMaybeSingle })
  })

  it('rejects malformed job IDs before querying storage or the database', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/photobook-jobs/not-a-uuid'),
      { params: Promise.resolve({ id: 'not-a-uuid' }) }
    )

    expect(response.status).toBe(400)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.jobMaybeSingle).not.toHaveBeenCalled()
    expect(mocks.createSignedUrl).not.toHaveBeenCalled()
  })

  it('does not issue a download URL for a job not owned by the authenticated user', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })
    mocks.jobMaybeSingle.mockResolvedValue({ data: null, error: null })

    const response = await GET(createRequest(), { params: Promise.resolve({ id: jobId }) })

    expect(response.status).toBe(404)
    expect(mocks.jobUserEq).toHaveBeenCalledWith('user_id', 'authenticated-user')
    expect(mocks.createSignedUrl).not.toHaveBeenCalled()
  })

  it('returns a short-lived signed URL only for the owner of a completed photobook', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })
    mocks.jobMaybeSingle.mockResolvedValue({
      data: {
        id: jobId,
        user_id: 'authenticated-user',
        status: 'completed',
        title: 'My Book',
        processed_count: 1,
        total_count: 1,
        pdf_path: pdfPath,
        pdf_url: null,
        error_message: null,
        created_at: '2026-01-01T00:00:00Z',
        started_at: '2026-01-01T00:00:00Z',
        completed_at: '2026-01-01T00:01:00Z',
      },
      error: null,
    })
    mocks.createSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://storage.example/private-download?token=short-lived' },
      error: null,
    })

    const response = await GET(createRequest(), { params: Promise.resolve({ id: jobId }) })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      downloadUrl: 'https://storage.example/private-download?token=short-lived',
    })
    expect(mocks.createSignedUrl).toHaveBeenCalledWith(pdfPath, 300)
  })
})
