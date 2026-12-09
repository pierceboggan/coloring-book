import type { NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'
import { logger } from '@/lib/logger'

export function extractBearerToken(request: NextRequest): string | null {
  const authHeader = request.headers.get('authorization')

  if (!authHeader?.startsWith('Bearer ')) {
    return null
  }

  const token = authHeader.slice('Bearer '.length).trim()
  return token || null
}

/**
 * Resolves the verified Supabase user ID for a request.
 * Mobile clients send a `Authorization: Bearer <access token>` header; web
 * clients rely on the Supabase session cookies set by the browser client.
 * Never trust caller-supplied user IDs in request bodies or query strings.
 */
export async function getAuthenticatedUserId(request: NextRequest): Promise<string | null> {
  const accessToken = extractBearerToken(request)

  if (accessToken) {
    const {
      data: { user },
      error,
    } = await supabaseAdmin.auth.getUser(accessToken)

    if (error) {
      logger.warn('Failed to verify Supabase bearer token', { error })
      return null
    }

    return user?.id ?? null
  }

  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll().map(({ name, value }) => ({ name, value }))
        },
      },
    }
  )

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  if (error) {
    logger.warn('Failed to verify Supabase session', { error })
    return null
  }

  return user?.id ?? null
}
