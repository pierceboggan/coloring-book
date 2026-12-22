import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'

const MAX_UPLOAD_SIZE = 10 * 1024 * 1024

const IMAGE_TYPES = {
  'image/jpeg': {
    extension: '.jpg',
    matches: (buffer: Buffer) =>
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
  },
  'image/png': {
    extension: '.png',
    matches: (buffer: Buffer) =>
      buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  },
  'image/webp': {
    extension: '.webp',
    matches: (buffer: Buffer) =>
      buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
  }
} as const

function extractBearerToken(request: NextRequest): string | null {
  const authHeader = request.headers.get('authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    return null
  }

  const token = authHeader.slice('Bearer '.length).trim()
  return token || null
}

export async function POST(request: NextRequest) {
  try {
    const accessToken = extractBearerToken(request)
    if (!accessToken) {
      return NextResponse.json(
        { error: 'Missing or invalid authorization header' },
        { status: 401 }
      )
    }

    const {
      data: { user },
      error: userError
    } = await supabaseAdmin.auth.getUser(accessToken)

    if (userError || !user) {
      logger.error('Failed to verify mobile upload session', { error: userError })
      return NextResponse.json(
        { error: 'Unable to verify user session' },
        { status: 401 }
      )
    }

    if (!/^multipart\/form-data(?:;|$)/i.test(request.headers.get('content-type') ?? '')) {
      return NextResponse.json(
        { error: 'Request must be multipart form data' },
        { status: 400 }
      )
    }

    const contentLength = Number(request.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_SIZE + 64 * 1024) {
      return NextResponse.json(
        { error: 'File exceeds the 10 MB limit' },
        { status: 413 }
      )
    }

    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return NextResponse.json(
        { error: 'Request must contain valid multipart form data' },
        { status: 400 }
      )
    }

    if (formData.has('userId')) {
      return NextResponse.json(
        { error: 'User ID must be derived from the authenticated session' },
        { status: 400 }
      )
    }

    const file = formData.get('file')

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: 'File is required' },
        { status: 400 }
      )
    }

    if (file.size === 0) {
      return NextResponse.json(
        { error: 'File must not be empty' },
        { status: 400 }
      )
    }

    if (file.size > MAX_UPLOAD_SIZE) {
      return NextResponse.json(
        { error: 'File exceeds the 10 MB limit' },
        { status: 413 }
      )
    }

    const contentType = file.type.toLowerCase() as keyof typeof IMAGE_TYPES
    const imageType = IMAGE_TYPES[contentType]
    if (!imageType) {
      return NextResponse.json(
        { error: 'Only JPEG, PNG, and WebP images are supported' },
        { status: 400 }
      )
    }

    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)
    if (!imageType.matches(buffer)) {
      return NextResponse.json(
        { error: 'File contents do not match the declared image type' },
        { status: 400 }
      )
    }

    const fileExtension = imageType.extension
    const storagePath = `uploads/${Date.now()}-${randomUUID()}${fileExtension}`

    const { error: storageError } = await supabaseAdmin.storage
      .from('images')
      .upload(storagePath, buffer, {
        contentType,
        upsert: false
      })

    if (storageError) {
      throw storageError
    }

    const {
      data: { publicUrl }
    } = supabaseAdmin.storage
      .from('images')
      .getPublicUrl(storagePath)

    const { data: insertedImage, error: insertError } = await supabaseAdmin
      .from('images')
      .insert({
        name: file.name || 'Uploaded Photo',
        original_url: publicUrl,
        user_id: user.id,
        status: 'processing'
      })
      .select()
      .single()

    if (insertError) {
      throw insertError
    }

    return NextResponse.json({ data: insertedImage })
  } catch (error) {
    logger.error('Mobile upload failed', error)
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : 'Unable to upload image from mobile client'
      },
      { status: 500 }
    )
  }
}
