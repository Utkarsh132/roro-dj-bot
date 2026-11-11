import 'server-only'
import { EventEmitter } from 'node:events'
import { publish, subscribe, type Unsubscribe } from './realtime'

/** A post-commit hint, never an authorization decision. Streams still check
 * authoritative rows before each private batch if Redis loses a hint.
 */
export interface SessionRevocation {
  userId: string
  sessionId?: string
  exceptSessionId?: string
}

const local = new EventEmitter()
local.setMaxListeners(0)
const channel = (userId: string) => `auth:${userId}`

export function announceSessionRevocation(revocation: SessionRevocation): void {
  try { local.emit(channel(revocation.userId), revocation) }
  catch { console.warn('[auth] local revocation hint failed') }
  // Never hold up a committed account transition waiting for pub/sub. The
  // payload contains opaque IDs only, not cookies, credentials or messages.
  void publish(channel(revocation.userId), { type: 'sessions.revoked', data: revocation })
}

export async function subscribeSessionRevocations(
  userId: string,
  handler: (revocation: SessionRevocation) => void,
): Promise<Unsubscribe> {
  const listener = (revocation: SessionRevocation) => handler(revocation)
  local.on(channel(userId), listener)
  try {
    const remote = await subscribe(channel(userId), event => {
      const data = event.data as Partial<SessionRevocation> | null
      if (event.type !== 'sessions.revoked' || data?.userId !== userId) return
      if (data.sessionId !== undefined && typeof data.sessionId !== 'string') return
      if (data.exceptSessionId !== undefined && typeof data.exceptSessionId !== 'string') return
      handler(data as SessionRevocation)
    })
    return () => { local.off(channel(userId), listener); remote() }
  } catch (error) {
    local.off(channel(userId), listener)
    throw error
  }
}
