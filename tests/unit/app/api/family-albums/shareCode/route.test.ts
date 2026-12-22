import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  albumSingle: vi.fn(),
  albumEq: vi.fn(),
  albumSelect: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: mocks.albumSelect,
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

import { GET } from '@/app/api/family-albums/[shareCode]/route'

function createRequest(shareCode: string) {
  return new NextRequest(`http://localhost/api/family-albums/${shareCode}`)
}

describe('GET /api/family-albums/[shareCode]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.albumSelect.mockReturnValue({ eq: mocks.albumEq })
    mocks.albumEq.mockReturnValue({ single: mocks.albumSingle })
  })

  it('returns only public coloring-page fields for shared images and the cover', async () => {
    mocks.albumSingle.mockResolvedValue({
      data: {
        id: 'album-1',
        user_id: 'private-user',
        share_code: 'share-code',
        title: 'Family album',
        description: 'A shared album',
        created_at: '2025-01-01T00:00:00.000Z',
        cover_image_id: 'image-1',
        expires_at: null,
        comments_enabled: true,
        downloads_enabled: true,
        album_images: [
          {
            images: [{
              id: 'image-1',
              user_id: 'private-user',
              original_url: 'https://example.com/private-original.jpg',
              coloring_page_url: 'https://example.com/coloring-page.png',
              name: 'Drawing',
              status: 'completed',
              archived_at: null,
              is_favorite: true,
            }],
          },
          {
            images: [{
              id: 'image-2',
              user_id: 'private-user',
              original_url: 'https://example.com/another-private-original.jpg',
              coloring_page_url: 'https://example.com/another-coloring-page.png',
              name: 'Still processing',
              status: 'processing',
              archived_at: null,
              is_favorite: false,
            }],
          },
        ],
      },
      error: null,
    })

    const response = await GET(createRequest('share-code'), {
      params: { shareCode: 'share-code' },
    })

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.album.images).toEqual([
      {
        id: 'image-1',
        name: 'Drawing',
        coloring_page_url: 'https://example.com/coloring-page.png',
      },
    ])
    expect(body.album.coverImage).toEqual(body.album.images[0])
    expect(body.album.imageCount).toBe(1)
    expect(JSON.stringify(body)).not.toContain('original_url')
    expect(JSON.stringify(body)).not.toContain('private-original')
    expect(JSON.stringify(body)).not.toContain('user_id')
    expect(JSON.stringify(body)).not.toContain('is_favorite')

    const selectedFields = mocks.albumSelect.mock.calls[0][0] as string
    expect(selectedFields).not.toContain('original_url')
  })

  it('returns not found for an unknown or malformed share code', async () => {
    mocks.albumSingle.mockResolvedValue({
      data: null,
      error: { message: 'No rows found' },
    })

    const response = await GET(createRequest(''), {
      params: { shareCode: '' },
    })

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toEqual({ error: 'Album not found' })
  })
})
