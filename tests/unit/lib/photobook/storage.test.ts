import { describe, expect, it } from 'vitest'
import { createPhotobookStoragePath, isPhotobookStoragePath } from '@/lib/photobook/storage'

describe('photobook storage paths', () => {
  it('creates unique opaque PDF paths without user or timestamp data', () => {
    const firstPath = createPhotobookStoragePath()
    const secondPath = createPhotobookStoragePath()

    expect(firstPath).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pdf$/i
    )
    expect(secondPath).not.toBe(firstPath)
    expect(firstPath).not.toContain('user')
    expect(isPhotobookStoragePath(firstPath)).toBe(true)
  })

  it.each(['', '../photobook.pdf', 'photobook-user-123.pdf', 'not-a-uuid.pdf'])(
    'rejects malformed storage paths: %s',
    (path) => {
      expect(isPhotobookStoragePath(path)).toBe(false)
    }
  )
})
