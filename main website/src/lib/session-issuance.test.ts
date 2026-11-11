import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { db as Database } from './db'
const mocks = vi.hoisted(() => ({ cookie: vi.fn(), update: vi.fn(), insert: vi.fn(), rootInsert: vi.fn() }))
vi.mock('./db', () => ({ db: {} }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set: mocks.cookie }), headers: async () => new Headers() }))
import { createSession } from './auth'

function client() {
  const phases: string[] = []
  const tx = { user: { updateMany: mocks.update }, session: { create: mocks.insert } }
  const database = { session: { create: mocks.rootInsert }, $transaction: async <T>(fn: (transaction: typeof tx) => Promise<T>) => {
    phases.push('begin'); const value = await fn(tx); phases.push('commit'); return value
  } } as unknown as typeof Database
  return { database, phases }
}
beforeEach(() => { vi.clearAllMocks(); mocks.update.mockResolvedValue({ count: 1 }); mocks.insert.mockResolvedValue({ id: 'synthetic-session' }) })

describe('signup session issuance uses the registered credential version', () => {
  it('creates only inside the CAS transaction and sets cookies after commit', async () => {
    const f = client(); mocks.cookie.mockImplementation(() => expect(f.phases).toEqual(['begin', 'commit']))
    const issued = await createSession('synthetic-user', 'synthetic-current-hash', f.database)
    expect(issued.sessionId).toBe('synthetic-session')
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'synthetic-user', passwordHash: 'synthetic-current-hash', deletedAt: null, status: { notIn: ['SUSPENDED', 'DEACTIVATED'] } } }))
    expect(mocks.insert).toHaveBeenCalledOnce(); expect(mocks.rootInsert).not.toHaveBeenCalled(); expect(mocks.cookie).toHaveBeenCalledTimes(2)
  })
  it('does not issue after a reset or account restriction changes the CAS predicate', async () => {
    const f = client(); mocks.update.mockResolvedValue({ count: 0 })
    await expect(createSession('synthetic-user', 'old-registered-hash', f.database)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    expect(mocks.insert).not.toHaveBeenCalled(); expect(mocks.cookie).not.toHaveBeenCalled(); expect(f.phases).toEqual(['begin'])
  })
  it('publishes no cookies after failed session persistence', async () => {
    const f = client(); mocks.insert.mockRejectedValue(new Error('synthetic persistence failure'))
    await expect(createSession('synthetic-user', 'synthetic-current-hash', f.database)).rejects.toThrow('synthetic persistence failure')
    expect(mocks.cookie).not.toHaveBeenCalled(); expect(f.phases).toEqual(['begin'])
  })
})
