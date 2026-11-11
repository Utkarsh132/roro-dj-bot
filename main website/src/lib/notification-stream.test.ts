import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthContext } from './auth'
import type { RealtimeEvent } from './realtime'
import type { SessionRevocation } from './session-revocation'
vi.mock('./db', () => ({ db: {} }))
import { NotificationStreams, NOTIFICATION_STREAM_LIMITS, type NotificationBatchGate } from './notification-stream'

const auth = (sessionId = 'session-a', userId = 'user-a') => ({ user: { id: userId }, sessionId }) as AuthContext
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
function fixture() {
  const state = { active: true, unavailable: false, expiresAt: new Date(Date.now() + 60_000) }
  const events = new Map<string, (event: RealtimeEvent) => void>()
  const revocations = new Map<string, (event: SessionRevocation) => void>()
  const gate = vi.fn<NotificationBatchGate>(async (_user, ids, deliver) => {
    if (state.unavailable) throw new Error('synthetic database outage')
    deliver(new Map(state.active ? ids.map(id => [id, state.expiresAt]) : []))
  })
  const hub = new NotificationStreams({ gate,
    events: async (channel, handler) => { events.set(channel, handler); return () => { events.delete(channel) } },
    revocations: async (userId, handler) => { revocations.set(userId, handler); return () => { revocations.delete(userId) } },
  })
  const aborts: AbortController[] = []
  return { state, gate, hub, events, revocations,
    open: async (a = auth()) => { const abort = new AbortController(); aborts.push(abort); return (await hub.open(a, abort.signal)).getReader() },
    cleanup: () => aborts.forEach(a => a.abort()),
    send: (data = 'synthetic private excerpt', userId = 'user-a') => events.get(`user:${userId}`)?.({ type: 'notification', data }),
  }
}
afterEach(() => vi.useRealTimers())

describe('bounded authorized notification streams', () => {
  it('delivers private bytes to the checked session, never another user channel', async () => {
    const f = fixture(); const owner = await f.open(); const foreign = await f.open(auth('session-b', 'user-b'))
    expect(new TextDecoder().decode((await owner.read()).value)).toContain('connected')
    await foreign.read()
    f.send(); const frame = new TextDecoder().decode((await owner.read()).value)
    expect(frame).toContain('synthetic private excerpt')
    expect(f.gate.mock.calls.at(-1)?.[0]).toBe('user-a')
    f.cleanup()
    await expect(foreign.read()).rejects.toThrow('connection ended')
  })
  it.each(['logout', 'password-reset', 'suspension'])('retains a real stream and prevents delivery after %s even if the hint is lost', async () => {
    const f = fixture(); const reader = await f.open(); await reader.read()
    f.state.active = false
    const read = reader.read(); f.send('must never arrive')
    await expect(read).rejects.toThrow('connection ended')
    expect(f.events.size).toBe(0); f.cleanup()
  })
  it('discards unread private buffers immediately after revocation', async () => {
    const f = fixture(); const reader = await f.open(); await reader.read()
    f.send('queued before revocation'); await tick()
    f.revocations.get('user-a')?.({ userId: 'user-a', sessionId: 'session-a' })
    await expect(reader.read()).rejects.toThrow('connection ended')
    f.cleanup()
  })
  it('rejects a delayed positive result after a revocation hint', async () => {
    const f = fixture(); const reader = await f.open(); await reader.read()
    let resolve!: () => void
    f.gate.mockImplementationOnce(async (_user, ids, deliver) => { await new Promise<void>(r => { resolve = r }); deliver(new Map(ids.map(id => [id, f.state.expiresAt]))) })
    f.send(); await tick()
    f.revocations.get('user-a')?.({ userId: 'user-a' }); resolve(); await tick()
    await expect(reader.read()).rejects.toThrow('connection ended'); f.cleanup()
  })
  it('coalesces events and sessions into one authorization query instead of polling', async () => {
    const f = fixture(); const first = await f.open(); const second = await f.open(auth('session-b'))
    await first.read(); await second.read(); expect(f.gate).toHaveBeenCalledTimes(2)
    f.send('one'); f.send('two'); await tick()
    expect(f.gate).toHaveBeenCalledTimes(3)
    expect(f.gate.mock.calls[2][1]).toEqual(['session-a', 'session-b'])
    expect(new TextDecoder().decode((await first.read()).value)).toContain('one')
    expect(new TextDecoder().decode((await second.read()).value)).toContain('one')
    f.cleanup()
  })
  it('keeps only an explicitly excepted session when ending other sessions', async () => {
    const f = fixture(); const current = await f.open(); const other = await f.open(auth('session-b'))
    await current.read(); await other.read()
    f.revocations.get('user-a')?.({ userId: 'user-a', exceptSessionId: 'session-a' })
    await expect(other.read()).rejects.toThrow('connection ended')
    f.send('retained'); expect(new TextDecoder().decode((await current.read()).value)).toContain('retained'); f.cleanup()
  })
  it('fails closed when authorization is unavailable', async () => {
    const f = fixture(); const reader = await f.open(); await reader.read()
    f.state.unavailable = true; f.send(); await expect(reader.read()).rejects.toThrow('connection ended'); f.cleanup()
  })
  it('expires idle streams without querying the database', async () => {
    vi.useFakeTimers(); const f = fixture(); f.state.expiresAt = new Date(Date.now() + 100)
    const reader = await f.open(); await reader.read(); await vi.advanceTimersByTimeAsync(100)
    await expect(reader.read()).rejects.toThrow('connection ended'); expect(f.gate).toHaveBeenCalledOnce(); f.cleanup()
  })
  it('bounds the lifetime even when the session lives longer', async () => {
    vi.useFakeTimers(); const f = fixture(); f.state.expiresAt = new Date(Date.now() + 3_600_000)
    const reader = await f.open(); await reader.read(); await vi.advanceTimersByTimeAsync(NOTIFICATION_STREAM_LIMITS.lifetimeMs)
    await expect(reader.read()).rejects.toThrow('connection ended'); expect(f.gate).toHaveBeenCalledOnce(); f.cleanup()
  })
  it('limits connections and releases the quota on cancellation', async () => {
    const f = fixture(); const readers = await Promise.all(Array.from({ length: 3 }, () => f.open()))
    await expect(f.open()).rejects.toMatchObject({ status: 429 })
    await readers[0].cancel(); const replacement = await f.open(); await replacement.cancel(); f.cleanup()
  })
  it('closes a slow reader rather than buffering without a limit', async () => {
    const f = fixture(); const reader = await f.open(); await reader.read()
    f.send('x'.repeat(40_000)); await tick(); f.send('y'.repeat(40_000)); await tick()
    await expect(reader.read()).rejects.toThrow('connection ended'); f.cleanup()
  })
  it('bounds pending events while an authorization query is stalled', async () => {
    const f = fixture(); const reader = await f.open(); await reader.read()
    let resolve!: () => void
    f.gate.mockImplementationOnce(async () => new Promise<void>(r => { resolve = r }))
    f.send(); await tick()
    for (let i = 0; i <= NOTIFICATION_STREAM_LIMITS.pendingEvents; i++) f.send('queued')
    await expect(reader.read()).rejects.toThrow('connection ended'); resolve(); f.cleanup()
  })
})
