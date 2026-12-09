// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { filterValue } from '../../../helpers/supabaseQueryMock'
import type { createSupabaseQueryMock } from '../../../helpers/supabaseQueryMock'

const mocks = vi.hoisted(() => ({
  getAuthenticatedUserId: vi.fn(),
  enqueuePhotobookJob: vi.fn(),
  after: vi.fn(),
}))

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: mocks.after,
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: (_options: unknown, callback: (span: unknown) => unknown) =>
    callback({ setAttribute: vi.fn(), setStatus: vi.fn() }),
  captureException: vi.fn(),
}))

vi.mock('@/lib/server-auth', () => ({
  getAuthenticatedUserId: mocks.getAuthenticatedUserId,
}))

vi.mock('@/lib/photobook/queue', () => ({
  enqueuePhotobookJob: mocks.enqueuePhotobookJob,
  processPhotobookQueue: vi.fn(),
}))

vi.mock('@/lib/supabase-admin', async () => {
  const { createSupabaseQueryMock } = await import('../../../helpers/supabaseQueryMock')
  const db = createSupabaseQueryMock()
  return { supabaseAdmin: { from: db.from, __db: db } }
})

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { supabaseAdmin } from '@/lib/supabase-admin'
import { POST } from '@/app/api/generate-photobook/route'

const db = (supabaseAdmin as unknown as { __db: ReturnType<typeof createSupabaseQueryMock> }).__db

function row(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    user_id: 'owner',
    name: `Page ${id}`,
    coloring_page_url: `https://cdn.test/${id}.png`,
    status: 'completed',
    archived_at: null,
    ...overrides,
  }
}

function request(body: unknown) {
  return new NextRequest('http://localhost/api/generate-photobook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/generate-photobook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.reset()
    mocks.enqueuePhotobookJob.mockResolvedValue({ id: 'job-1', status: 'queued', created_at: 'now' })
  })

  it('returns 401 without a verified session', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue(null)

    const response = await POST(request({ imageIds: ['a'], title: 'Book', userId: 'owner' }))

    expect(response.status).toBe(401)
    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('rejects jobs for a different user ID', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue('intruder')

    const response = await POST(request({ imageIds: ['a'], title: 'Book', userId: 'owner' }))

    expect(response.status).toBe(403)
    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('rejects images owned by another user or missing', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue('owner')
    db.setResolver(() => ({ data: [row('a'), row('b', { user_id: 'someone-else' })], error: null }))

    expect((await POST(request({ imageIds: ['a', 'b'], title: 'Book' }))).status).toBe(403)
    expect((await POST(request({ imageIds: ['a', 'missing'], title: 'Book' }))).status).toBe(403)
    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('rejects incomplete or archived images', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue('owner')

    db.setResolver(() => ({ data: [row('a', { status: 'processing' })], error: null }))
    expect((await POST(request({ imageIds: ['a'], title: 'Book' }))).status).toBe(400)

    db.setResolver(() => ({ data: [row('a', { archived_at: '2026-01-01T00:00:00Z' })], error: null }))
    expect((await POST(request({ imageIds: ['a'], title: 'Book' }))).status).toBe(400)

    expect(mocks.enqueuePhotobookJob).not.toHaveBeenCalled()
  })

  it('enforces the server-side page limit', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue('owner')
    const imageIds = Array.from({ length: 21 }, (_, index) => `img-${index}`)

    const response = await POST(request({ imageIds, title: 'Book' }))

    expect(response.status).toBe(400)
    expect(db.from).not.toHaveBeenCalled()
  })

  it('builds the job from stored images, ignoring client-provided URLs', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue('owner')
    db.setResolver(() => ({ data: [row('b'), row('a')], error: null }))

    const response = await POST(request({
      images: [
        { id: 'a', coloring_page_url: 'https://evil.test/a.png' },
        { id: 'b', coloring_page_url: 'https://evil.test/b.png' },
      ],
      title: 'Book',
    }))

    expect(response.status).toBe(200)
    expect(filterValue(db.queries[0], 'in', 'id')).toEqual(['a', 'b'])
    expect(mocks.enqueuePhotobookJob).toHaveBeenCalledWith({
      title: 'Book',
      userId: 'owner',
      images: [
        { id: 'a', name: 'Page a', coloring_page_url: 'https://cdn.test/a.png' },
        { id: 'b', name: 'Page b', coloring_page_url: 'https://cdn.test/b.png' },
      ],
    })
  })
})
