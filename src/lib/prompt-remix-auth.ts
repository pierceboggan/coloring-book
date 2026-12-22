import { createServerClient } from '@supabase/ssr'
import type { NextRequest } from 'next/server'

import { logger } from '@/lib/logger'
import type { Database } from '@/lib/supabase'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

export async function getPromptRemixUserId(request: NextRequest): Promise<string | null> {
  const supabase = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll().map(({ name, value }) => ({ name, value }))
      },
    },
  })

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()

  if (error) {
    logger.error('Failed to verify Supabase session for prompt remix', { error })
    return null
  }

  return user?.id ?? null
}
