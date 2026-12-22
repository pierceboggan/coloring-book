import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  eqUser: vi.fn(),
  imageIds: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mocks.getUser },
  })),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        in: mocks.imageIds,
      })),
    })),
    storage: {
      from: vi.fn(() => ({
        createSignedUrl: vi.fn(),
      })),
    },
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

import { POST } from '@/app/api/images/signed-urls/route'

function createRequest(body: string) {
  return new NextRequest('http://localhost/api/images/signed-urls', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
}

describe('POST /api/images/signed-urls', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.imageIds.mockReturnValue({ eq: mocks.eqUser })
    mocks.eqUser.mockResolvedValue({ data: [], error: null })
  })

  it('rejects malformed image IDs before accessing storage', async () => {
    const response = await POST(createRequest('{"imageIds":["not-an-id"]}'))

    expect(response.status).toBe(400)
    expect(mocks.getUser).not.toHaveBeenCalled()
  })

  it('requires an authenticated owner before creating signed URLs', async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: { message: 'No session' },
    })

    const response = await POST(createRequest('{"imageIds":["ca9f4df0-e584-4f36-a860-0dc8b0e9ed72"]}'))

    expect(response.status).toBe(401)
    expect(mocks.eqUser).not.toHaveBeenCalled()
  })

  it('rejects image IDs that are not owned by the authenticated user', async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'requester' } },
      error: null,
    })

    const response = await POST(createRequest('{"imageIds":["ca9f4df0-e584-4f36-a860-0dc8b0e9ed72"]}'))

    expect(response.status).toBe(403)
    expect(mocks.eqUser).toHaveBeenCalledWith('user_id', 'requester')
  })
})
