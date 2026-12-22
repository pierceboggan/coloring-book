import { describe, expect, it } from 'vitest'
import { generateShareCode } from '@/lib/share-code'

describe('generateShareCode', () => {
  it('generates unique 128-bit URL-safe codes', () => {
    const codes = Array.from({ length: 100 }, generateShareCode)

    expect(new Set(codes).size).toBe(codes.length)
    for (const code of codes) {
      expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/)
    }
  })
})
