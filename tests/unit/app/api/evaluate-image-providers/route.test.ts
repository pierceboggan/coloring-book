import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getAuthenticatedUser: vi.fn(),
  evaluateImageProviders: vi.fn(),
  imageMaybeSingle: vi.fn(),
  lookup: vi.fn(),
}))

vi.mock('node:dns/promises', () => ({
  lookup: mocks.lookup,
  default: { lookup: mocks.lookup },
}))

vi.mock('@sentry/nextjs', () => ({
  startSpan: (_options: unknown, callback: (span: { setAttribute: () => void }) => unknown) =>
    callback({ setAttribute: () => {} }),
  captureException: vi.fn(),
}))

vi.mock('@/lib/api-auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth')>('@/lib/api-auth')
  return { ...actual, getAuthenticatedUser: mocks.getAuthenticatedUser }
})

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({ maybeSingle: mocks.imageMaybeSingle })),
      })),
    })),
  },
}))

vi.mock('@/lib/openai', () => ({
  isImageGenerationProvider: (value: unknown) => value === 'openai' || value === 'gemini',
  createDefaultColoringPrompt: () => ({ prompt: 'default prompt', detailLevel: 'auto' }),
  evaluateImageProviders: mocks.evaluateImageProviders,
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { POST } from '@/app/api/evaluate-image-providers/route'

const STORAGE_URL = 'https://project.supabase.co'
const OBJECT_URL = `${STORAGE_URL}/storage/v1/object/public/images/user-1/photo.png`

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/evaluate-image-providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/evaluate-image-providers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', STORAGE_URL)
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    mocks.lookup.mockResolvedValue([{ address: '104.18.1.1', family: 4 }])
    mocks.evaluateImageProviders.mockResolvedValue([
      { provider: 'openai', success: true, result: { publicUrl: 'https://cdn/out.png' } },
    ])
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('requires authentication', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue(null)

    const response = await POST(request({ imageUrl: OBJECT_URL }))

    expect(response.status).toBe(401)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('restricts non-admin users outside development', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'user-1', email: 'someone@example.com' })

    const response = await POST(request({ imageUrl: OBJECT_URL }))

    expect(response.status).toBe(403)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('rejects URLs outside approved storage, such as cloud metadata endpoints', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'admin-ssrf', email: 'admin@example.com' })

    const response = await POST(request({ imageUrl: 'http://169.254.169.254/latest/meta-data' }))

    expect(response.status).toBe(400)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('rejects images the admin does not own when evaluating by imageId', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'admin-owner', email: 'admin@example.com' })
    mocks.imageMaybeSingle.mockResolvedValue({
      data: { id: 'image-1', user_id: 'someone-else', original_url: OBJECT_URL },
      error: null,
    })

    const response = await POST(request({ imageId: 'image-1' }))

    expect(response.status).toBe(404)
    expect(mocks.evaluateImageProviders).not.toHaveBeenCalled()
  })

  it('evaluates approved storage images for admins', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'admin-ok', email: 'Admin@Example.com' })

    const response = await POST(request({ imageUrl: OBJECT_URL, providers: ['openai'] }))

    expect(response.status).toBe(200)
    expect(mocks.evaluateImageProviders).toHaveBeenCalledWith(OBJECT_URL, 'default prompt', ['openai'], {
      detail: 'auto',
    })
  })

  it('rate limits repeated evaluations per user', async () => {
    mocks.getAuthenticatedUser.mockResolvedValue({ id: 'admin-burst', email: 'admin@example.com' })

    const statuses: number[] = []
    for (let attempt = 0; attempt < 6; attempt += 1) {
      statuses.push((await POST(request({ imageUrl: OBJECT_URL }))).status)
    }

    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200])
    expect(statuses[5]).toBe(429)
  })
})
