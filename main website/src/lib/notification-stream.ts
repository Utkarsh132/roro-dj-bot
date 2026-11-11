import 'server-only'
import { Prisma } from '@/generated/prisma'
import { db } from './db'
import type { AuthContext } from './auth'
import { rateLimited, unauthenticated } from './errors'
import { channels, formatSseFrame, sseKeepAlive, subscribe, type RealtimeEvent, type Unsubscribe } from './realtime'
import { subscribeSessionRevocations, type SessionRevocation } from './session-revocation'

export const NOTIFICATION_STREAM_LIMITS = {
  lifetimeMs: 5 * 60_000, heartbeatMs: 25_000, perSession: 3, perUser: 6,
  perProcess: 1_000, bufferedBytes: 64 * 1_024, pendingBytes: 256 * 1_024, pendingEvents: 128,
} as const

type Authorization = Map<string, Date>
export type NotificationBatchGate = (userId: string, sessionIds: string[], deliver: (authorization: Authorization) => void) => Promise<void>

/** Shared locks cover the synchronous enqueue decision, never a slow reader.
 * Status/reset writers lock User before Session too. A committed revocation
 * cannot race a stale authorization read followed by enqueue. Each event batch
 * checks all this user's streams together; there is no connection DB polling.
 */
export function createNotificationBatchGate(client: Pick<typeof db, '$transaction'>): NotificationBatchGate {
  return async (userId, sessionIds, deliver) => {
  if (!sessionIds.length) return
  await client.$transaction(async tx => {
    const users = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "User" WHERE "id" = ${userId}
        AND "deletedAt" IS NULL AND "status" NOT IN ('SUSPENDED', 'DEACTIVATED') FOR SHARE`)
    if (!users.length) { deliver(new Map()); return }
    const sessions = await tx.$queryRaw<Array<{ id: string; expiresAt: Date }>>(Prisma.sql`
      SELECT "id", "expiresAt" FROM "Session" WHERE "userId" = ${userId}
        AND "id" IN (${Prisma.join(sessionIds)}) AND "revokedAt" IS NULL
        AND "expiresAt" > CURRENT_TIMESTAMP FOR SHARE`)
    deliver(new Map(sessions.map(session => [session.id, session.expiresAt])))
  }, { maxWait: 1_000, timeout: 3_000 })
  }
}
export const authorizeNotificationBatch = createNotificationBatchGate(db)

interface Sink {
  sessionId: string; expiresAt: number; generation: number; closed: boolean
  controller: ReadableStreamDefaultController<Uint8Array> | null
  timers: Array<ReturnType<typeof setTimeout>>; abort: (() => void) | null; signal: AbortSignal
}
interface Group {
  userId: string; sinks: Set<Sink>; pending: Uint8Array[]; pendingBytes: number
  running: boolean; subscriptions: Unsubscribe[]; init: Promise<void> | null
}
interface Dependencies { gate: NotificationBatchGate; events: typeof subscribe; revocations: typeof subscribeSessionRevocations }

/** Bounds are per serving process; production also needs edge admission.
 * Verification failure never becomes successful sign-out or private delivery.
 */
export class NotificationStreams {
  private readonly groups = new Map<string, Group>()
  private connections = 0
  private readonly encoder = new TextEncoder()
  constructor(private readonly dependencies: Dependencies = {
    gate: authorizeNotificationBatch, events: subscribe, revocations: subscribeSessionRevocations,
  }) {}

  async open(auth: AuthContext, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    let group = this.groups.get(auth.user.id)
    if (this.connections >= NOTIFICATION_STREAM_LIMITS.perProcess
      || (group?.sinks.size ?? 0) >= NOTIFICATION_STREAM_LIMITS.perUser
      || [...(group?.sinks ?? [])].filter(s => s.sessionId === auth.sessionId).length >= NOTIFICATION_STREAM_LIMITS.perSession) {
      throw rateLimited(30, 'Too many notification connections. Close another tab and try again.')
    }
    if (!group) {
      group = { userId: auth.user.id, sinks: new Set(), pending: [], pendingBytes: 0, running: false, subscriptions: [], init: null }
      this.groups.set(auth.user.id, group)
    }
    const sink: Sink = { sessionId: auth.sessionId, expiresAt: 0, generation: 0, closed: false, controller: null, timers: [], abort: null, signal }
    group.sinks.add(sink)
    this.connections++
    const currentGroup = group
    try {
      await this.dependencies.gate(auth.user.id, [auth.sessionId], authorization => {
        sink.expiresAt = authorization.get(auth.sessionId)?.getTime() ?? 0
      })
      if (sink.closed || signal.aborted || sink.expiresAt <= Date.now()) throw unauthenticated()
      const stream = new ReadableStream<Uint8Array>({
        start: controller => {
          sink.controller = controller
          this.send(currentGroup, sink, this.encoder.encode(': connected\n\n'))
          sink.abort = () => this.close(currentGroup, sink)
          signal.addEventListener('abort', sink.abort, { once: true })
          sink.timers.push(setTimeout(() => this.close(currentGroup, sink), Math.min(NOTIFICATION_STREAM_LIMITS.lifetimeMs, sink.expiresAt - Date.now())))
          const heartbeat = setInterval(() => this.send(currentGroup, sink, this.encoder.encode(sseKeepAlive())), NOTIFICATION_STREAM_LIMITS.heartbeatMs)
          sink.timers.push(heartbeat)
        },
        cancel: () => this.close(currentGroup, sink),
      }, { highWaterMark: NOTIFICATION_STREAM_LIMITS.bufferedBytes, size: chunk => chunk.byteLength })
      if (!group.init) group.init = this.attach(group)
      await group.init
      if (sink.closed || signal.aborted) throw unauthenticated()
      return stream
    } catch (error) { this.close(currentGroup, sink); throw error }
  }

  private async attach(group: Group): Promise<void> {
    const remember = (unsubscribe: Unsubscribe) => {
      if (this.groups.get(group.userId) !== group) unsubscribe()
      else group.subscriptions.push(unsubscribe)
    }
    remember(await this.dependencies.revocations(group.userId, revocation => this.revoke(group, revocation)))
    remember(await this.dependencies.events(channels.user(group.userId), event => this.queue(group, event)))
  }
  private revoke(group: Group, revocation: SessionRevocation): void {
    for (const sink of [...group.sinks]) {
      if (revocation.sessionId && sink.sessionId !== revocation.sessionId) continue
      if (revocation.exceptSessionId === sink.sessionId) continue
      this.close(group, sink)
    }
  }
  private queue(group: Group, event: RealtimeEvent): void {
    if (!group.sinks.size) return
    const frame = this.encoder.encode(formatSseFrame(event))
    if (frame.byteLength > NOTIFICATION_STREAM_LIMITS.bufferedBytes
      || group.pendingBytes + frame.byteLength > NOTIFICATION_STREAM_LIMITS.pendingBytes
      || group.pending.length >= NOTIFICATION_STREAM_LIMITS.pendingEvents) { this.closeGroup(group); return }
    group.pending.push(frame)
    group.pendingBytes += frame.byteLength
    if (!group.running) { group.running = true; queueMicrotask(() => { void this.drain(group) }) }
  }
  private async drain(group: Group): Promise<void> {
    try {
      while (group.pending.length && this.groups.get(group.userId) === group) {
        const frames = group.pending.splice(0)
        group.pendingBytes = 0
        const sinks = [...group.sinks]
        const generations = new Map(sinks.map(s => [s, s.generation]))
        await this.dependencies.gate(group.userId, [...new Set(sinks.map(s => s.sessionId))], authorization => {
          for (const sink of sinks) {
            const expiresAt = authorization.get(sink.sessionId)?.getTime() ?? 0
            if (expiresAt <= Date.now()) { this.close(group, sink); continue }
            if (sink.closed || sink.generation !== generations.get(sink)) continue
            for (const frame of frames) this.send(group, sink, frame)
          }
        })
      }
    } catch { this.closeGroup(group) }
    finally { group.running = false }
  }
  private send(group: Group, sink: Sink, frame: Uint8Array): void {
    if (sink.closed || !sink.controller) return
    if ((sink.controller.desiredSize ?? 0) < frame.byteLength) { this.close(group, sink); return }
    try { sink.controller.enqueue(frame) } catch { this.close(group, sink) }
  }
  private closeGroup(group: Group): void { for (const sink of [...group.sinks]) this.close(group, sink) }
  private close(group: Group, sink: Sink): void {
    if (sink.closed) return
    sink.closed = true
    sink.generation++
    for (const timer of sink.timers) clearTimeout(timer)
    if (sink.abort) sink.signal.removeEventListener('abort', sink.abort)
    // error discards queued frames; close would expose buffered private bytes
    // to a slow reader after revocation or expiry.
    try { sink.controller?.error(new Error('Notification connection ended.')) } catch { /* already cancelled */ }
    group.sinks.delete(sink)
    this.connections--
    if (!group.sinks.size) {
      for (const unsubscribe of group.subscriptions) unsubscribe()
      group.pending = []
      group.pendingBytes = 0
      if (this.groups.get(group.userId) === group) this.groups.delete(group.userId)
    }
  }
}
export const notificationStreams = new NotificationStreams()
