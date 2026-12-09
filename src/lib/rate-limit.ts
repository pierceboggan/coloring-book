import { NextResponse } from 'next/server'

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
}

export interface RateLimiter {
  check(key: string, now?: number): RateLimitResult
  reset(): void
}

/**
 * Sliding-window, in-memory rate limiter. State is per server instance, so it is a
 * burst guard rather than a global quota; pair it with durable limits for spend caps.
 */
export function createRateLimiter({ limit, windowMs }: { limit: number; windowMs: number }): RateLimiter {
  const hits = new Map<string, number[]>()

  return {
    check(key, now = Date.now()) {
      const windowStart = now - windowMs
      const recent = (hits.get(key) ?? []).filter(timestamp => timestamp > windowStart)

      if (hits.size > 10_000) {
        for (const [existingKey, timestamps] of hits) {
          if (!timestamps.some(timestamp => timestamp > windowStart)) {
            hits.delete(existingKey)
          }
        }
      }

      if (recent.length >= limit) {
        hits.set(key, recent)
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)),
        }
      }

      recent.push(now)
      hits.set(key, recent)
      return { allowed: true, remaining: limit - recent.length, retryAfterSeconds: 0 }
    },
    reset() {
      hits.clear()
    },
  }
}

export function rateLimitExceededResponse(retryAfterSeconds: number, message = 'Too many requests. Please try again later.') {
  return NextResponse.json(
    { success: false, error: message },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
  )
}
