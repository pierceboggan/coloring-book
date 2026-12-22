import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  createSignedUrl: vi.fn(),
  storageFrom: vi.fn(),
  addWatermark: vi.fn(),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    storage: {
      from: mocks.storageFrom,
    },
  },
}))

vi.mock('@/lib/imageProcessor', () => ({
  addWatermark: mocks.addWatermark,
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { createColoringPageStoragePath, generateColoringPageWithCustomPromptDetailed } from '@/lib/openai'

describe('coloring page storage paths', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.upload.mockResolvedValue({ error: null })
    mocks.createSignedUrl.mockResolvedValue({
      data: { signedUrl: 'https://storage.example/signed-page' },
      error: null,
    })
    mocks.storageFrom.mockReturnValue({
      upload: mocks.upload,
      createSignedUrl: mocks.createSignedUrl,
    })
    mocks.addWatermark.mockImplementation(async (buffer: Buffer) => buffer)
  })

  it('uses unique cryptographically random identifiers instead of provider timestamps', () => {
    const firstPath = createColoringPageStoragePath()
    const secondPath = createColoringPageStoragePath()

    expect(firstPath).toMatch(/^coloring-pages\/ephemeral\/coloring-page-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/)
    expect(secondPath).not.toBe(firstPath)
    expect(firstPath).not.toMatch(/openai|gemini|\d{13}/)
  })

  it('uploads generated pages to private storage under a random path and returns a short-lived signed URL', async () => {
    const originalFetch = vi.fn()
      .mockResolvedValueOnce(new Response(Buffer.from('original'), {
        headers: { 'Content-Type': 'image/jpeg' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        candidates: [{
          content: {
            parts: [{ inlineData: { data: 'cG5n' } }],
          },
        }],
      }), {
        headers: { 'Content-Type': 'application/json' },
      }))
    vi.stubGlobal('fetch', originalFetch)
    vi.stubEnv('GOOGLE_API_KEY', 'test-key')

    try {
      const result = await generateColoringPageWithCustomPromptDetailed(
        'https://source.example/original.jpg',
        'Create a coloring page',
        { provider: 'gemini', ownerId: 'owner-id' }
      )

      expect(mocks.storageFrom).toHaveBeenCalledWith('coloring-pages')
      expect(mocks.upload).toHaveBeenCalledWith(
        result.storagePath,
        expect.any(Buffer),
        { contentType: 'image/png' }
      )
      expect(result.storagePath).toMatch(/^coloring-pages\/owner-id\/coloring-page-[0-9a-f-]{36}\.png$/)
      expect(mocks.createSignedUrl).toHaveBeenCalledWith(result.storagePath, 60 * 60)
      expect(result.publicUrl).toBe('https://storage.example/signed-page')
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  })
})
