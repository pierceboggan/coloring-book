// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  authGetUser: vi.fn(),
  storageUpload: vi.fn(),
  imageInsert: vi.fn(),
  imageSingle: vi.fn()
}))

vi.mock('@/lib/supabase-admin', () => ({
  supabaseAdmin: {
    auth: {
      getUser: mocks.authGetUser
    },
    storage: {
      from: vi.fn(() => ({
        upload: mocks.storageUpload,
        getPublicUrl: vi.fn(() => ({
          data: { publicUrl: 'https://example.com/upload.png' }
        }))
      }))
    },
    from: vi.fn(() => ({
      insert: mocks.imageInsert
    }))
  }
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn()
  }
}))

import { POST } from '@/app/api/mobile/upload/route'

function createRequest(
  options: {
    authorization?: string
    file?: File
    userId?: string
    contentType?: string
    malformedBody?: string
  } = {}
) {
  const formData = new FormData()
  if (options.file) {
    formData.append('file', options.file)
  }
  if (options.userId !== undefined) {
    formData.append('userId', options.userId)
  }

  const headers = new Headers()
  if (options.authorization !== undefined) {
    headers.set('authorization', options.authorization)
  }
  if (options.contentType) {
    headers.set('content-type', options.contentType)
  }

  return new NextRequest('http://localhost/api/mobile/upload', {
    method: 'POST',
    headers,
    body: options.malformedBody ?? formData
  })
}

function createPngFile(size = 8) {
  const contents = new Uint8Array(size)
  contents.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return new File([contents], 'photo.png', { type: 'image/png' })
}

describe('POST /api/mobile/upload', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authGetUser.mockResolvedValue({
      data: { user: { id: 'authenticated-user' } },
      error: null
    })
    mocks.storageUpload.mockResolvedValue({ error: null })
    mocks.imageInsert.mockReturnValue({
      select: vi.fn(() => ({
        single: mocks.imageSingle
      }))
    })
    mocks.imageSingle.mockResolvedValue({
      data: { id: 'image-1', user_id: 'authenticated-user' },
      error: null
    })
  })

  it('requires a verified bearer session before parsing uploads', async () => {
    const response = await POST(createRequest({ file: createPngFile() }))

    expect(response.status).toBe(401)
    expect(mocks.authGetUser).not.toHaveBeenCalled()
    expect(mocks.storageUpload).not.toHaveBeenCalled()
  })

  it('rejects an invalid session', async () => {
    mocks.authGetUser.mockResolvedValue({
      data: { user: null },
      error: { message: 'Invalid token' }
    })

    const response = await POST(createRequest({
      authorization: 'Bearer invalid-token',
      file: createPngFile()
    }))

    expect(response.status).toBe(401)
    expect(mocks.storageUpload).not.toHaveBeenCalled()
  })

  it('rejects client-selected user IDs and malformed upload bodies', async () => {
    const spoofedUserResponse = await POST(createRequest({
      authorization: 'Bearer valid-token',
      userId: 'another-user',
      file: createPngFile()
    }))
    const malformedResponse = await POST(createRequest({
      authorization: 'Bearer valid-token',
      contentType: 'multipart/form-data; boundary=----test-boundary',
      malformedBody: 'not-multipart'
    }))

    expect(spoofedUserResponse.status).toBe(400)
    expect(malformedResponse.status).toBe(400)
    expect(mocks.storageUpload).not.toHaveBeenCalled()
    expect(mocks.imageInsert).not.toHaveBeenCalled()
  })

  it('rejects unsupported, mismatched, and oversized files', async () => {
    const unsupportedResponse = await POST(createRequest({
      authorization: 'Bearer valid-token',
      file: new File(['text'], 'payload.txt', { type: 'text/plain' })
    }))
    const mismatchedResponse = await POST(createRequest({
      authorization: 'Bearer valid-token',
      file: new File(['not a png'], 'photo.png', { type: 'image/png' })
    }))
    const oversizedFile = new File(
      [new Uint8Array(10 * 1024 * 1024 + 1)],
      'large.png',
      { type: 'image/png' }
    )
    const oversizedResponse = await POST(createRequest({
      authorization: 'Bearer valid-token',
      file: oversizedFile
    }))

    expect(unsupportedResponse.status).toBe(400)
    expect(mismatchedResponse.status).toBe(400)
    expect(oversizedResponse.status, await oversizedResponse.clone().text()).toBe(413)
    expect(mocks.storageUpload).not.toHaveBeenCalled()
  })

  it('stores an authenticated image under the session user ID', async () => {
    const response = await POST(createRequest({
      authorization: 'Bearer valid-token',
      file: createPngFile()
    }))

    expect(response.status, await response.clone().text()).toBe(200)
    expect(mocks.authGetUser).toHaveBeenCalledWith('valid-token')
    expect(mocks.storageUpload).toHaveBeenCalledWith(
      expect.stringMatching(/^uploads\/.+\.png$/),
      expect.any(Buffer),
      { contentType: 'image/png', upsert: false }
    )
    expect(mocks.imageInsert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'authenticated-user',
      status: 'processing'
    }))
  })
})
