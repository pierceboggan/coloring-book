import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  imageSingle: vi.fn(),
  imageIdEq: vi.fn(),
  storageFetch: vi.fn(),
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
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: mocks.imageIdEq,
      })),
    })),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { GET } from '@/app/api/download/[id]/route'

const imageId = '4c21f368-413f-4f78-9a5e-39ec786c5c66'

function createRequest() {
  return new NextRequest(`http://localhost/api/download/${imageId}`, {
    headers: { Cookie: 'sb-access-token=session-token' },
  })
}

describe('GET /api/download/[id]', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.imageIdEq.mockReturnValue({ single: mocks.imageSingle })
    vi.stubGlobal('fetch', mocks.storageFetch)
  })

  it('rejects malformed image IDs before authenticating or querying', async () => {
    const response = await GET(createRequest(), {
      params: Promise.resolve({ id: 'not-a-uuid' }),
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'A valid image ID is required',
    })
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.imageSingle).not.toHaveBeenCalled()
  })

  it('requires a verified session before querying the image', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await GET(createRequest(), {
      params: Promise.resolve({ id: imageId }),
    })

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Authentication required',
    })
    expect(mocks.imageSingle).not.toHaveBeenCalled()
    expect(mocks.storageFetch).not.toHaveBeenCalled()
  })

  it('rejects downloads when the authenticated user does not own the image', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'requesting-user' } },
      error: null,
    })
    mocks.imageSingle.mockResolvedValue({
      data: {
        id: imageId,
        user_id: 'different-user',
        coloring_page_url: 'https://example.com/coloring-page.png',
        name: 'drawing.jpg',
      },
      error: null,
    })

    const response = await GET(createRequest(), {
      params: Promise.resolve({ id: imageId }),
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: 'You do not have permission to download this image',
    })
    expect(mocks.storageFetch).not.toHaveBeenCalled()
  })

  it('returns the coloring page for its authenticated owner', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'image-owner' } },
      error: null,
    })
    mocks.imageSingle.mockResolvedValue({
      data: {
        id: imageId,
        user_id: 'image-owner',
        coloring_page_url: 'https://example.com/coloring-page.png',
        name: 'drawing.jpg',
      },
      error: null,
    })
    mocks.storageFetch.mockResolvedValue({
      ok: true,
      arrayBuffer: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]).buffer),
    })

    const response = await GET(createRequest(), {
      params: Promise.resolve({ id: imageId }),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="coloring-page-drawing.png"'
    )
    expect(mocks.storageFetch).toHaveBeenCalledWith(
      'https://example.com/coloring-page.png'
    )
  })
})
