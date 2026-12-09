import { describe, expect, it } from 'vitest'
import { createRateLimiter } from '@/lib/rate-limit'

describe('createRateLimiter', () => {
  it('blocks requests over the limit within the window and recovers afterwards', () => {
    const limiter = createRateLimiter({ limit: 2, windowMs: 1000 })

    expect(limiter.check('user-1', 0).allowed).toBe(true)
    expect(limiter.check('user-1', 100).allowed).toBe(true)

    const blocked = limiter.check('user-1', 200)
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBe(1)

    expect(limiter.check('user-2', 200).allowed).toBe(true)
    expect(limiter.check('user-1', 1001).allowed).toBe(true)
  })
})
