import { NextRequest, NextResponse } from 'next/server'
import { isIP } from 'node:net'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024
const STORAGE_OBJECT_PATH = '/storage/v1/object/public/images/'

function getTrustedStorageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null

  try {
    const configuredUrl = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!)
    const imageUrl = new URL(value)
    const hostname = configuredUrl.hostname.toLowerCase().replace(/\.$/, '')
    const unbracketedHostname = hostname.replace(/^\[|\]$/g, '')
    const storagePrefix = `${configuredUrl.pathname.replace(/\/+$/, '')}${STORAGE_OBJECT_PATH}`

    if (
      configuredUrl.protocol !== 'https:' ||
      configuredUrl.username ||
      configuredUrl.password ||
      imageUrl.protocol !== 'https:' ||
      imageUrl.origin !== configuredUrl.origin ||
      imageUrl.username ||
      imageUrl.password ||
      imageUrl.search ||
      imageUrl.hash ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.lan') ||
      hostname.endsWith('.home') ||
      hostname.endsWith('.home.arpa') ||
      hostname.endsWith('.corp') ||
      hostname.endsWith('.intranet') ||
      hostname.endsWith('.test') ||
      hostname.endsWith('.invalid') ||
      isIP(unbracketedHostname) !== 0 ||
      imageUrl.pathname.includes('\\') ||
      !imageUrl.pathname.startsWith(storagePrefix)
    ) {
      return null
    }

    const encodedObjectPath = imageUrl.pathname.slice(storagePrefix.length)
    const objectPath = decodeURIComponent(encodedObjectPath)
    const segments = objectPath.split('/')

    if (
      segments.length === 0 ||
      segments.some((segment) =>
        segment.length === 0 ||
        segment === '.' ||
        segment === '..' ||
        /[\u0000-\u001f\u007f\\]/.test(segment)
      )
    ) {
      return null
    }

    const encodedPath = segments.map((segment) => encodeURIComponent(segment)).join('/')
    return new URL(`${storagePrefix}${encodedPath}`, configuredUrl.origin).toString()
  } catch {
    return null
  }
}

async function readLimitedBody(response: Response): Promise<ArrayBuffer> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Image response has no body')

  const chunks: Uint8Array[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      totalBytes += value.byteLength
      if (totalBytes > MAX_IMAGE_SIZE_BYTES) {
        await reader.cancel()
        throw new Error('Image exceeds the maximum download size')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body.buffer
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: imageId } = await params

    if (!imageId) {
      return NextResponse.json(
        { error: 'Image ID is required' },
        { status: 400 }
      )
    }

    const { data: image, error: fetchError } = await supabaseAdmin
      .from('images')
      .select('*')
      .eq('id', imageId)
      .single()

    if (fetchError || !image) {
      logger.error('Image not found', fetchError)
      return NextResponse.json(
        { error: 'Image not found' },
        { status: 404 }
      )
    }

    if (!image.coloring_page_url) {
      return NextResponse.json(
        { error: 'Coloring page not ready yet' },
        { status: 404 }
      )
    }

    const trustedStorageUrl = getTrustedStorageUrl(image.coloring_page_url)
    if (!trustedStorageUrl) {
      return NextResponse.json(
        { error: 'Invalid coloring page storage URL' },
        { status: 400 }
      )
    }

    const response = await fetch(trustedStorageUrl, {
      redirect: 'error',
    })

    if (!response.ok) {
      throw new Error('Storage returned an unsuccessful response')
    }

    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (contentType !== 'image/png') {
      throw new Error('Storage returned an unsupported image type')
    }

    const contentLength = response.headers.get('content-length')
    if (contentLength !== null) {
      if (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_IMAGE_SIZE_BYTES) {
        throw new Error('Image exceeds the maximum download size')
      }
    }

    const imageBuffer = await readLimitedBody(response)
    const safeName = (typeof image.name === 'string' ? image.name : 'coloring-page')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 80) || 'coloring-page'

    return new NextResponse(imageBuffer, {
      headers: {
        'Content-Type': 'image/png',
        'Content-Disposition': `attachment; filename="coloring-page-${safeName}.png"`,
        'Content-Length': imageBuffer.byteLength.toString(),
      },
    })
  } catch (error) {
    logger.error('Download API Error', error)
    return NextResponse.json(
      { error: 'Failed to download image', success: false },
      { status: 502 }
    )
  }
}
