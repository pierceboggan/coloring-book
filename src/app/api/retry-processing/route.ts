import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { generateColoringPage } from '@/lib/openai'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import { logger } from '@/lib/logger'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

function isRetryRequestBody(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  const userId = (value as Record<string, unknown>).userId
  return userId === undefined || typeof userId === 'string'
}

async function getAuthenticatedUserId(request: NextRequest) {
  const authClient = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll().map(({ name, value }) => ({ name, value }))
      },
    },
  })

  const {
    data: { user },
    error,
  } = await authClient.auth.getUser()

  if (error) {
    logger.error('Failed to verify Supabase session', { error })
    return null
  }

  return user?.id ?? null
}

export async function POST(request: NextRequest) {
  logger.info('API route /api/retry-processing called')

  try {
    let requestBody: unknown

    try {
      const rawBody = await request.text()
      requestBody = rawBody.trim() ? JSON.parse(rawBody) : {}
    } catch (error) {
      logger.warn('Failed to parse retry-processing request body', { error })
      return NextResponse.json(
        { error: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }

    if (!isRetryRequestBody(requestBody)) {
      return NextResponse.json(
        { error: 'Request body must be an object' },
        { status: 400 }
      )
    }

    const userId = await getAuthenticatedUserId(request)

    if (!userId) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      )
    }

    logger.info('Finding stuck processing images for authenticated user', userId)

    const { data: stuckImages, error: fetchError } = await supabaseAdmin
      .from('images')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'processing')
      .is('coloring_page_url', null)

    if (fetchError) {
      logger.error('Error fetching stuck images', fetchError)
      throw new Error(`Failed to fetch images: ${fetchError.message}`)
    }

    if (!stuckImages || stuckImages.length === 0) {
      return NextResponse.json({
        success: true,
        message: 'No stuck images found',
        processedCount: 0,
      })
    }

    logger.info(`Found ${stuckImages.length} stuck images, processing...`)

    let successCount = 0
    let errorCount = 0

    for (const image of stuckImages) {
      try {
        logger.info(`Processing image: ${image.name} (${image.id})`)

        const coloringPageUrl = await generateColoringPage(image.original_url)

        const { error: updateError } = await supabaseAdmin
          .from('images')
          .update({
            coloring_page_url: coloringPageUrl,
            status: 'completed',
            updated_at: new Date().toISOString(),
          })
          .eq('id', image.id)
          .eq('user_id', userId)

        if (updateError) {
          logger.error(`Failed to update image ${image.id}`, updateError)
          errorCount++
        } else {
          logger.info(`Successfully processed image: ${image.name}`)
          successCount++
        }
      } catch (imageError) {
        logger.error(`Error processing image ${image.id}`, imageError)
        errorCount++

        const { error: statusUpdateError } = await supabaseAdmin
          .from('images')
          .update({
            status: 'error',
            updated_at: new Date().toISOString(),
          })
          .eq('id', image.id)
          .eq('user_id', userId)

        if (statusUpdateError) {
          logger.error(`Failed to mark image ${image.id} as errored`, statusUpdateError)
        }
      }
    }

    logger.info(`Retry processing complete. Success: ${successCount}, Errors: ${errorCount}`)

    return NextResponse.json({
      success: true,
      message: `Processed ${successCount} images successfully, ${errorCount} failed`,
      processedCount: successCount,
      errorCount,
    })
  } catch (error) {
    logger.error('Error in retry processing', error)
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Failed to retry processing',
        success: false,
      },
      { status: 500 }
    )
  }
}
