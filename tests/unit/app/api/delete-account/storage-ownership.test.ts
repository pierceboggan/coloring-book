import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  deleteUser: vi.fn(),
  from: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    auth: {
      getUser: mocks.getUser,
      admin: {
        deleteUser: mocks.deleteUser,
      },
    },
    from: mocks.from,
    storage: {
      from: vi.fn(() => ({ remove: mocks.remove })),
    },
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { DELETE } from '@/app/api/delete-account/route'

describe('DELETE /api/delete-account storage ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://test.supabase.co')

    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'user-1' } },
      error: null,
    })
    mocks.from.mockImplementation((table: string) => {
      if (table === 'images') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn().mockResolvedValue({
              data: [{
                original_url: 'https://test.supabase.co/storage/v1/object/public/images/users/user-1/uploads/original.png',
                coloring_page_url: 'https://test.supabase.co/storage/v1/object/sign/images/users/user-2/coloring-pages/victim.png?token=secret',
              }],
              error: null,
            }),
          })),
          delete: vi.fn(() => ({
            eq: vi.fn().mockResolvedValue({ error: null }),
          })),
        }
      }

      throw new Error(`Unexpected table: ${table}`)
    })
    mocks.remove.mockResolvedValue({ error: null })
    mocks.deleteUser.mockResolvedValue({ error: null })
  })

  it('deletes only same-origin objects under the authenticated user and configured bucket', async () => {
    const request = new NextRequest('http://localhost/api/delete-account', {
      method: 'DELETE',
      headers: { authorization: 'Bearer session-token' },
    })

    const response = await DELETE(request)

    expect(response.status).toBe(200)
    expect(mocks.remove).toHaveBeenCalledWith([
      'users/user-1/uploads/original.png',
    ])
    expect(mocks.deleteUser).toHaveBeenCalledWith('user-1')
  })

  it('does not delete malformed, foreign-origin, or wrong-bucket object URLs', async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'images') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn().mockResolvedValue({
              data: [{
                original_url: 'https://evil.example/storage/v1/object/public/images/users/user-1/uploads/foreign.png',
                coloring_page_url: 'https://test.supabase.co/storage/v1/object/public/other/users/user-1/page.png',
              }, {
                original_url: 'https://test.supabase.co/storage/v1/object/public/images/users/user-1/uploads/%ZZ.png',
                coloring_page_url: null,
              }],
              error: null,
            }),
          })),
          delete: vi.fn(() => ({
            eq: vi.fn().mockResolvedValue({ error: null }),
          })),
        }
      }

      throw new Error(`Unexpected table: ${table}`)
    })

    const request = new NextRequest('http://localhost/api/delete-account', {
      method: 'DELETE',
      headers: { authorization: 'Bearer session-token' },
    })

    const response = await DELETE(request)

    expect(response.status).toBe(200)
    expect(mocks.remove).not.toHaveBeenCalled()
  })
})
