import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  albumSingle: vi.fn(),
  updateSingle: vi.fn(),
  albumShareCodeEq: vi.fn(),
  albumIdEq: vi.fn(),
  albumOwnerEq: vi.fn(),
  albumUpdate: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getUser: mocks.authGetUser,
    },
  })),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: {},
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: mocks.albumShareCodeEq,
      })),
      update: mocks.albumUpdate,
    })),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { PATCH } from '@/app/api/family-albums/[shareCode]/route'

const routeParams = { params: Promise.resolve({ shareCode: 'share-code' }) }
const album = {
  id: 'album-1',
  user_id: 'album-owner',
  downloads_enabled: true,
  comments_enabled: true,
  cover_image_id: null,
  expires_at: null,
}

function createRequest(body: string, cookie?: string) {
  return new NextRequest('http://localhost/api/family-albums/share-code', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body,
  })
}

describe('PATCH /api/family-albums/[shareCode]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.albumShareCodeEq.mockReturnValue({ single: mocks.albumSingle })
    mocks.albumIdEq.mockReturnValue({ eq: mocks.albumOwnerEq })
    mocks.albumOwnerEq.mockReturnValue({
      select: vi.fn(() => ({ single: mocks.updateSingle })),
    })
    mocks.albumUpdate.mockReturnValue({ eq: mocks.albumIdEq })
    mocks.albumSingle.mockResolvedValue({ data: album, error: null })
    mocks.updateSingle.mockResolvedValue({
      data: { ...album, downloads_enabled: false },
      error: null,
    })
  })

  it('rejects unauthenticated requests even when the body names the album owner', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await PATCH(
      createRequest(JSON.stringify({ userId: 'album-owner', downloadsEnabled: false })),
      routeParams
    )

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({ error: 'Authentication required' })
    expect(mocks.albumSingle).not.toHaveBeenCalled()
  })

  it('rejects a signed-in user who does not own the album regardless of the supplied userId', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'attacker' } },
      error: null,
    })

    const response = await PATCH(
      createRequest(JSON.stringify({ userId: 'album-owner', downloadsEnabled: false })),
      routeParams
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: 'You do not have permission to update this album',
    })
    expect(mocks.albumUpdate).not.toHaveBeenCalled()
  })

  it('updates an owned album using the authenticated identity, ignoring a forged userId', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'album-owner' } },
      error: null,
    })

    const response = await PATCH(
      createRequest(JSON.stringify({ userId: 'attacker', downloadsEnabled: false })),
      routeParams
    )

    expect(response.status).toBe(200)
    expect(mocks.albumUpdate).toHaveBeenCalledWith({ downloads_enabled: false })
    expect(mocks.albumOwnerEq).toHaveBeenCalledWith('user_id', 'album-owner')
  })

  it('returns 400 for malformed JSON instead of treating it as a server error', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'album-owner' } },
      error: null,
    })

    const response = await PATCH(createRequest('{'), routeParams)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Request body must be valid JSON',
    })
    expect(mocks.albumSingle).not.toHaveBeenCalled()
  })
})
