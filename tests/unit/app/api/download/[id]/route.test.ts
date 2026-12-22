import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  imageSingle: vi.fn(),
  imageIdEq: vi.fn(),
  fetch: vi.fn(),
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
    error: vi.fn(),
  },
}))

import { GET } from '@/app/api/download/[id]/route'

const trustedImageUrl = 'https://test.supabase.co/storage/v1/object/public/images/coloring-pages/page.png'

function createRequest() {
  return new NextRequest('http://localhost/api/download/image-1')
}

function setImageUrl(coloringPageUrl: string) {
  mocks.imageSingle.mockResolvedValue({
    data: {
      id: 'image-1',
      name: 'my drawing.jpg',
      coloring_page_url: coloringPageUrl,
    },
    error: null,
  })
}

describe('GET /api/download/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.imageIdEq.mockReturnValue({ single: mocks.imageSingle })
    vi.stubGlobal('fetch', mocks.fetch)
  })

  it('downloads a PNG only from the configured Supabase storage origin', async () => {
    setImageUrl(trustedImageUrl)
    mocks.fetch.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'Content-Type': 'image/png', 'Content-Length': '3' },
    }))

    const response = await GET(createRequest(), { params: Promise.resolve({ id: 'image-1' }) })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="coloring-page-my_drawing.png"'
    )
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect(mocks.fetch).toHaveBeenCalledWith(trustedImageUrl, { redirect: 'error' })
  })

  it.each([
    'https://attacker.example/storage/v1/object/public/images/page.png',
    'http://169.254.169.254/latest/meta-data',
    'https://test.supabase.co/storage/v1/object/public/other-bucket/page.png',
    'https://test.supabase.co/storage/v1/object/public/images/%2e%2e/secrets',
    'not a URL',
  ])('rejects an untrusted or malformed coloring page URL: %s', async (url) => {
    setImageUrl(url)

    const response = await GET(createRequest(), { params: Promise.resolve({ id: 'image-1' }) })

    expect(response.status).toBe(400)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('rejects redirects and non-image responses', async () => {
    setImageUrl(trustedImageUrl)
    mocks.fetch.mockResolvedValue(new Response('redirect', {
      status: 302,
      headers: { Location: 'http://169.254.169.254/' },
    }))

    const redirectResponse = await GET(createRequest(), { params: Promise.resolve({ id: 'image-1' }) })
    expect(redirectResponse.status).toBe(502)
    expect(mocks.fetch).toHaveBeenCalledWith(trustedImageUrl, { redirect: 'error' })

    mocks.fetch.mockResolvedValue(new Response('not an image', {
      headers: { 'Content-Type': 'text/html' },
    }))
    const contentResponse = await GET(createRequest(), { params: Promise.resolve({ id: 'image-1' }) })
    expect(contentResponse.status).toBe(502)
  })

  it('rejects images larger than the download limit', async () => {
    setImageUrl(trustedImageUrl)
    mocks.fetch.mockResolvedValue(new Response(null, {
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(10 * 1024 * 1024 + 1),
      },
    }))

    const response = await GET(createRequest(), { params: Promise.resolve({ id: 'image-1' }) })

    expect(response.status).toBe(502)

    mocks.fetch.mockResolvedValue(new Response(new Uint8Array(10 * 1024 * 1024 + 1), {
      headers: { 'Content-Type': 'image/png' },
    }))
    const streamedResponse = await GET(createRequest(), { params: Promise.resolve({ id: 'image-1' }) })
    expect(streamedResponse.status).toBe(502)
  })
})
