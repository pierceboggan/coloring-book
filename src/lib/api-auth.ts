import type { NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import type { User } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { logger } from '@/lib/logger'

function extractBearerToken(request: NextRequest): string | null {
  const header = request.headers.get('authorization')
  if (!header?.startsWith('Bearer ')) {
    return null
  }
  const token = header.slice('Bearer '.length).trim()
  return token || null
}

/**
 * Resolves the Supabase user for an API request from a Bearer token or, failing
 * that, the Supabase session cookies set by the browser client.
 */
export async function getAuthenticatedUser(request: NextRequest): Promise<User | null> {
  const token = extractBearerToken(request)

  if (token) {
    const { data, error } = await supabaseAdmin.auth.getUser(token)
    if (error) {
      logger.warn('Failed to verify bearer token', { error })
      return null
    }
    return data.user ?? null
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll().map(({ name, value }) => ({ name, value }))
        },
      },
    },
  )

  const { data, error } = await supabase.auth.getUser()
  if (error) {
    logger.warn('Failed to verify Supabase session', { error })
    return null
  }
  return data.user ?? null
}

function parseList(value: string | undefined, normalize: (entry: string) => string = entry => entry) {
  return (value ?? '')
    .split(',')
    .map(entry => normalize(entry.trim()))
    .filter(Boolean)
}

/** Admins are configured with ADMIN_USER_IDS and/or ADMIN_EMAILS (comma-separated). */
export function isAdminUser(user: Pick<User, 'id' | 'email'>): boolean {
  const adminIds = parseList(process.env.ADMIN_USER_IDS)
  const adminEmails = parseList(process.env.ADMIN_EMAILS, entry => entry.toLowerCase())

  return adminIds.includes(user.id) || (Boolean(user.email) && adminEmails.includes(user.email!.toLowerCase()))
}
