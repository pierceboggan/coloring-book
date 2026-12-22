import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { 
  generateUserColor,
  COLLABORATIVE_SESSIONS_TABLE,
  COLLABORATIVE_PARTICIPANTS_TABLE 
} from '@/lib/collaborative'
import { logger } from '@/lib/logger'
import { supabaseAdmin } from '@/lib/supabase-admin'
import type { Database } from '@/lib/supabase'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

async function getAuthenticatedUserId(request: NextRequest) {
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

async function getRequestBody(request: NextRequest) {
  try {
    const body: unknown = await request.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return null
    }

    return body as Record<string, unknown>
  } catch {
    return null
  }
}

// POST /api/collaborative/sessions/[sessionId]/join - Join a collaborative session
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    const { sessionId } = await params
    const userId = await getAuthenticatedUserId(request)
    if (!userId) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      )
    }

    const body = await getRequestBody(request)
    if (!body) {
      return NextResponse.json(
        { error: 'Invalid request body' },
        { status: 400 }
      )
    }

    if (body.userId !== undefined && typeof body.userId !== 'string') {
      return NextResponse.json(
        { error: 'Invalid userId' },
        { status: 400 }
      )
    }

    if (body.userId !== undefined && body.userId !== userId) {
      return NextResponse.json(
        { error: 'User ID does not match authenticated user' },
        { status: 403 }
      )
    }

    if (typeof body.userName !== 'string' || !body.userName.trim()) {
      return NextResponse.json(
        { error: 'Missing required field: userName' },
        { status: 400 }
      )
    }

    const userName = body.userName.trim()

    // Check if session exists and is active
    const { data: session, error: sessionError } = await supabaseAdmin
      .from(COLLABORATIVE_SESSIONS_TABLE)
      .select('id, name, is_active')
      .eq('id', sessionId)
      .eq('is_active', true)
      .single()

    if (sessionError || !session) {
      return NextResponse.json(
        { error: 'Session not found or inactive' },
        { status: 404 }
      )
    }

    // Check if user is already a participant
    const { data: existingParticipant } = await supabaseAdmin
      .from(COLLABORATIVE_PARTICIPANTS_TABLE)
      .select('*')
      .eq('session_id', sessionId)
      .eq('user_id', userId)
      .single()

    let participant

    if (existingParticipant) {
      // Update existing participant status
      const { data: updatedParticipant, error: updateError } = await supabaseAdmin
        .from(COLLABORATIVE_PARTICIPANTS_TABLE)
        .update({
          is_online: true,
          last_seen: new Date().toISOString(),
          user_name: userName
        })
        .eq('id', existingParticipant.id)
        .select()
        .single()

      if (updateError) {
        logger.error('Error updating participant', updateError)
        return NextResponse.json(
          { error: 'Failed to update participant status' },
          { status: 500 }
        )
      }

      participant = updatedParticipant
    } else {
      // Add new participant
      const userColor = generateUserColor()
      const { data: newParticipant, error: insertError } = await supabaseAdmin
        .from(COLLABORATIVE_PARTICIPANTS_TABLE)
        .insert({
          session_id: sessionId,
          user_id: userId,
          user_name: userName,
          user_color: userColor,
          is_online: true,
          last_seen: new Date().toISOString()
        })
        .select()
        .single()

      if (insertError) {
        logger.error('Error adding participant', insertError)
        return NextResponse.json(
          { error: 'Failed to join session' },
          { status: 500 }
        )
      }

      participant = newParticipant
    }

    // Get all current participants
    const { data: allParticipants, error: participantsError } = await supabaseAdmin
      .from(COLLABORATIVE_PARTICIPANTS_TABLE)
      .select('*')
      .eq('session_id', sessionId)
      .eq('is_online', true)

    if (participantsError) {
      logger.error('Error fetching participants', participantsError)
    }

    logger.info('User joined session', { sessionId, userId, userName })

    return NextResponse.json({
      session,
      participant,
      participants: allParticipants || [],
      isRejoining: !!existingParticipant
    })

  } catch (error) {
    logger.error('Error in POST /api/collaborative/sessions/[sessionId]/join', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// DELETE /api/collaborative/sessions/[sessionId]/join - Leave a collaborative session
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    const { sessionId } = await params
    const userId = await getAuthenticatedUserId(request)
    if (!userId) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      )
    }

    const body = await getRequestBody(request)
    if (!body) {
      return NextResponse.json(
        { error: 'Invalid request body' },
        { status: 400 }
      )
    }

    if (body.userId !== undefined && typeof body.userId !== 'string') {
      return NextResponse.json(
        { error: 'Invalid userId' },
        { status: 400 }
      )
    }

    if (body.userId !== undefined && body.userId !== userId) {
      return NextResponse.json(
        { error: 'User ID does not match authenticated user' },
        { status: 403 }
      )
    }

    // Update participant status to offline
    const { error: updateError } = await supabaseAdmin
      .from(COLLABORATIVE_PARTICIPANTS_TABLE)
      .update({
        is_online: false,
        last_seen: new Date().toISOString()
      })
      .eq('session_id', sessionId)
      .eq('user_id', userId)

    if (updateError) {
      logger.error('Error updating participant status', updateError)
      return NextResponse.json(
        { error: 'Failed to leave session' },
        { status: 500 }
      )
    }

    logger.info('User left session', { sessionId, userId })

    return NextResponse.json({ success: true })

  } catch (error) {
    logger.error('Error in DELETE /api/collaborative/sessions/[sessionId]/join', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
