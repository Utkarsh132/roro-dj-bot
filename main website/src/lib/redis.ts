import 'server-only'
import Redis from 'ioredis'
import { getEnv } from './env'

/**
 * Optional Redis connection.
 *
 * Redis backs rate limiting, the job queue and realtime fan-out. It is
 * deliberately optional: without REDIS_URL the app still runs, with each of
 * those subsystems falling back to a single-process implementation. Callers
 * must handle `null` rather than assuming a connection exists.
 */

const globalForRedis = globalThis as unknown as {
  __roroRedis?: Redis | null
  __roroRedisSubscriber?: Redis | null
}

function create(): Redis | null {
  const { redisUrl, isProduction } = getEnv()
  if (!redisUrl) return null

  const client = new Redis(redisUrl, {
    // Fail fast instead of queueing commands forever when Redis is unreachable —
    // a stalled rate-limit check would otherwise hang the request.
    maxRetriesPerRequest: 2,
    enableOfflineQueue: false,
    lazyConnect: false,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  })

  client.on('error', (error) => {
    // Log once per error type rather than crashing: every consumer degrades
    // gracefully when Redis is down.
    if (!isProduction) return
    console.error('[redis] connection error', { message: (error as Error).message })
  })

  return client
}

export function getRedis(): Redis | null {
  if (globalForRedis.__roroRedis === undefined) {
    globalForRedis.__roroRedis = create()
  }
  return globalForRedis.__roroRedis
}

/**
 * A second connection for pub/sub. A client in subscriber mode cannot issue
 * ordinary commands, so realtime fan-out needs its own socket.
 */
export function getRedisSubscriber(): Redis | null {
  if (globalForRedis.__roroRedisSubscriber === undefined) {
    globalForRedis.__roroRedisSubscriber = create()
  }
  return globalForRedis.__roroRedisSubscriber
}

export function isRedisAvailable(): boolean {
  const client = getRedis()
  return client !== null && (client.status === 'ready' || client.status === 'connecting')
}
