import 'server-only'
import { getEnv } from './env'
import { AppError, rateLimited } from './errors'
import { getRedis } from './redis'

/**
 * Fixed-window rate limiting.
 *
 * Backed by Redis when REDIS_URL is configured so limits hold across processes;
 * otherwise an in-process map, which is correct for a single dev server and
 * degrades to per-instance limiting rather than failing closed.
 */

export interface RateLimitRule {
  /** Window length in seconds. */
  windowSeconds: number
  /** Requests permitted per window. */
  max: number
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  limit: number
  retryAfterSeconds: number
  resetAt: Date
}

/**
 * Named rules, kept in one place so limits are auditable rather than scattered
 * as magic numbers across route handlers.
 */
export const RATE_LIMITS = {
  'auth:login': { windowSeconds: 900, max: 10 },
  'auth:signup': { windowSeconds: 3600, max: 5 },
  'auth:password-reset': { windowSeconds: 3600, max: 5 },
  'auth:verify-email': { windowSeconds: 3600, max: 10 },
  'message:send': { windowSeconds: 60, max: 30 },
  'comment:create': { windowSeconds: 60, max: 15 },
  'reaction:toggle': { windowSeconds: 60, max: 60 },
  'post:create': { windowSeconds: 3600, max: 20 },
  'follow:toggle': { windowSeconds: 60, max: 40 },
  'connection:request': { windowSeconds: 3600, max: 30 },
  'offer:create': { windowSeconds: 3600, max: 20 },
  'upload:asset': { windowSeconds: 3600, max: 60 },
  'upload:part': { windowSeconds: 3600, max: 2400 },
  'upload:status': { windowSeconds: 3600, max: 600 },
  'play:report': { windowSeconds: 60, max: 60 },
  'search:query': { windowSeconds: 60, max: 90 },
  // Tight on purpose: every one of these costs money at a provider, and an
  // endpoint that scales with traffic rather than with revenue is a bill, not a
  // feature. Twenty an hour is generous for a person working on one song and
  // useless to anyone trying to use RORO as a free API.
  'lyrics:assist': { windowSeconds: 3600, max: 20 },
  // A conversation needs more turns than a one-shot task, but each turn resends
  // the lyrics and the history, so the cost per call is higher, not lower.
  'lyrics:chat': { windowSeconds: 3600, max: 40 },
  // Called once when lyrics are read, not per keystroke.
  'lyrics:recognise': { windowSeconds: 3600, max: 30 },
  // The tightest of the three, and not because of money. A YouTube Data API
  // project gets 10,000 quota units a day and one search costs 100 — so the
  // whole deployment can run about a hundred uncached searches per day. Ten an
  // hour per user is what stops one person spending the day's quota by lunch.
  'lyrics:youtube': { windowSeconds: 3600, max: 10 },
  'report:create': { windowSeconds: 3600, max: 10 },
  'feedback:create': { windowSeconds: 3600, max: 5 },
  'checkout:create': { windowSeconds: 300, max: 10 },
  'download:grant': { windowSeconds: 300, max: 30 },
} as const satisfies Record<string, RateLimitRule>

export type RateLimitKey = keyof typeof RATE_LIMITS

// ---------------------------------------------------------------------------
// In-process fallback
// ---------------------------------------------------------------------------

interface Bucket {
  count: number
  resetAtMs: number
}

const memoryBuckets = new Map<string, Bucket>()
let lastSweepMs = 0

function sweepMemory(now: number): void {
  // Amortised cleanup: the map would otherwise grow without bound in a
  // long-running dev server.
  if (now - lastSweepMs < 60_000) return
  lastSweepMs = now
  for (const [key, bucket] of memoryBuckets) {
    if (bucket.resetAtMs <= now) memoryBuckets.delete(key)
  }
}

function consumeMemory(key: string, rule: RateLimitRule): RateLimitResult {
  const now = Date.now()
  sweepMemory(now)

  const windowMs = rule.windowSeconds * 1000
  const existing = memoryBuckets.get(key)

  if (!existing || existing.resetAtMs <= now) {
    const bucket = { count: 1, resetAtMs: now + windowMs }
    memoryBuckets.set(key, bucket)
    return {
      allowed: true,
      remaining: rule.max - 1,
      limit: rule.max,
      retryAfterSeconds: rule.windowSeconds,
      resetAt: new Date(bucket.resetAtMs),
    }
  }

  existing.count += 1
  const remaining = Math.max(0, rule.max - existing.count)
  return {
    allowed: existing.count <= rule.max,
    remaining,
    limit: rule.max,
    retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000)),
    resetAt: new Date(existing.resetAtMs),
  }
}

