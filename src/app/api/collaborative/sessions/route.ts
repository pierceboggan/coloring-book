import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import type { Database } from '@/lib/supabase'
import { 
  generateShareCode, 
  generateUserColor,
  COLLABORATIVE_SESSIONS_TABLE,
  COLLABORATIVE_PARTICIPANTS_TABLE 
} from '@/lib/collaborative'
import { logger } from '@/lib/logger'
import { supabaseAdmin } from '@/lib/supabase-admin'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

type CreateSessionBody = {
  name: string
  imageId: string
  userId: string
  userName: string
}

function isCreateSessionBody(value: unknown): value is CreateSessionBody {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const body = value as Record<string, unknown>
  return typeof body.name === 'string' && body.name.trim() !== ''
    && typeof body.imageId === 'string' && body.imageId.trim() !== ''
    && typeof body.userId === 'string' && body.userId.trim() !== ''
    && typeof body.userName === 'string' && body.userName.trim() !== ''
}

async function getVerifiedUserId(request: NextRequest) {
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
    logger.error('Failed to verify Supabase session', error)
    return null
  }

  return user?.id ?? null
}

export async function POST(request: NextRequest) {
  try {
    let body: CreateSessionBody

    try {
      const parsedBody: unknown = await request.json()
      if (!isCreateSessionBody(parsedBody)) {
        return NextResponse.json(
          { error: 'Valid name, imageId, userId, and userName are required' },
          { status: 400 }
        )
      }
      body = parsedBody
    } catch (error) {
      logger.warn('Failed to parse collaborative session request body', { error })
      return NextResponse.json(
        { error: 'Request body must be valid JSON' },
        { status: 400 }
      )
    }

    const { name, imageId, userId: requestedUserId, userName } = body

    const userId = await getVerifiedUserId(request)
    if (!userId) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      )
    }

    if (requestedUserId !== userId) {
      logger.warn('User supplied a mismatched collaborative session userId', {
        authenticatedUserId: userId,
        requestedUserId,
      })
      return NextResponse.json(
        { error: 'userId must match the authenticated user' },
        { status: 403 }
      )
    }

    const { data: image, error: imageError } = await supabaseAdmin
      .from('images')
      .select('id, user_id')
      .eq('id', imageId)
      .single()

    if (imageError) {
      if (imageError.code === 'PGRST116') {
        return NextResponse.json(
          { error: 'Image not found' },
          { status: 404 }
        )
      }

      logger.error('Error verifying collaborative session image ownership', imageError)
      return NextResponse.json(
        { error: 'Failed to verify image ownership' },
        { status: 500 }
      )
    }

    if (!image || image.user_id !== userId) {
      logger.warn('User attempted to create a collaborative session for an image they do not own', {
        imageId,
        ownerId: image?.user_id,
        requesterId: userId,
      })
      return NextResponse.json(
        { error: 'You do not have permission to share this image' },
        { status: 403 }
      )
    }

    // Generate unique share code
    let shareCode = generateShareCode()
    let attempts = 0
    const maxAttempts = 10

    // Ensure share code is unique
    while (attempts < maxAttempts) {
      const { data: existing } = await supabaseAdmin
        .from(COLLABORATIVE_SESSIONS_TABLE)
        .select('id')
        .eq('share_code', shareCode)
        .single()

      if (!existing) break
      shareCode = generateShareCode()
      attempts++
    }

    if (attempts >= maxAttempts) {
      return NextResponse.json(
        { error: 'Unable to generate unique share code' },
        { status: 500 }
      )
    }

    // Create collaborative session
    const { data: session, error: sessionError } = await supabaseAdmin
      .from(COLLABORATIVE_SESSIONS_TABLE)
      .insert({
        name,
        image_id: imageId,
        created_by: userId,
        share_code: shareCode,
        is_active: true
      })
      .select()
      .single()

    if (sessionError) {
      logger.error('Error creating session', sessionError)
      return NextResponse.json(
        { error: 'Failed to create session' },
        { status: 500 }
      )
    }

    // Add creator as first participant
    const userColor = generateUserColor()
    const { error: participantError } = await supabaseAdmin
      .from(COLLABORATIVE_PARTICIPANTS_TABLE)
      .insert({
        session_id: session.id,
        user_id: userId,
        user_name: userName,
        user_color: userColor,
        is_online: true,
        last_seen: new Date().toISOString()
      })

    if (participantError) {
      logger.error('Error adding participant', participantError)
      // Rollback session creation
      await supabaseAdmin
        .from(COLLABORATIVE_SESSIONS_TABLE)
        .delete()
        .eq('id', session.id)
      
      return NextResponse.json(
        { error: 'Failed to add participant' },
        { status: 500 }
      )
    }

    // Get the complete session with participants
    const { data: fullSession, error: fetchError } = await supabaseAdmin
      .from(COLLABORATIVE_SESSIONS_TABLE)
      .select(`
        *,
        participants:collaborative_participants(
          id,
          user_id,
          user_name,
          user_color,
          is_online,
          last_seen,
          joined_at
        )
      `)
      .eq('id', session.id)
      .single()

    if (fetchError) {
      logger.error('Error fetching full session', fetchError)
    }

    logger.info('Created collaborative session', { sessionId: session.id, shareCode })
    
    return NextResponse.json({
      session: fullSession || session,
      shareCode,
      joinUrl: `${process.env.NEXT_PUBLIC_APP_URL}/collaborative/${shareCode}`
    })

  } catch (error) {
    logger.error('Error in POST /api/collaborative/sessions', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const userId = searchParams.get('userId')
    const shareCode = searchParams.get('shareCode')

    if (shareCode) {
      // Get session by share code
      const { data: session, error } = await supabaseAdmin
        .from(COLLABORATIVE_SESSIONS_TABLE)
        .select(`
          *,
          participants:collaborative_participants(
            id,
            user_id,
            user_name,
            user_color,
            is_online,
            last_seen,
            joined_at
          )
        `)
        .eq('share_code', shareCode)
        .eq('is_active', true)
        .single()

      if (error) {
        if (error.code === 'PGRST116') {
          return NextResponse.json(
            { error: 'Session not found' },
            { status: 404 }
          )
        }
        logger.error('Error fetching session by share code', error)
        return NextResponse.json(
          { error: 'Failed to fetch session' },
          { status: 500 }
        )
      }

      return NextResponse.json({ session })
    }

    if (!userId) {
      return NextResponse.json(
        { error: 'Missing userId or shareCode parameter' },
        { status: 400 }
      )
    }

    // Get user's sessions (created or participated)
    const { data: sessions, error } = await supabaseAdmin
      .from(COLLABORATIVE_SESSIONS_TABLE)
      .select(`
        *,
        participants:collaborative_participants(
          id,
          user_id,
          user_name,
          user_color,
          is_online,
          last_seen,
          joined_at
        )
      `)
      .or(`created_by.eq.${userId},participants.user_id.eq.${userId}`)
      .eq('is_active', true)
      .order('updated_at', { ascending: false })

    if (error) {
      logger.error('Error fetching user sessions', error)
      return NextResponse.json(
        { error: 'Failed to fetch sessions' },
        { status: 500 }
      )
    }

    return NextResponse.json({ sessions })

  } catch (error) {
    logger.error('Error in GET /api/collaborative/sessions', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
