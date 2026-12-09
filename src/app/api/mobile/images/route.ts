import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getAuthenticatedUserId } from '@/lib/server-auth'
import { logger } from '@/lib/logger'

export async function GET(request: NextRequest) {
  try {
    const userId = await getAuthenticatedUserId(request)

    if (!userId) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    const requestedUserId = request.nextUrl.searchParams.get('userId')
    if (requestedUserId && requestedUserId !== userId) {
      return NextResponse.json(
        { error: 'You do not have permission to access these images' },
        { status: 403 }
      )
    }

    const { data, error } = await supabaseAdmin
      .from('images')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })

    if (error) {
      throw error
    }

    return NextResponse.json({ data })
  } catch (error) {
    logger.error('Mobile images fetch failed', error)
    return NextResponse.json(
      { error: 'Unable to fetch images for mobile client' },
      { status: 500 }
    )
  }
}