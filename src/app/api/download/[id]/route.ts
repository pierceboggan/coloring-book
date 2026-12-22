import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import { logger } from '@/lib/logger'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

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

    const sessionClient = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll().map(({ name, value }) => ({ name, value }))
        },
      },
    })
    const { data: { user }, error: authError } = await sessionClient.auth.getUser()
    if (authError || !user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    // Get the image record to find the coloring page URL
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

    if (image.user_id !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (!image.coloring_page_url) {
      return NextResponse.json(
        { error: 'Coloring page not ready yet' },
        { status: 404 }
      )
    }

    // Fetch the image from Supabase storage
    let imageUrl = image.coloring_page_url
    if (imageUrl.startsWith('coloring-pages/')) {
      const { data, error: signedUrlError } = await supabaseAdmin.storage
        .from('coloring-pages')
        .createSignedUrl(imageUrl, 60 * 60)

      if (signedUrlError || !data?.signedUrl) {
        logger.error('Failed to sign coloring page for download', { error: signedUrlError, imageId })
        throw new Error('Failed to access coloring page')
      }
      imageUrl = data.signedUrl
    }

    const response = await fetch(imageUrl)
    
    if (!response.ok) {
      throw new Error('Failed to fetch image from storage')
    }

    const imageBuffer = await response.arrayBuffer()
    const fileName = `coloring-page-${image.name.replace(/\.[^/.]+$/, '')}.png`

    // Return the image with proper download headers
    return new NextResponse(imageBuffer, {
      headers: {
        'Content-Type': 'image/png',
        'Content-Disposition': `attachment; filename="${fileName}"`,
        'Content-Length': imageBuffer.byteLength.toString(),
      },
    })

  } catch (error) {
    logger.error('Download API Error', error)
    return NextResponse.json(
      { 
        error: error instanceof Error ? error.message : 'Failed to download image',
        success: false 
      },
      { status: 500 }
    )
  }
}