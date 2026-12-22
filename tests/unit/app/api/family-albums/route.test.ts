import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  imageUserEq: vi.fn(),
  albumInsert: vi.fn(),
  albumSingle: vi.fn(),
  albumImagesInsert: vi.fn(),
  albumUserEq: vi.fn(),
  albumOrder: vi.fn(),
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
    from: vi.fn((table: string) => {
      if (table === 'images') {
        return {
          select: vi.fn(() => ({
            in: vi.fn(() => ({
              eq: mocks.imageUserEq,
            })),
          })),
        }
      }

      if (table === 'family_albums') {
        return {
          insert: mocks.albumInsert,
          select: vi.fn(() => ({
            eq: mocks.albumUserEq,
          })),
        }
      }

      if (table === 'album_images') {
        return {
          insert: mocks.albumImagesInsert,
        }
      }

      throw new Error(`Unexpected table: ${table}`)
    }),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { GET, POST } from '@/app/api/family-albums/route'

const album = {
  id: 'album-1',
  title: 'Family memories',
  description: '',
  share_code: 'share-code',
  cover_image_id: 'image-1',
  expires_at: null,
  comments_enabled: true,
  downloads_enabled: true,
}

function createPostRequest(body: string) {
  return new NextRequest('http://localhost/api/family-albums', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
}

function authenticateAs(userId: string | null) {
  mocks.authGetUser.mockResolvedValue({
    data: { user: userId ? { id: userId } : null },
    error: null,
  })
}

describe('/api/family-albums', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authenticateAs(null)
    mocks.imageUserEq.mockResolvedValue({
      data: [{ id: 'image-1' }],
      error: null,
    })
    mocks.albumSingle.mockResolvedValue({ data: album, error: null })
    mocks.albumImagesInsert.mockResolvedValue({ error: null })
    mocks.albumUserEq.mockReturnValue({ order: mocks.albumOrder })
    mocks.albumOrder.mockResolvedValue({ data: [album], error: null })
    mocks.albumInsert.mockReturnValue({
      select: vi.fn(() => ({ single: mocks.albumSingle })),
    })
  })

  it('creates an album for the authenticated owner, ignoring a supplied userId', async () => {
    authenticateAs('session-owner')

    const response = await POST(createPostRequest(JSON.stringify({
      title: 'Family memories',
      imageIds: ['image-1'],
      coverImageId: 'image-1',
      userId: 'attacker',
    })))

    expect(response.status).toBe(200)
    expect(mocks.imageUserEq).toHaveBeenCalledWith('user_id', 'session-owner')
    expect(mocks.albumInsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: 'session-owner' })
    )
    expect(mocks.albumImagesInsert).toHaveBeenCalledWith([
      expect.objectContaining({ image_id: 'image-1', album_id: 'album-1' }),
    ])
  })

  it('rejects unauthenticated album creation and listing', async () => {
    const postResponse = await POST(createPostRequest(JSON.stringify({
      title: 'Family memories',
      imageIds: ['image-1'],
    })))
    const getResponse = await GET(
      new NextRequest('http://localhost/api/family-albums?userId=attacker')
    )

    expect(postResponse.status).toBe(401)
    expect(getResponse.status).toBe(401)
    expect(mocks.albumInsert).not.toHaveBeenCalled()
    expect(mocks.albumUserEq).not.toHaveBeenCalled()
  })

  it('does not create an album when any selected image is not owned by the session user', async () => {
    authenticateAs('session-owner')
    mocks.imageUserEq.mockResolvedValue({ data: [], error: null })

    const response = await POST(createPostRequest(JSON.stringify({
      title: 'Family memories',
      imageIds: ['image-1'],
    })))

    expect(response.status).toBe(403)
    expect(mocks.albumInsert).not.toHaveBeenCalled()
  })

  it('rejects malformed album input before writing', async () => {
    authenticateAs('session-owner')

    const response = await POST(createPostRequest(JSON.stringify({
      title: 'Family memories',
      imageIds: 'image-1',
      coverImageId: 'not-selected',
    })))

    expect(response.status).toBe(400)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.albumInsert).not.toHaveBeenCalled()
  })

  it('lists albums only for the authenticated user, ignoring a supplied userId', async () => {
    authenticateAs('session-owner')

    const response = await GET(
      new NextRequest('http://localhost/api/family-albums?userId=attacker')
    )

    expect(response.status).toBe(200)
    expect(mocks.albumUserEq).toHaveBeenCalledWith('user_id', 'session-owner')
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      albums: [album],
    })
  })
})
