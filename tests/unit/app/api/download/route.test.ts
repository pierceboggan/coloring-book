// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { filterValue } from '../../../helpers/supabaseQueryMock'
import type { RecordedQuery, createSupabaseQueryMock } from '../../../helpers/supabaseQueryMock'

const mocks = vi.hoisted(() => ({
  getAuthenticatedUserId: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock('@/lib/server-auth', () => ({
  getAuthenticatedUserId: mocks.getAuthenticatedUserId,
}))

vi.mock('@/lib/supabase-admin', async () => {
  const { createSupabaseQueryMock } = await import('../../../helpers/supabaseQueryMock')
  const db = createSupabaseQueryMock()
  return { supabaseAdmin: { from: db.from, __db: db } }
})

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

import { supabaseAdmin } from '@/lib/supabase-admin'
import { GET } from '@/app/api/download/[id]/route'

const db = (supabaseAdmin as unknown as { __db: ReturnType<typeof createSupabaseQueryMock> }).__db

const image = {
  id: 'img-1',
  user_id: 'owner',
  name: 'My "Pic"\r\nX-Injected: 1.jpg',
  coloring_page_url: 'https://cdn.test/page.png',
}

type DbState = {
  album?: Record<string, unknown> | null
  albumImage?: Record<string, unknown> | null
}

function resolveWith(state: DbState = {}) {
  return (query: RecordedQuery) => {
    if (query.table === 'images') return { data: image, error: null }
    if (query.table === 'family_albums') {
      return state.album ? { data: state.album, error: null } : { data: null, error: { code: 'PGRST116' } }
    }
    if (query.table === 'album_images') return { data: state.albumImage ?? null, error: null }
    throw new Error(`Unexpected table ${query.table}`)
  }
}

function download(query = '') {
  return GET(new NextRequest(`http://localhost/api/download/img-1${query}`), { params: { id: 'img-1' } })
}

describe('GET /api/download/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.reset()
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.fetch.mockResolvedValue(new Response(new Uint8Array([1, 2, 3])))
  })

  it('returns 401 without a session or share code', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue(null)

    const response = await download()

    expect(response.status).toBe(401)
    expect(db.from).not.toHaveBeenCalled()
  })

  it('lets the owner download with a sanitized filename', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue('owner')
    db.setResolver(resolveWith())

    const response = await download()

    expect(response.status).toBe(200)
    const disposition = response.headers.get('Content-Disposition') ?? ''
    expect(disposition).toBe('attachment; filename="coloring-page-My_Pic_X-Injected_1.png"')
    expect(db.queries[0].columns).toBe('id, user_id, name, coloring_page_url')
  })

  it('returns 403 for a different user', async () => {
    mocks.getAuthenticatedUserId.mockResolvedValue('intruder')
    db.setResolver(resolveWith())

    const response = await download()

    expect(response.status).toBe(403)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('allows downloads through a valid shared album', async () => {
    db.setResolver(resolveWith({
      album: { id: 'album-1', expires_at: null, downloads_enabled: true },
      albumImage: { image_id: 'img-1' },
    }))

    const response = await download('?shareCode=share-1')

    expect(response.status).toBe(200)
    expect(mocks.getAuthenticatedUserId).not.toHaveBeenCalled()
    const membership = db.queries.find(query => query.table === 'album_images')!
    expect(filterValue(membership, 'eq', 'album_id')).toBe('album-1')
    expect(filterValue(membership, 'eq', 'image_id')).toBe('img-1')
  })

  it('rejects share codes for albums that do not contain the image', async () => {
    db.setResolver(resolveWith({
      album: { id: 'album-1', expires_at: null, downloads_enabled: true },
      albumImage: null,
    }))

    const response = await download('?shareCode=share-1')

    expect(response.status).toBe(403)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('rejects shared downloads when the album disables downloads or has expired', async () => {
    db.setResolver(resolveWith({
      album: { id: 'album-1', expires_at: null, downloads_enabled: false },
      albumImage: { image_id: 'img-1' },
    }))
    expect((await download('?shareCode=share-1')).status).toBe(403)

    db.setResolver(resolveWith({
      album: { id: 'album-1', expires_at: '2000-01-01T00:00:00Z', downloads_enabled: true },
      albumImage: { image_id: 'img-1' },
    }))
    expect((await download('?shareCode=share-1')).status).toBe(403)
  })
})