// ---------------------------------------------------------------------------
// Redis implementation
// ---------------------------------------------------------------------------

export const RATE_LIMIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`

async function consumeRedis(key: string, rule: RateLimitRule): Promise<RateLimitResult | null> {
  const redis = getRedis()
  if (!redis) return null

  try {
    // A new process opens Redis asynchronously. Give that initial connection a
    // short bounded window rather than incorrectly treating every cold first
    // request as an outage. No command is queued while the service is offline.
    if (redis.status && redis.status !== 'ready') await new Promise<void>((resolve, reject) => {
      const finish = (reason?: Error) => {
        clearTimeout(timer)
        redis.off('ready', ready)
        redis.off('end', ended)
        if (reason) reject(reason); else resolve()
      }
      const ready = () => finish()
      const ended = () => finish(new Error('Rate protection unavailable'))
      const timer = setTimeout(ended, 1000)
      redis.once('ready', ready)
      redis.once('end', ended)
      if (redis.status === 'ready') ready()
      else if (redis.status === 'end') ended()
    })
    const redisKey = `ratelimit:${key}`
    // Increment and establish/repair TTL atomically, including legacy keys
    // left without an expiry by a crash between INCR and EXPIRE.
    const [count, ttlMs] = await redis.eval(RATE_LIMIT_SCRIPT, 1, redisKey, rule.windowSeconds * 1000) as [number, number]
    const retryAfterSeconds = Math.max(1, Math.ceil(ttlMs / 1000))

    return {
      allowed: count <= rule.max,
      remaining: Math.max(0, rule.max - count),
      limit: rule.max,
      retryAfterSeconds,
      resetAt: new Date(Date.now() + retryAfterSeconds * 1000),
    }
  } catch {
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Request protection is temporarily unavailable. Please retry shortly.', { retryAfterSeconds: 5 })
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Consume one unit against a named rule. Does not throw. */
export async function checkRateLimit(
  name: RateLimitKey,
  identifier: string,
  overrides?: Partial<RateLimitRule>,
): Promise<RateLimitResult> {
  const rule = { ...RATE_LIMITS[name], ...overrides }
  const key = `${name}:${identifier}`

  // An end-to-end suite signs in far more often than a person does, so a
  // production-shaped login limit throttles the tests rather than an attacker.
  // The bypass is refused in production: a live server must always be limited.
  const env = getEnv()
  const bypass =
    env.isTest || (!env.isProduction && process.env.RATE_LIMIT_DISABLED === '1')

  if (bypass) {
    return {
      allowed: true,
      remaining: rule.max,
      limit: rule.max,
      retryAfterSeconds: 0,
      resetAt: new Date(Date.now() + rule.windowSeconds * 1000),
    }
  }

  if (!env.redisUrl && env.isProduction) {
    throw new AppError('DEPENDENCY_UNAVAILABLE', 'Request protection is temporarily unavailable. Please retry shortly.', { retryAfterSeconds: 5 })
  }
  return (await consumeRedis(key, rule)) ?? consumeMemory(key, rule)
}

/** Consume one unit and throw a 429 AppError when the limit is exceeded. */
export async function enforceRateLimit(
  name: RateLimitKey,
  identifier: string,
  overrides?: Partial<RateLimitRule>,
): Promise<RateLimitResult> {
  const result = await checkRateLimit(name, identifier, overrides)
  if (!result.allowed) throw rateLimited(result.retryAfterSeconds)
  return result
}

/** Standard headers so clients can back off intelligently. */
export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  return {
    'RateLimit-Limit': String(result.limit),
    'RateLimit-Remaining': String(result.remaining),
    'RateLimit-Reset': String(Math.ceil(result.resetAt.getTime() / 1000)),
    ...(result.allowed ? {} : { 'Retry-After': String(result.retryAfterSeconds) }),
  }
}

/** Test helper — clears the in-process buckets. */
export function __resetRateLimitsForTests(): void {
  memoryBuckets.clear()
  lastSweepMs = 0
}
