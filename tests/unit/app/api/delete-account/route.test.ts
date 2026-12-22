import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  deleteUser: vi.fn(),
  from: vi.fn(),
  remove: vi.fn(),
  responses: {} as Record<string, { data: unknown; error: unknown }>,
  userFilterCalls: [] as Array<[string, string, string]>,
  deleteImages: vi.fn(),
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
      from: vi.fn((bucket: string) => ({ remove: (paths: string[]) => mocks.remove(bucket, paths) })),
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

function createRequest(authorization?: string) {
  return new NextRequest('http://localhost/api/delete-account', {
    method: 'DELETE',
    headers: authorization ? { authorization } : undefined,
  })
}

describe('DELETE /api/delete-account', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.userFilterCalls.length = 0
    mocks.responses = {
      images: {
        data: [{
          original_url: 'https://test.supabase.co/storage/v1/object/public/images/originals/photo.png',
          coloring_page_url: 'https://test.supabase.co/storage/v1/object/public/images/generated/page.png',
          variant_urls: [
            'https://test.supabase.co/storage/v1/object/public/images/generated/variant.png',
            'https://other.example/storage/v1/object/public/images/not-owned.png',
          ],
        }],
        error: null,
      },
      image_regenerations: {
        data: [{
          original_coloring_page_url: null,
          regenerated_coloring_page_url: 'https://test.supabase.co/storage/v1/object/public/images/generated/regenerated.png',
        }],
        error: null,
      },
      photobook_jobs: {
        data: [{
          pdf_path: '00000000-0000-4000-8000-000000000001.pdf',
          pdf_url: 'https://test.supabase.co/storage/v1/object/public/photobooks/00000000-0000-4000-8000-000000000001.pdf',
        }],
        error: null,
      },
      photobooks: {
        data: [{
          pdf_url: '00000000-0000-4000-8000-000000000002.pdf',
        }],
        error: null,
      },
    }

    mocks.from.mockImplementation((table: string) => ({
      select: vi.fn(() => ({
        eq: vi.fn((column: string, value: string) => {
          mocks.userFilterCalls.push([table, column, value])
          return Promise.resolve(mocks.responses[table])
        }),
      })),
      delete: vi.fn(() => ({
        eq: vi.fn(() => {
          mocks.deleteImages()
          return Promise.resolve({ error: null })
        }),
      })),
    }))
    mocks.getUser.mockResolvedValue({
      data: { user: { id: 'user-1', email: 'user@example.com' } },
      error: null,
    })
    mocks.remove.mockResolvedValue({ error: null })
    mocks.deleteUser.mockResolvedValue({ error: null })
  })

  it('removes all owned image variants and photobook PDFs before deleting the account', async () => {
    const response = await DELETE(createRequest('Bearer session-token'))

    expect(response.status).toBe(200)
    expect(mocks.userFilterCalls).toEqual([
      ['images', 'user_id', 'user-1'],
      ['image_regenerations', 'user_id', 'user-1'],
      ['photobook_jobs', 'user_id', 'user-1'],
      ['photobooks', 'user_id', 'user-1'],
    ])
    expect(mocks.remove).toHaveBeenCalledWith('images', [
      'originals/photo.png',
      'generated/page.png',
      'generated/regenerated.png',
    ])
    expect(mocks.remove).toHaveBeenCalledWith(
      'photobooks',
      ['00000000-0000-4000-8000-000000000001.pdf', '00000000-0000-4000-8000-000000000002.pdf']
    )
    expect(mocks.deleteImages).toHaveBeenCalled()
    expect(mocks.deleteUser).toHaveBeenCalledWith('user-1')
  })

  it('rejects a malformed authorization header', async () => {
    const response = await DELETE(createRequest('Bearer'))

    expect(response.status).toBe(401)
    expect(mocks.getUser).not.toHaveBeenCalled()
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('rejects an invalid session token', async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: null },
      error: new Error('invalid token'),
    })

    const response = await DELETE(createRequest('Bearer invalid-token'))

    expect(response.status).toBe(401)
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('returns an error and preserves account records if storage removal fails', async () => {
    mocks.remove.mockResolvedValue({ error: new Error('storage unavailable') })

    const response = await DELETE(createRequest('Bearer session-token'))

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Unable to remove stored images' })
    expect(mocks.deleteImages).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })

  it('does not delete the account if photobook storage removal fails', async () => {
    mocks.remove.mockImplementation((bucket: string) => ({
      error: bucket === 'photobooks' ? new Error('storage unavailable') : null,
    }))

    const response = await DELETE(createRequest('Bearer session-token'))

    expect(response.status).toBe(500)
    expect(mocks.deleteImages).not.toHaveBeenCalled()
    expect(mocks.deleteUser).not.toHaveBeenCalled()
  })
})
