import { isIP } from 'node:net'

const STORAGE_BUCKET = 'images'
const STORAGE_OBJECT_PATH_PREFIX = `/storage/v1/object/public/${STORAGE_BUCKET}/`
const IMAGE_FETCH_TIMEOUT_MS = 15000
export const MAX_PHOTOBOOK_IMAGE_SIZE_BYTES = 10 * 1024 * 1024

const ALLOWED_IMAGE_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
])

function isPrivateAddress(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')

  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return true
  }

  const ipVersion = isIP(host)
  if (ipVersion === 4) {
    const octets = host.split('.').map(Number)
    const [first, second] = octets
    return (
      first === 0 ||
      first === 10 ||
      first === 127 ||
      (first === 100 && second >= 64 && second <= 127) ||
      (first === 169 && second === 254) ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 198 && (second === 18 || second === 19)) ||
      first >= 224
    )
  }

  if (ipVersion === 6) {
    const normalized = host.toLowerCase()
    return (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      /^fe[89ab]/.test(normalized) ||
      normalized.startsWith('::ffff:')
    )
  }

  return false
}

function decodeObjectPath(path: string) {
  const segments = path.split('/')
  if (segments.length === 0) {
    throw new Error('Photobook image object path is empty')
  }

  return segments.map((segment) => {
    let decodedSegment: string
    try {
      decodedSegment = decodeURIComponent(segment)
    } catch {
      throw new Error('Photobook image object path is malformed')
    }

    if (
      !decodedSegment ||
      decodedSegment === '.' ||
      decodedSegment === '..' ||
      /[\\/\u0000-\u001f\u007f]/.test(decodedSegment)
    ) {
      throw new Error('Photobook image object path is not allowed')
    }

    return decodedSegment
  })
}

function getTrustedStorageOrigin() {
  const configuredUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!configuredUrl) {
    throw new Error('Supabase URL is not configured')
  }

  let configured: URL
  try {
    configured = new URL(configuredUrl)
  } catch {
    throw new Error('Supabase URL is invalid')
  }

  if (
    configured.protocol !== 'https:' ||
    configured.username ||
    configured.password ||
    configured.search ||
    configured.hash ||
    isPrivateAddress(configured.hostname)
  ) {
    throw new Error('Supabase URL must be a public HTTPS origin')
  }

  return configured.origin
}

export function resolvePhotobookImageUrl(value: string) {
  const trustedOrigin = getTrustedStorageOrigin()
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new Error('Photobook image location is invalid')
  }

  let objectPath: string
  if (/^https?:\/\//i.test(value)) {
    let candidate: URL
    try {
      candidate = new URL(value)
    } catch {
      throw new Error('Photobook image URL is malformed')
    }

    if (
      isPrivateAddress(candidate.hostname) ||
      candidate.origin !== trustedOrigin ||
      candidate.username ||
      candidate.password ||
      candidate.search ||
      candidate.hash ||
      !candidate.pathname.startsWith(STORAGE_OBJECT_PATH_PREFIX)
    ) {
      throw new Error('Photobook image URL is not an allowed storage location')
    }

    objectPath = candidate.pathname.slice(STORAGE_OBJECT_PATH_PREFIX.length)
  } else {
    if (
      value.startsWith('/') ||
      value.includes('://') ||
      value.includes('?') ||
      value.includes('#') ||
      value.includes('\\')
    ) {
      throw new Error('Photobook image object path is not allowed')
    }
    objectPath = value
  }

  const safePath = decodeObjectPath(objectPath)
    .map((segment) => encodeURIComponent(segment))
    .join('/')

  return `${trustedOrigin}${STORAGE_OBJECT_PATH_PREFIX}${safePath}`
}

async function readImageBody(response: Response) {
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_PHOTOBOOK_IMAGE_SIZE_BYTES) {
      throw new Error('Photobook image exceeds the allowed size')
    }
  }

  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (!contentType || !ALLOWED_IMAGE_CONTENT_TYPES.has(contentType)) {
    throw new Error('Photobook image has an unsupported content type')
  }

  if (!response.body) {
    throw new Error('Photobook image response is empty')
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }

      totalBytes += value.byteLength
      if (totalBytes > MAX_PHOTOBOOK_IMAGE_SIZE_BYTES) {
        await reader.cancel()
        throw new Error('Photobook image exceeds the allowed size')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), totalBytes)
}

export async function fetchPhotobookImageBuffer(value: string) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS)

  try {
    let url = resolvePhotobookImageUrl(value)

    for (let redirects = 0; ; redirects += 1) {
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'manual',
      })

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel()
        if (redirects >= 3) {
          throw new Error('Photobook image redirected too many times')
        }
        const location = response.headers.get('location')
        if (!location) {
          throw new Error('Photobook image redirect is missing a location')
        }
        url = resolvePhotobookImageUrl(new URL(location, url).toString())
        continue
      }

      if (!response.ok) {
        throw new Error(`Failed to fetch image: ${response.status} ${response.statusText}`)
      }

      return await readImageBody(response)
    }
  } finally {
    clearTimeout(timeout)
  }
}
