import 'server-only'
import { EventEmitter } from 'node:events'
import { getRedis, getRedisSubscriber } from './redis'

/**
 * Realtime fan-out for Server-Sent Events.
 *
 * With Redis, events cross process boundaries via pub/sub so any Next instance
 * can serve a stream started on another. Without Redis the same API is backed
 * by an in-process EventEmitter, which is correct for single-process dev and
 * honestly limited everywhere else: a second instance simply will not see the
 * event.
 *
 * This module deliberately owns no HTTP concerns — a route handler subscribes
 * and formats frames with `formatSseFrame`.
 */

export interface RealtimeEvent<T = unknown> {
  /** Event name the browser's EventSource listens for. */
  type: string
  data: T
  /** ISO timestamp, set on publish when the caller does not supply one. */
  at?: string
  /** Optional SSE id, so a client can resume with Last-Event-ID. */
  id?: string
}

export type RealtimeHandler = (event: RealtimeEvent) => void
export type Unsubscribe = () => void

export const channels = {
  /** Notification stream for one user. */
  user: (userId: string) => `user:${userId}`,
  /** New messages and typing/read receipts inside one conversation. */
  conversation: (conversationId: string) => `conversation:${conversationId}`,
  /** Milestone, deliverable and status updates for one project. */
  project: (projectId: string) => `project:${projectId}`,
} as const

export type ChannelName = string

const CHANNEL_PREFIX = 'roro:rt:'

const localBus = new EventEmitter()
// A busy conversation can legitimately have many open streams in one process.
localBus.setMaxListeners(0)

/** Redis is only used when both a publisher and a subscriber socket exist. */
function redisPair(): { publisher: NonNullable<ReturnType<typeof getRedis>>; subscriber: NonNullable<ReturnType<typeof getRedisSubscriber>> } | null {
  const publisher = getRedis()
  const subscriber = getRedisSubscriber()
  if (!publisher || !subscriber) return null
  return { publisher, subscriber }
}

let messageListenerAttached = false
const redisHandlers = new Map<string, Set<RealtimeHandler>>()

function attachMessageListener(subscriber: NonNullable<ReturnType<typeof getRedisSubscriber>>): void {
  if (messageListenerAttached) return
  messageListenerAttached = true
  subscriber.on('message', (rawChannel: string, payload: string) => {
    const channel = rawChannel.startsWith(CHANNEL_PREFIX)
      ? rawChannel.slice(CHANNEL_PREFIX.length)
      : rawChannel
    const handlers = redisHandlers.get(channel)
    if (!handlers || handlers.size === 0) return
    let event: RealtimeEvent
    try {
      event = JSON.parse(payload) as RealtimeEvent
    } catch {
      console.error('[realtime] dropped an unparseable message', { channel })
      return
    }
    for (const handler of handlers) {
      try {
        handler(event)
      } catch (error) {
        console.error('[realtime] subscriber threw', {
          channel,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  })
}

/**
 * Publish an event. Never throws: a dropped realtime frame must not fail the
 * write that produced it — the durable record (notification row, message row)
 * is already committed and the client will see it on next load.
 */
export async function publish<T>(channel: ChannelName, event: RealtimeEvent<T>): Promise<void> {
  const enriched: RealtimeEvent<T> = { ...event, at: event.at ?? new Date().toISOString() }
  const pair = redisPair()

  if (!pair) {
    localBus.emit(channel, enriched)
    return
  }

  try {
    await pair.publisher.publish(CHANNEL_PREFIX + channel, JSON.stringify(enriched))
  } catch (error) {
    console.error('[realtime] publish failed', {
      channel,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/**
 * Subscribe to a channel. The returned function unsubscribes and must be
 * called when the SSE request aborts, or the process leaks a listener per
 * connection.
 */
export async function subscribe(channel: ChannelName, handler: RealtimeHandler): Promise<Unsubscribe> {
  const pair = redisPair()

  if (!pair) {
    const listener = (event: RealtimeEvent) => handler(event)
    localBus.on(channel, listener)
    return () => {
      localBus.off(channel, listener)
    }
  }

  attachMessageListener(pair.subscriber)

  let handlers = redisHandlers.get(channel)
  if (!handlers) {
    handlers = new Set()
    redisHandlers.set(channel, handlers)
    try {
      await pair.subscriber.subscribe(CHANNEL_PREFIX + channel)
    } catch (error) {
      redisHandlers.delete(channel)
      console.error('[realtime] subscribe failed', {
        channel,
        error: error instanceof Error ? error.message : String(error),
      })
      // Fall back to the local bus so the caller still gets same-process events.
      const listener = (event: RealtimeEvent) => handler(event)
      localBus.on(channel, listener)
      return () => {
        localBus.off(channel, listener)
      }
    }
  }
  handlers.add(handler)

  let unsubscribed = false
  return () => {
    if (unsubscribed) return
    unsubscribed = true
    const set = redisHandlers.get(channel)
    if (!set) return
    set.delete(handler)
    if (set.size === 0) {
      redisHandlers.delete(channel)
      void pair.subscriber.unsubscribe(CHANNEL_PREFIX + channel).catch(() => undefined)
    }
  }
}

/** True when events reach other processes. Useful for a health endpoint. */
export function isDistributed(): boolean {
  return redisPair() !== null
}

/** Serialise one event as an SSE frame, including the trailing blank line. */
export function formatSseFrame(event: RealtimeEvent): string {
  const lines: string[] = []
  if (event.id) lines.push(`id: ${event.id}`)
  lines.push(`event: ${event.type}`)
  const payload = JSON.stringify({ data: event.data, at: event.at })
  // A data field must not contain a raw newline.
  for (const line of payload.split('\n')) lines.push(`data: ${line}`)
  return `${lines.join('\n')}\n\n`
}

/** Comment frame that keeps proxies from closing an idle stream. */
export function sseKeepAlive(): string {
  return ': keep-alive\n\n'
}
