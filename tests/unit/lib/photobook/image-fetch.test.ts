import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchPhotobookImageBuffer,
  MAX_PHOTOBOOK_IMAGE_SIZE_BYTES,
  resolvePhotobookImageUrl,
} from '@/lib/photobook/image-fetch'

const supabaseUrl = 'https://example.supabase.co'

describe('photobook image fetching', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('resolves storage object paths to the configured images bucket', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', supabaseUrl)

    expect(resolvePhotobookImageUrl('coloring-pages/page one.png')).toBe(
      `${supabaseUrl}/storage/v1/object/public/images/coloring-pages/page%20one.png`
    )
  })

  it('rejects URLs outside the configured public storage bucket', () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', supabaseUrl)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    expect(() => resolvePhotobookImageUrl('http://127.0.0.1/admin')).toThrow()
    expect(() => resolvePhotobookImageUrl(`${supabaseUrl}/storage/v1/object/public/other/image.png`)).toThrow()
    expect(() => resolvePhotobookImageUrl('coloring-pages/%2e%2e/private.png')).toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses redirects to private or untrusted destinations before fetching them', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', supabaseUrl)
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchPhotobookImageBuffer('coloring-pages/page.png')).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('requires raster image content and enforces declared and streamed size limits', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', supabaseUrl)
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('not an image', {
        headers: { 'content-type': 'text/html' },
      }))
      .mockResolvedValueOnce(new Response('too large', {
        headers: {
          'content-type': 'image/png',
          'content-length': String(MAX_PHOTOBOOK_IMAGE_SIZE_BYTES + 1),
        },
      }))
      .mockResolvedValueOnce(new Response(new Uint8Array(MAX_PHOTOBOOK_IMAGE_SIZE_BYTES + 1), {
        headers: { 'content-type': 'image/png' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchPhotobookImageBuffer('coloring-pages/page.png')).rejects.toThrow(/content type/)
    await expect(fetchPhotobookImageBuffer('coloring-pages/page.png')).rejects.toThrow(/size/)
    await expect(fetchPhotobookImageBuffer('coloring-pages/page.png')).rejects.toThrow(/size/)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('fetches an allowed image URL and returns its bytes', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', supabaseUrl)
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-type': 'image/png' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchPhotobookImageBuffer(`${supabaseUrl}/storage/v1/object/public/images/coloring-pages/page.png`))
      .resolves.toEqual(Buffer.from([1, 2, 3]))
    expect(fetchMock).toHaveBeenCalledWith(
      `${supabaseUrl}/storage/v1/object/public/images/coloring-pages/page.png`,
      expect.objectContaining({ redirect: 'manual' })
    )
  })
})
