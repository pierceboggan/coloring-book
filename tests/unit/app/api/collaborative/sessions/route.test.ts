import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  adminFrom: vi.fn(),
  adminSelect: vi.fn(),
  sessionEq: vi.fn(),
  sessionOr: vi.fn(),
  sessionOrder: vi.fn(),
  sessionSingle: vi.fn(),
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
    from: mocks.adminFrom,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { GET } from '@/app/api/collaborative/sessions/route'

const request = (url: string) => new NextRequest(`http://localhost${url}`)

describe('GET /api/collaborative/sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    const query = {
      eq: mocks.sessionEq,
      or: mocks.sessionOr,
      order: mocks.sessionOrder,
      single: mocks.sessionSingle,
    }

    mocks.adminFrom.mockReturnValue({ select: mocks.adminSelect })
    mocks.adminSelect.mockReturnValue(query)
    mocks.sessionEq.mockReturnValue(query)
    mocks.sessionOr.mockReturnValue(query)
    mocks.sessionOrder.mockResolvedValue({ data: [], error: null })
    mocks.sessionSingle.mockResolvedValue({
      data: { id: 'session-1', name: 'Shared session', image_id: 'image-1' },
      error: null,
    })
  })

  it('rejects an unauthenticated listing even when a userId is supplied', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await GET(request('/api/collaborative/sessions?userId=victim'))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Authentication required',
    })
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('lists only sessions scoped to the authenticated user and omits share codes', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })

    const response = await GET(request('/api/collaborative/sessions?userId=attacker'))

    expect(response.status).toBe(200)
    expect(mocks.sessionOr).toHaveBeenCalledWith(
      'created_by.eq.authenticated-user,participants.user_id.eq.authenticated-user'
    )
    expect(mocks.adminSelect).toHaveBeenCalledWith(expect.not.stringContaining('share_code'))
    expect(mocks.adminSelect).toHaveBeenCalledWith(
      expect.stringContaining('participants:collaborative_participants')
    )
  })

  it('rejects malformed share codes before querying sessions', async () => {
    const response = await GET(request('/api/collaborative/sessions?shareCode=not-valid'))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: 'Invalid shareCode' })
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })
})
