import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  userIdEq: vi.fn(),
  order: vi.fn(),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    auth: { getUser: mocks.authGetUser },
    from: mocks.from,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn() },
}))

import { GET } from '@/app/api/mobile/images/route'

function createRequest(url = 'http://localhost/api/mobile/images', token?: string) {
  return new NextRequest(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  })
}

describe('GET /api/mobile/images', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.from.mockReturnValue({ select: mocks.select })
    mocks.select.mockReturnValue({ eq: mocks.userIdEq })
    mocks.userIdEq.mockReturnValue({ order: mocks.order })
    mocks.order.mockResolvedValue({ data: [], error: null })
  })

  it('rejects requests without a bearer token before accessing the database', async () => {
    const response = await GET(createRequest())

    expect(response.status).toBe(401)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('rejects an empty bearer token before verifying or querying', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/mobile/images', {
        headers: { Authorization: 'Bearer   ' },
      })
    )

    expect(response.status).toBe(401)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('returns 401 when the bearer token is not a verified session', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: { message: 'Invalid token' },
    })

    const response = await GET(createRequest(undefined, 'invalid-token'))

    expect(response.status).toBe(401)
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('lists only the authenticated user images, ignoring a supplied userId', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'verified-user' } },
      error: null,
    })

    const response = await GET(
      createRequest('http://localhost/api/mobile/images?userId=attacker-user', 'valid-token')
    )

    expect(response.status).toBe(200)
    expect(mocks.authGetUser).toHaveBeenCalledWith('valid-token')
    expect(mocks.from).toHaveBeenCalledWith('images')
    expect(mocks.userIdEq).toHaveBeenCalledWith('user_id', 'verified-user')
    expect(mocks.userIdEq).not.toHaveBeenCalledWith('user_id', 'attacker-user')
  })
})
