import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { Readable } from 'node:stream'

export const DEFAULT_IMAGE_FETCH_TIMEOUT_MS = 15_000
export const DEFAULT_IMAGE_MAX_BYTES = 20 * 1024 * 1024

const APPROVED_STORAGE_PATH_PREFIXES = [
  '/storage/v1/object/public/',
  '/storage/v1/object/sign/',
  '/storage/v1/render/image/public/',
  '/storage/v1/render/image/sign/',
]

export class ImageSourceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageSourceError'
  }
}

type HostResolver = (hostname: string) => Promise<string[]>

const defaultResolver: HostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true })
  return records.map(record => record.address)
}

function parseIPv4(address: string): number[] | null {
  const parts = address.split('.')
  if (parts.length !== 4) {
    return null
  }
  const octets = parts.map(Number)
  return octets.every(octet => Number.isInteger(octet) && octet >= 0 && octet <= 255) ? octets : null
}

function isPrivateIPv4([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  )
}

/**
 * Returns true for loopback, link-local, private, carrier-grade NAT, multicast,
 * and other reserved addresses that a server-side fetch must never reach.
 */
export function isPrivateOrReservedAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const version = isIP(normalized)

  if (version === 4) {
    const octets = parseIPv4(normalized)
    return octets ? isPrivateIPv4(octets) : true
  }

  if (version === 6) {
    if (normalized === '::' || normalized === '::1') {
      return true
    }

    const mappedV4 = normalized.match(/^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mappedV4) {
      return isPrivateOrReservedAddress(mappedV4[1])
    }

    const mappedHex = normalized.match(/^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (mappedHex) {
      const high = parseInt(mappedHex[1], 16)
      const low = parseInt(mappedHex[2], 16)
      return isPrivateIPv4([high >> 8, high & 0xff, low >> 8, low & 0xff])
    }

    const firstHextet = parseInt(normalized.split(':')[0] || '0', 16)
    return (
      (firstHextet & 0xfe00) === 0xfc00 || // fc00::/7 unique local
      (firstHextet & 0xffc0) === 0xfe80 || // fe80::/10 link-local
      (firstHextet & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
      (firstHextet & 0xff00) === 0xff00 // ff00::/8 multicast
    )
  }

  return true
}

function getConfiguredStorageOrigin(): URL {
  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!configured) {
    throw new ImageSourceError('Image storage is not configured.')
  }
  try {
    return new URL(configured)
  } catch {
    throw new ImageSourceError('Image storage is not configured.')
  }
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized.endsWith('.localhost') || (isIP(normalized) !== 0 && isPrivateOrReservedAddress(normalized))
}

/**
 * Validates that an image URL points at the configured Supabase Storage origin and
 * does not resolve to a private network address. Local Supabase instances are only
 * allowed outside production when NEXT_PUBLIC_SUPABASE_URL itself is local.
 */
export async function assertApprovedImageUrl(
  rawUrl: string,
  { resolveHost = defaultResolver }: { resolveHost?: HostResolver } = {},
): Promise<URL> {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new ImageSourceError('Image URL is required.')
  }

  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    throw new ImageSourceError('Image URL is invalid.')
  }

  const storageOrigin = getConfiguredStorageOrigin()
  const allowLocalStorage = process.env.NODE_ENV !== 'production' && isLocalHostname(storageOrigin.hostname)

  if (url.protocol !== 'https:' && !(allowLocalStorage && url.protocol === 'http:')) {
    throw new ImageSourceError('Image URL must use HTTPS.')
  }

  if (url.username || url.password) {
    throw new ImageSourceError('Image URL must not include credentials.')
  }

  if (url.origin !== storageOrigin.origin) {
    throw new ImageSourceError('Image URL must point to approved image storage.')
  }

  if (!APPROVED_STORAGE_PATH_PREFIXES.some(prefix => url.pathname.startsWith(prefix))) {
    throw new ImageSourceError('Image URL must point to approved image storage.')
  }

  if (!allowLocalStorage) {
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    let addresses: string[]
    try {
      addresses = isIP(hostname) ? [hostname] : await resolveHost(hostname)
    } catch {
      throw new ImageSourceError('Image host could not be resolved.')
    }

    if (addresses.length === 0 || addresses.some(isPrivateOrReservedAddress)) {
      throw new ImageSourceError('Image URL resolves to a disallowed network address.')
    }
  }

  return url
}

/**
 * Builds a socket `lookup` that resolves the host and rejects private or reserved
 * addresses before the connection is opened. Because the socket connects to exactly
 * the address this lookup returns, a DNS change after an earlier validation step
 * (DNS rebinding) cannot steer the download to an internal address.
 */
