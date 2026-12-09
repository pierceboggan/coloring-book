// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { filterValue } from '../../../helpers/supabaseQueryMock'
import type { createSupabaseQueryMock } from '../../../helpers/supabaseQueryMock'

const mocks = vi.hoisted(() => ({
  getAuthenticatedUserId: vi.fn(),
  storageUpload: vi.fn(),
}))

vi.mock('@/lib/server-auth', () => ({
  getAuthenticatedUserId: mocks.getAuthenticatedUserId,
}))

vi.mock('@/lib/supabase-admin', async () => {
  const { createSupabaseQueryMock } = await import('../../../helpers/supabaseQueryMock')
  const db = createSupabaseQueryMock()
  return {
    supabaseAdmin: {
      from: db.from,
      storage: {
        from: () => ({
          upload: mocks.storageUpload,
          getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
        }),
      },
      __db: db,
    },
  }
})

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { supabaseAdmin } from '@/lib/supabase-admin'
import { GET as getImages } from '@/app/api/mobile/images/route'
import { POST as upload } from '@/app/api/mobile/upload/route'

const db = (supabaseAdmin as unknown as { __db: ReturnType<typeof createSupabaseQueryMock> }).__db

function uploadRequest(fields: Record<string, string | File>) {
  const formData = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    formData.append(key, value)
  }
  return new NextRequest('http://localhost/api/mobile/upload', {
    method: 'POST',
    headers: { Authorization: 'Bearer token' },
    body: formData,
  })
}

describe('mobile image endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.reset()
  })

  describe('GET /api/mobile/images', () => {
    it('returns 401 without a verified session', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue(null)

      const response = await getImages(new NextRequest('http://localhost/api/mobile/images?userId=victim'))

      expect(response.status).toBe(401)
      expect(db.from).not.toHaveBeenCalled()
    })

    it('rejects a caller-supplied userId for another user', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('user-a')

      const response = await getImages(new NextRequest('http://localhost/api/mobile/images?userId=user-b'))

      expect(response.status).toBe(403)
      expect(db.from).not.toHaveBeenCalled()
    })

    it('lists only images for the authenticated user', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('user-a')
      db.setResolver(() => ({ data: [{ id: 'img-1' }], error: null }))

      const response = await getImages(new NextRequest('http://localhost/api/mobile/images'))

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ data: [{ id: 'img-1' }] })
      expect(filterValue(db.queries[0], 'eq', 'user_id')).toBe('user-a')
    })
  })

  describe('POST /api/mobile/upload', () => {
    const file = () => new File(['data'], 'photo.png', { type: 'image/png' })

    it('returns 401 without a verified session', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue(null)

      const response = await upload(uploadRequest({ file: file(), userId: 'victim' }))

      expect(response.status).toBe(401)
      expect(mocks.storageUpload).not.toHaveBeenCalled()
      expect(db.from).not.toHaveBeenCalled()
    })

    it('rejects uploads on behalf of another user', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('user-a')

      const response = await upload(uploadRequest({ file: file(), userId: 'user-b' }))

      expect(response.status).toBe(403)
      expect(mocks.storageUpload).not.toHaveBeenCalled()
    })

    it('stores the image under the authenticated user', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('user-a')
      mocks.storageUpload.mockResolvedValue({ error: null })
      db.setResolver(query => ({ data: { id: 'img-1', ...(query.payload as object) }, error: null }))

      const response = await upload(uploadRequest({ file: file() }))

      expect(response.status).toBe(200)
      expect(db.queries[0].op).toBe('insert')
      expect(db.queries[0].payload).toMatchObject({ user_id: 'user-a', status: 'processing' })
    })
  })
})
