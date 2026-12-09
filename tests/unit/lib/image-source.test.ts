import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const lookupMock = vi.hoisted(() => vi.fn())

vi.mock('node:dns/promises', () => ({
  lookup: lookupMock,
  default: { lookup: lookupMock },
}))

import {
  assertApprovedImageUrl,
  createGuardedLookup,
  fetchImageWithLimits,
  ImageSourceError,
  isPrivateOrReservedAddress,
} from '@/lib/image-source'

const STORAGE_URL = 'https://project.supabase.co'
const OBJECT_URL = `${STORAGE_URL}/storage/v1/object/public/images/user-1/photo.png`

describe('isPrivateOrReservedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:a9fe:a9fe',
  ])('rejects %s', (address) => {
    expect(isPrivateOrReservedAddress(address)).toBe(true)
  })

  it.each(['104.18.1.1', '8.8.8.8', '2606:4700::1'])('allows public address %s', (address) => {
    expect(isPrivateOrReservedAddress(address)).toBe(false)
  })
})

describe('assertApprovedImageUrl', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', STORAGE_URL)
    lookupMock.mockResolvedValue([{ address: '104.18.1.1', family: 4 }])
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    lookupMock.mockReset()
  })

  it('accepts public objects in the configured Supabase storage', async () => {
    await expect(assertApprovedImageUrl(OBJECT_URL)).resolves.toBeInstanceOf(URL)
  })

  it.each([
    ['another host', 'https://evil.example.com/storage/v1/object/public/images/a.png'],
    ['a metadata endpoint', 'http://169.254.169.254/latest/meta-data'],
    ['a non-storage path', `${STORAGE_URL}/rest/v1/images`],
    ['plain HTTP', 'http://project.supabase.co/storage/v1/object/public/images/a.png'],
    ['embedded credentials', 'https://user:pass@project.supabase.co/storage/v1/object/public/images/a.png'],
    ['a malformed URL', 'not a url'],
  ])('rejects %s', async (_label, url) => {
    await expect(assertApprovedImageUrl(url)).rejects.toBeInstanceOf(ImageSourceError)
  })

  it('rejects storage hosts that resolve to private addresses', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])

    await expect(assertApprovedImageUrl(OBJECT_URL)).rejects.toThrow('disallowed network address')
  })

  it('allows a local Supabase instance outside production', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321')
    vi.stubEnv('NODE_ENV', 'development')

    await expect(
      assertApprovedImageUrl('http://127.0.0.1:54321/storage/v1/object/public/images/a.png'),
    ).resolves.toBeInstanceOf(URL)
  })

  it('does not allow a local Supabase instance in production', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321')
    vi.stubEnv('NODE_ENV', 'production')

    await expect(
      assertApprovedImageUrl('http://127.0.0.1:54321/storage/v1/object/public/images/a.png'),
    ).rejects.toBeInstanceOf(ImageSourceError)
  })
})

describe('fetchImageWithLimits', () => {
  it('returns the image and disables redirects', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }),
    )

    const result = await fetchImageWithLimits(OBJECT_URL, { fetchImpl })

    expect(result.mimeType).toBe('image/png')
    expect(result.buffer).toEqual(Buffer.from([1, 2, 3]))
    expect(fetchImpl).toHaveBeenCalledWith(OBJECT_URL, expect.objectContaining({ redirect: 'error' }))
  })

  it('rejects responses whose declared size exceeds the limit', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(new Uint8Array(4), { headers: { 'content-length': '1000' } }),
    )

    await expect(fetchImageWithLimits(OBJECT_URL, { fetchImpl, maxBytes: 10 })).rejects.toThrow('maximum size')
  })

  it('rejects streamed bodies that exceed the limit without a content-length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8))
        controller.enqueue(new Uint8Array(8))
        controller.close()
      },
    })
    const fetchImpl = vi.fn().mockResolvedValue(new Response(stream))

    await expect(fetchImageWithLimits(OBJECT_URL, { fetchImpl, maxBytes: 10 })).rejects.toThrow('maximum size')
  })

  it('times out slow downloads', async () => {
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    }))

    await expect(
      fetchImageWithLimits(OBJECT_URL, { fetchImpl: fetchImpl as unknown as typeof fetch, timeoutMs: 10 }),
    ).rejects.toThrow('timed out')
  })
})

describe('createGuardedLookup', () => {
  it('fails the socket lookup when the host resolves to a private address', async () => {
    const guarded = createGuardedLookup({ resolveHost: async () => ['104.18.1.1', '10.0.0.5'] })

    const error = await new Promise<Error | null>((resolve) => {
      guarded('storage.example', {}, (err) => resolve(err))
    })

    expect(error).toBeInstanceOf(ImageSourceError)
    expect(error?.message).toContain('disallowed network address')
  })

  it('returns only validated addresses to the socket', async () => {
    const guarded = createGuardedLookup({ resolveHost: async () => ['104.18.1.1', '2606:4700::1'] })

    const result = await new Promise<unknown>((resolve, reject) => {
      guarded('storage.example', { all: true }, (err, addresses) => (err ? reject(err) : resolve(addresses)))
    })

    expect(result).toEqual([
      { address: '104.18.1.1', family: 4 },
      { address: '2606:4700::1', family: 6 },
    ])
  })
})

describe('fetchImageWithLimits pinned transport', () => {
  let server: Server
  let port: number
  let hits: number

  beforeEach(async () => {
    hits = 0
    server = createServer((req, res) => {
      hits += 1
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(Buffer.from([1, 2, 3]))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', STORAGE_URL)
    vi.stubEnv('NODE_ENV', 'production')
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    lookupMock.mockReset()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it('blocks DNS rebinding between validation and download', async () => {
    lookupMock
      .mockResolvedValueOnce([{ address: '104.18.1.1', family: 4 }])
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])

    await expect(assertApprovedImageUrl(OBJECT_URL)).resolves.toBeInstanceOf(URL)
    await expect(fetchImageWithLimits(OBJECT_URL)).rejects.toThrow('disallowed network address')
    expect(lookupMock).toHaveBeenCalledTimes(2)
  })

  it('never connects to a host that resolves to loopback', async () => {
    lookupMock.mockResolvedValue([{ address: '127.0.0.1', family: 4 }])

    await expect(fetchImageWithLimits(`http://images.attacker.test:${port}/a.png`)).rejects.toBeInstanceOf(ImageSourceError)
    expect(hits).toBe(0)
  })

  it('never connects to private IP literals', async () => {
    await expect(fetchImageWithLimits(`http://127.0.0.1:${port}/a.png`)).rejects.toThrow('disallowed network address')
    expect(hits).toBe(0)
  })

  it('downloads from a local Supabase instance outside production', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', `http://127.0.0.1:${port}`)
    vi.stubEnv('NODE_ENV', 'development')

    const result = await fetchImageWithLimits(`http://127.0.0.1:${port}/storage/v1/object/public/images/a.png`)

    expect(result.mimeType).toBe('image/png')
    expect(result.buffer).toEqual(Buffer.from([1, 2, 3]))
  })

  it('does not follow redirects', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', `http://127.0.0.1:${port}`)
    vi.stubEnv('NODE_ENV', 'development')

    await expect(fetchImageWithLimits(`http://127.0.0.1:${port}/redirect`)).rejects.toThrow('302')
    expect(hits).toBe(1)
  })
})
