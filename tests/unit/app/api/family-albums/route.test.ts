// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { filterValue } from '../../../helpers/supabaseQueryMock'
import type { RecordedQuery, createSupabaseQueryMock } from '../../../helpers/supabaseQueryMock'

const mocks = vi.hoisted(() => ({
  getAuthenticatedUserId: vi.fn(),
}))

vi.mock('@/lib/server-auth', () => ({
  getAuthenticatedUserId: mocks.getAuthenticatedUserId,
}))

vi.mock('@/lib/supabase-admin', async () => {
  const { createSupabaseQueryMock } = await import('../../../helpers/supabaseQueryMock')
  const db = createSupabaseQueryMock()
  return { supabaseAdmin: { from: db.from, __db: db } }
})

vi.mock('@/lib/supabase', () => ({
  supabase: { from: vi.fn(() => { throw new Error('anon client must not be used for owner operations') }) },
}))

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { supabaseAdmin } from '@/lib/supabase-admin'
import { GET as listAlbums, POST as createAlbum } from '@/app/api/family-albums/route'
import { PATCH as updateAlbum } from '@/app/api/family-albums/[shareCode]/route'

const db = (supabaseAdmin as unknown as { __db: ReturnType<typeof createSupabaseQueryMock> }).__db

const OWNED_IMAGES = ['img-1', 'img-2', 'img-3']

function ownedImagesResolver(query: RecordedQuery) {
  if (query.table === 'images' && query.op === 'select') {
    const requested = (filterValue(query, 'in', 'id') as string[]) ?? []
    const owner = filterValue(query, 'eq', 'user_id')
    return {
      data: owner === 'owner' ? requested.filter(id => OWNED_IMAGES.includes(id)).map(id => ({ id })) : [],
      error: null,
    }
  }
  if (query.table === 'family_albums' && query.op === 'insert') {
    return { data: { id: 'album-1', ...(query.payload as object) }, error: null }
  }
  return { data: null, error: null }
}

function jsonRequest(url: string, method: string, body: unknown) {
  return new NextRequest(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('family album owner operations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.reset()
  })

  describe('POST /api/family-albums', () => {
    const create = (body: unknown) => createAlbum(jsonRequest('http://localhost/api/family-albums', 'POST', body))

    it('returns 401 without a verified session', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue(null)

      const response = await create({ title: 'Album', imageIds: ['img-1'], userId: 'owner' })

      expect(response.status).toBe(401)
      expect(db.from).not.toHaveBeenCalled()
    })

    it('rejects creating an album for a different user ID', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('intruder')

      const response = await create({ title: 'Album', imageIds: ['img-1'], userId: 'owner' })

      expect(response.status).toBe(403)
      expect(db.from).not.toHaveBeenCalled()
    })

    it('rejects images the user does not own', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('owner')
      db.setResolver(ownedImagesResolver)

      const response = await create({ title: 'Album', imageIds: ['img-1', 'someone-elses'] })

      expect(response.status).toBe(403)
      expect(db.queries.some(query => query.op === 'insert')).toBe(false)
    })

    it('rejects a cover image the user does not own', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('owner')
      db.setResolver(ownedImagesResolver)

      const response = await create({ title: 'Album', imageIds: ['img-1'], coverImageId: 'someone-elses' })

      expect(response.status).toBe(403)
      expect(db.queries.some(query => query.op === 'insert')).toBe(false)
    })

    it('creates the album for the session user with owned images', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('owner')
      db.setResolver(ownedImagesResolver)

      const response = await create({ title: 'Album', imageIds: ['img-1', 'img-2', 'img-1'], coverImageId: 'img-2' })

      expect(response.status).toBe(200)
      const albumInsert = db.queries.find(query => query.table === 'family_albums' && query.op === 'insert')!
      expect(albumInsert.payload).toMatchObject({ user_id: 'owner', cover_image_id: 'img-2' })
      const imageInsert = db.queries.find(query => query.table === 'album_images' && query.op === 'insert')!
      expect(imageInsert.payload).toEqual([
        expect.objectContaining({ album_id: 'album-1', image_id: 'img-1' }),
        expect.objectContaining({ album_id: 'album-1', image_id: 'img-2' }),
      ])
    })
  })

  describe('GET /api/family-albums', () => {
    it('returns 401 without a verified session', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue(null)

      const response = await listAlbums(new NextRequest('http://localhost/api/family-albums?userId=owner'))

      expect(response.status).toBe(401)
    })

    it('rejects listing another user\'s albums', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('intruder')

      const response = await listAlbums(new NextRequest('http://localhost/api/family-albums?userId=owner'))

      expect(response.status).toBe(403)
      expect(db.from).not.toHaveBeenCalled()
    })

    it('lists albums for the session user', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('owner')
      db.setResolver(() => ({ data: [{ id: 'album-1' }], error: null }))

      const response = await listAlbums(new NextRequest('http://localhost/api/family-albums'))

      expect(response.status).toBe(200)
      expect(filterValue(db.queries[0], 'eq', 'user_id')).toBe('owner')
    })
  })

  describe('PATCH /api/family-albums/[shareCode]', () => {
    const album = { id: 'album-1', user_id: 'owner', share_code: 'share-1', downloads_enabled: true }

    function patch(body: unknown) {
      return updateAlbum(
        jsonRequest('http://localhost/api/family-albums/share-1', 'PATCH', body),
        { params: { shareCode: 'share-1' } }
      )
    }

    function albumResolver(options: { coverOwned?: boolean; coverInAlbum?: boolean } = {}) {
      return (query: RecordedQuery) => {
        if (query.table === 'family_albums' && query.op === 'select') return { data: album, error: null }
        if (query.table === 'family_albums' && query.op === 'update') {
          return { data: { ...album, ...(query.payload as object) }, error: null }
        }
        if (query.table === 'images') return { data: options.coverOwned ? { id: 'img-9' } : null, error: null }
        if (query.table === 'album_images') return { data: options.coverInAlbum ? { image_id: 'img-9' } : null, error: null }
        throw new Error(`Unexpected query on ${query.table}`)
      }
    }

    it('returns 401 without a verified session, ignoring body userId', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue(null)

      const response = await patch({ userId: 'owner', downloadsEnabled: false })

      expect(response.status).toBe(401)
      expect(db.from).not.toHaveBeenCalled()
    })

    it('returns 403 when the session user does not own the album', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('intruder')
      db.setResolver(albumResolver())

      const response = await patch({ userId: 'owner', downloadsEnabled: false })

      expect(response.status).toBe(403)
      expect(db.queries.some(query => query.op === 'update')).toBe(false)
    })

    it('rejects a cover image that is not an owned image in the album', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('owner')

      db.setResolver(albumResolver({ coverOwned: false, coverInAlbum: true }))
      expect((await patch({ coverImageId: 'img-9' })).status).toBe(403)

      db.setResolver(albumResolver({ coverOwned: true, coverInAlbum: false }))
      expect((await patch({ coverImageId: 'img-9' })).status).toBe(403)

      expect(db.queries.some(query => query.op === 'update')).toBe(false)
    })

    it('lets the owner update settings', async () => {
      mocks.getAuthenticatedUserId.mockResolvedValue('owner')
      db.setResolver(albumResolver({ coverOwned: true, coverInAlbum: true }))

      const response = await patch({ downloadsEnabled: false, coverImageId: 'img-9' })

      expect(response.status).toBe(200)
      const update = db.queries.find(query => query.op === 'update')!
      expect(update.payload).toEqual({ downloads_enabled: false, cover_image_id: 'img-9' })
    })
  })
})