export function createGuardedLookup(
  { allowPrivate = false, resolveHost = defaultResolver }: { allowPrivate?: boolean; resolveHost?: HostResolver } = {},
): LookupFunction {
  return (hostname, options, callback) => {
    resolveHost(hostname)
      .then((addresses) => {
        if (addresses.length === 0) {
          throw new ImageSourceError('Image host could not be resolved.')
        }
        if (!allowPrivate && addresses.some(isPrivateOrReservedAddress)) {
          throw new ImageSourceError('Image URL resolves to a disallowed network address.')
        }

        const rawFamily: unknown = options.family
        const requestedFamily = rawFamily === 'IPv4' ? 4 : rawFamily === 'IPv6' ? 6 : typeof rawFamily === 'number' ? rawFamily : 0
        const entries = addresses
          .map(address => ({ address, family: isIP(address) }))
          .filter(entry => !requestedFamily || entry.family === requestedFamily)

        if (entries.length === 0) {
          throw new ImageSourceError('Image host could not be resolved.')
        }

        if (options.all) {
          callback(null, entries)
        } else {
          callback(null, entries[0].address, entries[0].family)
        }
      })
      .catch((error: unknown) => {
        const failure = error instanceof ImageSourceError
          ? error
          : new ImageSourceError('Image host could not be resolved.')
        callback(failure as NodeJS.ErrnoException, '', 0)
      })
  }
}

function allowsPrivateAddressFor(url: URL): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false
  }
  const configured = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!configured) {
    return false
  }
  try {
    const storageOrigin = new URL(configured)
    return isLocalHostname(storageOrigin.hostname) && url.host === storageOrigin.host
  } catch {
    return false
  }
}

/**
 * A minimal `fetch` built on node:http(s) whose sockets use the guarded lookup, so the
 * address that is validated is the address that is connected to. Redirects are never
 * followed; 3xx responses surface as non-OK responses.
 */
function createPinnedFetch(resolveHost: HostResolver): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    let url: URL
    try {
      url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    } catch {
      reject(new ImageSourceError('Image URL is invalid.'))
      return
    }

    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      reject(new ImageSourceError('Image URL must use HTTP(S).'))
      return
    }

    const allowPrivate = allowsPrivateAddressFor(url)
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    // Sockets skip `lookup` for IP literals, so check those directly.
    if (isIP(hostname) && !allowPrivate && isPrivateOrReservedAddress(hostname)) {
      reject(new ImageSourceError('Image URL resolves to a disallowed network address.'))
      return
    }

    const requestOptions: http.RequestOptions = {
      method: 'GET',
      agent: false,
      lookup: createGuardedLookup({ allowPrivate, resolveHost }),
      signal: init?.signal ?? undefined,
    }
    const onResponse = (incoming: http.IncomingMessage) => {
      const headers = new Headers()
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) {
          value.forEach(entry => headers.append(name, entry))
        } else if (value !== undefined) {
          headers.set(name, value)
        }
      }
      const status = incoming.statusCode ?? 502
      const body = status === 204 || status === 304
        ? null
        : Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>
      resolve(new Response(body, { status, statusText: incoming.statusMessage, headers }))
    }

    const request = url.protocol === 'https:'
      ? https.request(url, requestOptions, onResponse)
      : http.request(url, requestOptions, onResponse)

    request.on('error', reject)
    request.end()
  })) as typeof fetch
}

export interface FetchImageOptions {
  timeoutMs?: number
  maxBytes?: number
  /** Overrides the pinned, SSRF-guarded transport. Intended for tests only. */
  fetchImpl?: typeof fetch
  resolveHost?: HostResolver
}

/**
 * Downloads an image with a timeout, a response-size cap, and redirects disabled.
 * By default the connection is pinned to addresses checked by the guarded lookup,
 * so private, loopback, link-local, and metadata addresses are never contacted.
 */
export async function fetchImageWithLimits(
  url: string,
  {
    timeoutMs = DEFAULT_IMAGE_FETCH_TIMEOUT_MS,
    maxBytes = DEFAULT_IMAGE_MAX_BYTES,
    resolveHost = defaultResolver,
    fetchImpl = createPinnedFetch(resolveHost),
  }: FetchImageOptions = {},
): Promise<{ buffer: Buffer; mimeType: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    let response: Response
    try {
      response = await fetchImpl(url, { redirect: 'error', signal: controller.signal })
    } catch (error) {
      if (controller.signal.aborted) {
        throw new ImageSourceError(`Image download timed out after ${timeoutMs}ms.`)
      }
      throw error
    }

    if (!response.ok) {
      throw new Error(`Failed to download image: ${response.status} ${response.statusText}`)
    }

    const declaredLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      controller.abort()
      throw new ImageSourceError(`Image exceeds the maximum size of ${maxBytes} bytes.`)
    }

    const chunks: Uint8Array[] = []
    let received = 0

    if (response.body) {
      const reader = response.body.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) {
            break
          }
          received += value.byteLength
          if (received > maxBytes) {
            controller.abort()
            throw new ImageSourceError(`Image exceeds the maximum size of ${maxBytes} bytes.`)
          }
          chunks.push(value)
        }
      } catch (error) {
        if (error instanceof ImageSourceError) {
          throw error
        }
        if (controller.signal.aborted) {
          throw new ImageSourceError(`Image download timed out after ${timeoutMs}ms.`)
        }
        throw error
      }
    }

    return {
      buffer: Buffer.concat(chunks),
      mimeType: response.headers.get('content-type') ?? 'image/jpeg',
    }
  } finally {
    clearTimeout(timer)
  }
}
