import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  adminFrom: vi.fn(),
  queryResults: [] as Array<{ data: unknown; error: null }>,
  queryBuilders: [] as Array<{
    eq: ReturnType<typeof vi.fn>
    in: ReturnType<typeof vi.fn>
  }>,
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

const authenticatedUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function request(url: string) {
  return new NextRequest(`http://localhost${url}`)
}

function query(result: { data: unknown; error: null }) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    in: vi.fn(() => builder),
    then: (resolve: (value: typeof result) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  }

  mocks.queryBuilders.push(builder)
  return builder
}

describe('GET /api/collaborative/sessions filter security', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.queryResults = []
    mocks.queryBuilders = []
    mocks.adminFrom.mockImplementation(() => query(mocks.queryResults.shift()!))
  })

  it('rejects unauthenticated listing requests even if a userId is supplied', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await GET(request('/api/collaborative/sessions?userId=victim'))

    expect(response.status).toBe(401)
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('rejects malformed authenticated identifiers before querying sessions', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'victim,created_by.eq.attacker' } },
      error: null,
    })

    const response = await GET(request('/api/collaborative/sessions'))

    expect(response.status).toBe(401)
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('uses equality filters with the authenticated identity, ignoring the userId query parameter', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: authenticatedUserId } },
      error: null,
    })
    mocks.queryResults = [
      {
        data: [{ id: 'created-session', updated_at: '2025-02-02T00:00:00Z' }],
        error: null,
      },
      {
        data: [{ session_id: 'participated-session' }],
        error: null,
      },
      {
        data: [{ id: 'participated-session', updated_at: '2025-02-01T00:00:00Z' }],
        error: null,
      },
    ]

    const response = await GET(request(
      '/api/collaborative/sessions?userId=victim%2Ccreated_by.eq.attacker'
    ))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      sessions: [
        { id: 'created-session', updated_at: '2025-02-02T00:00:00Z' },
        { id: 'participated-session', updated_at: '2025-02-01T00:00:00Z' },
      ],
    })
    expect(mocks.queryBuilders[0].eq).toHaveBeenNthCalledWith(1, 'created_by', authenticatedUserId)
    expect(mocks.queryBuilders[1].eq).toHaveBeenCalledWith('user_id', authenticatedUserId)
    expect(mocks.queryBuilders[2].in).toHaveBeenCalledWith('id', ['participated-session'])
  })
})
