import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  selectUserEq: vi.fn(),
  selectStatusEq: vi.fn(),
  selectColoringPageIs: vi.fn(),
  update: vi.fn(),
  updateIdEq: vi.fn(),
  updateUserEq: vi.fn(),
  generateColoringPage: vi.fn(),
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
    from: mocks.from,
  },
}))

vi.mock('@/lib/openai', () => ({
  generateColoringPage: mocks.generateColoringPage,
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { POST } from '@/app/api/retry-processing/route'

function createRequest(body: string, cookie = 'sb-access-token=session-token') {
  return new NextRequest('http://localhost/api/retry-processing', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body,
  })
}

describe('POST /api/retry-processing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.from.mockReturnValue({
      select: mocks.select,
      update: mocks.update,
    })
    mocks.select.mockReturnValue({ eq: mocks.selectUserEq })
    mocks.selectUserEq.mockReturnValue({ eq: mocks.selectStatusEq })
    mocks.selectStatusEq.mockReturnValue({ is: mocks.selectColoringPageIs })
    mocks.update.mockReturnValue({ eq: mocks.updateIdEq })
    mocks.updateIdEq.mockReturnValue({ eq: mocks.updateUserEq })
    mocks.updateUserEq.mockResolvedValue({ error: null })
    mocks.generateColoringPage.mockResolvedValue('https://example.com/page.png')
    mocks.selectColoringPageIs.mockResolvedValue({ data: [], error: null })
  })

  it('uses the authenticated user for image selection and updates, ignoring a supplied userId', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })
    mocks.selectColoringPageIs.mockResolvedValue({
      data: [{
        id: 'image-1',
        user_id: 'authenticated-user',
        name: 'Drawing',
        original_url: 'https://example.com/original.png',
      }],
      error: null,
    })

    const response = await POST(createRequest(JSON.stringify({ userId: 'victim-user' })))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      processedCount: 1,
    })
    expect(mocks.selectUserEq).toHaveBeenCalledWith('user_id', 'authenticated-user')
    expect(mocks.generateColoringPage).toHaveBeenCalledWith('https://example.com/original.png')
    expect(mocks.updateIdEq).toHaveBeenCalledWith('id', 'image-1')
    expect(mocks.updateUserEq).toHaveBeenCalledWith('user_id', 'authenticated-user')
  })

  it('rejects unauthenticated requests without querying or processing images', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await POST(createRequest('{}'))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Authentication required',
    })
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.generateColoringPage).not.toHaveBeenCalled()
  })

  it('returns 400 for malformed JSON', async () => {
    const response = await POST(createRequest('{'))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Request body must be valid JSON',
    })
    expect(mocks.authGetUser).not.toHaveBeenCalled()
  })

  it('returns 400 for a non-object or invalid legacy userId field', async () => {
    for (const body of ['null', JSON.stringify({ userId: 7 })]) {
      const response = await POST(createRequest(body))

      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({
        error: 'Request body must be an object',
      })
    }

    expect(mocks.authGetUser).not.toHaveBeenCalled()
  })
})
