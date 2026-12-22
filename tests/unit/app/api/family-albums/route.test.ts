import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  supabaseFrom: vi.fn(),
}))

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: mocks.supabaseFrom,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { POST } from '@/app/api/family-albums/route'

function createRequest(body: string) {
  return new NextRequest('http://localhost/api/family-albums', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  })
}

describe('POST /api/family-albums', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns 400 for malformed JSON without accessing the database', async () => {
    const response = await POST(createRequest('{'))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Request body must be valid JSON',
    })
    expect(mocks.supabaseFrom).not.toHaveBeenCalled()
  })
})
