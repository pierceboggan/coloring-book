// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  adminGetUser: vi.fn(),
  cookieGetUser: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({ auth: { getUser: mocks.cookieGetUser } })),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: { auth: { getUser: mocks.adminGetUser } },
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { getAuthenticatedUserId } from '@/lib/server-auth'

function request(headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/test', { headers })
}

describe('getAuthenticatedUserId', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('verifies a bearer token with the admin client', async () => {
    mocks.adminGetUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })

    await expect(getAuthenticatedUserId(request({ Authorization: 'Bearer token-123' }))).resolves.toBe('user-1')
    expect(mocks.adminGetUser).toHaveBeenCalledWith('token-123')
    expect(mocks.cookieGetUser).not.toHaveBeenCalled()
  })

  it('returns null for an invalid bearer token without falling back to cookies', async () => {
    mocks.adminGetUser.mockResolvedValue({ data: { user: null }, error: new Error('invalid') })

    await expect(getAuthenticatedUserId(request({ Authorization: 'Bearer bad' }))).resolves.toBeNull()
    expect(mocks.cookieGetUser).not.toHaveBeenCalled()
  })

  it('falls back to the cookie session when no bearer token is sent', async () => {
    mocks.cookieGetUser.mockResolvedValue({ data: { user: { id: 'cookie-user' } }, error: null })

    await expect(getAuthenticatedUserId(request())).resolves.toBe('cookie-user')
    expect(mocks.adminGetUser).not.toHaveBeenCalled()
  })

  it('returns null when there is no session', async () => {
    mocks.cookieGetUser.mockResolvedValue({ data: { user: null }, error: new Error('Auth session missing') })

    await expect(getAuthenticatedUserId(request())).resolves.toBeNull()
  })
})
