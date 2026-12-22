import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  adminFrom: vi.fn(),
  imageEq: vi.fn(),
  imageSingle: vi.fn(),
  sessionUniqueEq: vi.fn(),
  sessionUniqueSingle: vi.fn(),
  sessionInsert: vi.fn(),
  createdSessionSingle: vi.fn(),
  participantInsert: vi.fn(),
  sessionFullEq: vi.fn(),
  sessionFullSingle: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(() => ({
    auth: {
      getUser: mocks.authGetUser,
    },
  })),
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    from: mocks.adminFrom,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { POST } from '@/app/api/collaborative/sessions/route'

function createRequest(body: string) {
  return new NextRequest('http://localhost/api/collaborative/sessions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: 'sb-access-token=session-token',
    },
    body,
  })
}

const validBody = {
  name: 'Shared session',
  imageId: 'image-1',
  userId: 'authenticated-user',
  userName: 'Authenticated User',
}

describe('POST /api/collaborative/sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    mocks.imageEq.mockReturnValue({ single: mocks.imageSingle })
    mocks.sessionUniqueEq.mockReturnValue({ single: mocks.sessionUniqueSingle })
    mocks.sessionInsert.mockReturnValue({
      select: () => ({ single: mocks.createdSessionSingle }),
    })
    mocks.sessionFullEq.mockReturnValue({ single: mocks.sessionFullSingle })

    mocks.adminFrom.mockImplementation((table: string) => {
      if (table === 'images') {
        return { select: () => ({ eq: mocks.imageEq }) }
      }

      if (table === 'collaborative_sessions') {
        return {
          select: (columns: string) => ({
            eq: columns === 'id' ? mocks.sessionUniqueEq : mocks.sessionFullEq,
          }),
          insert: mocks.sessionInsert,
        }
      }

      if (table === 'collaborative_participants') {
        return { insert: mocks.participantInsert }
      }

      throw new Error(`Unexpected table: ${table}`)
    })
  })

  it('rejects malformed JSON before authentication or database access', async () => {
    const response = await POST(createRequest('{'))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Request body must be valid JSON',
    })
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('rejects a malformed request body', async () => {
    const response = await POST(createRequest(JSON.stringify({
      ...validBody,
      imageId: ' ',
    })))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({
      error: 'Valid name, imageId, userId, and userName are required',
    })
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('requires a verified session', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    })

    const response = await POST(createRequest(JSON.stringify(validBody)))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toEqual({
      error: 'Authentication required',
    })
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('rejects a client-supplied user ID that differs from the verified user', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })

    const response = await POST(createRequest(JSON.stringify({
      ...validBody,
      userId: 'victim-user',
    })))

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: 'userId must match the authenticated user',
    })
    expect(mocks.adminFrom).not.toHaveBeenCalled()
  })

  it('rejects images owned by another user without creating a session', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })
    mocks.imageSingle.mockResolvedValue({
      data: { id: 'image-1', user_id: 'victim-user' },
      error: null,
    })

    const response = await POST(createRequest(JSON.stringify(validBody)))

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      error: 'You do not have permission to share this image',
    })
    expect(mocks.adminFrom).toHaveBeenCalledTimes(1)
    expect(mocks.adminFrom).toHaveBeenCalledWith('images')
    expect(mocks.sessionInsert).not.toHaveBeenCalled()
  })

  it('creates the session and participant using the verified user ID', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null,
    })
    mocks.imageSingle.mockResolvedValue({
      data: { id: 'image-1', user_id: 'authenticated-user' },
      error: null,
    })
    mocks.sessionUniqueSingle.mockResolvedValue({
      data: null,
      error: { code: 'PGRST116' },
    })
    mocks.createdSessionSingle.mockResolvedValue({
      data: { id: 'session-1', name: validBody.name },
      error: null,
    })
    mocks.participantInsert.mockResolvedValue({ error: null })
    mocks.sessionFullSingle.mockResolvedValue({
      data: { id: 'session-1', participants: [] },
      error: null,
    })

    const response = await POST(createRequest(JSON.stringify(validBody)))

    expect(response.status).toBe(200)
    expect(mocks.sessionInsert).toHaveBeenCalledWith(expect.objectContaining({
      image_id: 'image-1',
      created_by: 'authenticated-user',
    }))
    expect(mocks.participantInsert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'authenticated-user',
      user_name: 'Authenticated User',
    }))
  })
})
