import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { createServerClientMock } = vi.hoisted(() => ({
  createServerClientMock: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: createServerClientMock,
}))

import { middleware } from '@/middleware'

function mockSupabaseSession(session: { user: { id: string } } | null) {
  createServerClientMock.mockReturnValue({
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session } }),
    },
  })
}

describe('middleware authentication', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-anon-key')
    vi.stubEnv('NEXT_PUBLIC_ENABLE_DEV_AUTH_BYPASS', 'false')
    createServerClientMock.mockReset()
    mockSupabaseSession(null)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('skips Supabase session checks when the development bypass is enabled', async () => {
    vi.stubEnv('NEXT_PUBLIC_ENABLE_DEV_AUTH_BYPASS', 'true')

    const response = await middleware(
      new NextRequest('http://localhost/dashboard')
    )

    expect(response.status).toBe(200)
    expect(createServerClientMock).not.toHaveBeenCalled()
  })

  it('redirects unauthenticated dashboard requests to the home page', async () => {
    const response = await middleware(
      new NextRequest('http://localhost/dashboard')
    )

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('http://localhost/')
  })

  it('rejects unauthenticated requests to protected APIs', async () => {
    const response = await middleware(
      new NextRequest('http://localhost/api/images/image-id')
    )

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Authentication required',
    })
  })

  it('allows authenticated requests to protected APIs', async () => {
    mockSupabaseSession({ user: { id: 'user-id' } })

    const response = await middleware(
      new NextRequest('http://localhost/api/images/image-id')
    )

    expect(response.status).toBe(200)
  })
})
