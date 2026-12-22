import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  adminFrom: vi.fn(),
  queryResults: [] as Array<{ data: unknown; error: null }>,
  queryBuilders: [] as Array<{
    eq: ReturnType<typeof vi.fn>
    insert: ReturnType<typeof vi.fn>
    update: ReturnType<typeof vi.fn>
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

import { DELETE, POST } from '@/app/api/collaborative/sessions/[sessionId]/join/route'

const authenticatedUserId = 'authenticated-user'
const sessionId = 'session-1'

function request(method: string, body?: string) {
  return new NextRequest(`http://localhost/api/collaborative/sessions/${sessionId}/join`, {
    method,
    ...(body === undefined ? {} : { body }),
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
  })
}

function query(result: { data: unknown; error: null }) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    insert: vi.fn(() => builder),
    update: vi.fn(() => builder),
    single: vi.fn(() => Promise.resolve(result)),
    then: (resolve: (value: typeof result) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  }

  mocks.queryBuilders.push(builder)
  return builder
}

describe('collaborative session join and leave identity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.queryResults = []
    mocks.queryBuilders = []
    mocks.adminFrom.mockImplementation(() => query(mocks.queryResults.shift()!))
  })

  it('rejects unauthenticated join requests regardless of the supplied userId', async () => {
    mocks.authGetUser.mockResolvedValue({ data: { user: null }, error: null })

    const response = await POST(request('POST', JSON.stringify({
      userId: 'victim',
      userName: 'Attacker',
    })), { params: Promise.resolve({ sessionId }) })

    expect(response.status).toBe(401)
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('rejects malformed join input before querying session data', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: authenticatedUserId } },
      error: null,
    })

    const response = await POST(request('POST', '{'), {
      params: Promise.resolve({ sessionId }),
    })

    expect(response.status).toBe(400)
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('rejects a join identity that differs from the authenticated user', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: authenticatedUserId } },
      error: null,
    })

    const response = await POST(request('POST', JSON.stringify({
      userId: 'victim',
      userName: 'Attacker',
    })), { params: Promise.resolve({ sessionId }) })

    expect(response.status).toBe(403)
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('uses the authenticated identity when adding a participant without a body userId', async () => {
    const participant = { id: 'participant-1', user_id: authenticatedUserId }
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: authenticatedUserId } },
      error: null,
    })
    mocks.queryResults = [
      { data: { id: sessionId, name: 'Session', is_active: true }, error: null },
      { data: null, error: null },
      { data: participant, error: null },
      { data: [participant], error: null },
    ]

    const response = await POST(request('POST', JSON.stringify({ userName: '  Alice  ' })), {
      params: Promise.resolve({ sessionId }),
    })

    expect(response.status).toBe(200)
    expect(mocks.queryBuilders[1].eq).toHaveBeenNthCalledWith(2, 'user_id', authenticatedUserId)
    expect(mocks.queryBuilders[2].insert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: authenticatedUserId, user_name: 'Alice' })
    )
  })

  it('rejects a leave request targeting a different user', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: authenticatedUserId } },
      error: null,
    })

    const response = await DELETE(request('DELETE', JSON.stringify({ userId: 'victim' })), {
      params: Promise.resolve({ sessionId }),
    })

    expect(response.status).toBe(403)
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('marks only the authenticated participant offline on leave', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: authenticatedUserId } },
      error: null,
    })
    mocks.queryResults = [{ data: null, error: null }]

    const response = await DELETE(request('DELETE', JSON.stringify({})), {
      params: Promise.resolve({ sessionId }),
    })

    expect(response.status).toBe(200)
    expect(mocks.queryBuilders[0].eq).toHaveBeenNthCalledWith(2, 'user_id', authenticatedUserId)
  })
})
