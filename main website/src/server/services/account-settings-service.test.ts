import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth'
import type { DbClient } from '@/lib/db'

const mocks = vi.hoisted(() => ({ verifyPassword: vi.fn(), indexEntity: vi.fn() }))
vi.mock('@/lib/crypto', async (original) => ({ ...await original<typeof import('@/lib/crypto')>(), verifyPassword: mocks.verifyPassword }))
vi.mock('./search-service', () => ({ indexEntity: mocks.indexEntity }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn(async () => undefined) }))
import { deactivateOwnAccount, saveNotificationSettings, saveProfileSettings } from './account-settings-service'
import { changePassword } from './auth-service'

const actor = { id: 'owner-a', displayName: 'Synthetic Artist', handle: 'syntheticartist', handleDisplay: 'syntheticartist', email: 'a@test.invalid', status: 'ACTIVE', role: 'ARTIST', staffRole: null, emailVerifiedAt: null } satisfies SessionUser
type State = { user: Record<string, unknown>; profile: Record<string, unknown>; sessionsRevoked: boolean; preferences: unknown[] }

function fixture(fail: 'sessions' | 'preference' | null = null) {
  let state: State = { user: { id: actor.id, handle: actor.handle, handleDisplay: actor.handleDisplay, passwordHash: 'stored-password-hash', deletedAt: null, status: 'ACTIVE' }, profile: { userId: actor.id, bio: 'Original bio', availableFrom: new Date('2026-11-01'), availableUntil: new Date('2026-11-30'), availabilityNote: 'Original schedule' }, sessionsRevoked: false, preferences: [] }
  const owners: string[] = []
  const client = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => { owners.push(where.id); return { ...state.user } }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; passwordHash: string; status: { notIn: string[] } }; data: Record<string, unknown> }) => { if (state.user.passwordHash !== where.passwordHash || state.user.deletedAt || where.status.notIn.includes(state.user.status as string)) return { count: 0 }; owners.push(where.id); state.user = { ...state.user, ...data }; return { count: 1 } }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { owners.push(where.id); state.user = { ...state.user, ...data }; return state.user }),
    },
    profile: {
      findUnique: vi.fn(async ({ where }: { where: { userId: string } }) => { owners.push(where.userId); return state.profile }),
      update: vi.fn(async ({ where, data }: { where: { userId: string }; data: Record<string, unknown> }) => { owners.push(where.userId); state.profile = { ...state.profile, ...data }; return state.profile }),
    },
    session: { findFirst: vi.fn(async () => ({ id: 'current-website-session' })), updateMany: vi.fn(async ({ where }: { where: { userId: string } }) => { owners.push(where.userId); if (fail === 'sessions') throw new Error('isolated revocation failure'); state.sessionsRevoked = true; return { count: 2 } }) },
    notificationPreference: { upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) => { owners.push(create.userId as string); if (fail === 'preference' && state.preferences.length > 0) throw new Error('isolated preference failure'); state.preferences.push(create); return create }) },
    $transaction: async <T>(action: (tx: DbClient) => Promise<T>): Promise<T> => {
      const before = structuredClone(state)
      // Prisma's transaction client deliberately has no nested $transaction.
      const { $transaction: _transaction, ...tx } = client
      void _transaction
      try { return await action(tx as unknown as DbClient) } catch (error) { state = before; throw error }
    },
  }
  return { client: client as unknown as DbClient, state: () => state, owners, sessionUpdate: client.session.updateMany }
}
beforeEach(() => { vi.clearAllMocks(); mocks.verifyPassword.mockResolvedValue(true); mocks.indexEntity.mockResolvedValue(undefined) })

describe('account-settings transitions through existing services', () => {
  it.each(['Synthetic.Artist', 'syntheticartist', 'SYNTHETICARTIST'])('preserves a current display handle when saving %s', async (handle) => {
    const test = fixture()
    const displayedActor = { ...actor, handleDisplay: 'Synthetic.Artist' }
    test.state().user.handleDisplay = displayedActor.handleDisplay
    await saveProfileSettings(displayedActor, { displayName: 'New Artist', handle, bio: 'Updated bio' }, test.client)
    expect(test.state().user.displayName).toBe('New Artist')
    expect(test.state().profile.bio).toBe('Updated bio')
    // A handle-history write would require the rename service, which this
    // fixture deliberately does not provide for an unchanged identity.
    expect(test.state().user).toMatchObject({ handle: actor.handle, handleDisplay: displayedActor.handleDisplay })
  })
  it('writes profile/account details only for the authenticated owner', async () => {
    const test = fixture()
    await saveProfileSettings(actor, { displayName: 'New Artist', country: 'de', bio: 'A synthetic bio', genres: ['pop'], availability: 'LIMITED' }, test.client)
    expect(test.state().user.displayName).toBe('New Artist')
    expect(test.state().profile).toMatchObject({ bio: 'A synthetic bio', country: 'DE', genres: ['pop'], availability: 'LIMITED' })
    expect(test.state().profile).toMatchObject({ availableFrom: new Date('2026-11-01'), availableUntil: new Date('2026-11-30'), availabilityNote: 'Original schedule' })
    expect(new Set(test.owners)).toEqual(new Set([actor.id]))
    expect(test.state().user.passwordHash).toBe('stored-password-hash')
  })
  it('rolls back the display-name change when profile validation fails', async () => {
    const test = fixture()
    await expect(saveProfileSettings(actor, { displayName: 'New Artist', country: 'invalid' }, test.client)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    expect(test.state().user.displayName).toBeUndefined()
    expect(test.state().profile.bio).toBe('Original bio')
  })
  it('keeps preferences unchanged when one write fails', async () => {
    const test = fixture('preference')
    await expect(saveNotificationSettings(actor, [{ group: 'SOCIAL', email: false, inApp: true }, { group: 'MESSAGES', email: false, inApp: false }], test.client)).rejects.toThrow('isolated preference failure')
    expect(test.state().preferences).toEqual([])
  })
  it('refuses deactivation before writes when the existing password does not verify', async () => {
    const test = fixture()
    mocks.verifyPassword.mockResolvedValue(false)
    await expect(deactivateOwnAccount(actor, { currentPassword: 'wrong-password' }, test.client)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(test.state().user.status).toBe('ACTIVE')
    expect(test.state().sessionsRevoked).toBe(false)
    expect(mocks.verifyPassword).toHaveBeenCalledWith('wrong-password', 'stored-password-hash')
  })
  it('retains account/history data while deactivating and revoking sessions', async () => {
    const test = fixture()
    await deactivateOwnAccount(actor, { currentPassword: 'correct-password', reason: 'Synthetic test' }, test.client)
    expect(test.state().user).toMatchObject({ id: actor.id, status: 'DEACTIVATED', passwordHash: 'stored-password-hash' })
    expect(test.state().profile.bio).toBe('Original bio')
    expect(test.state().sessionsRevoked).toBe(true)
  })
  it.each(['password-reset', 'suspension'])('refuses stale deactivation after %s commits during password verification', async (transition) => {
    const test = fixture()
    mocks.verifyPassword.mockImplementationOnce(async () => {
      if (transition === 'password-reset') test.state().user.passwordHash = 'new-reset-password-hash'
      else test.state().user.status = 'SUSPENDED'
      return true
    })
    await expect(deactivateOwnAccount(actor, { currentPassword: 'old-password-123' }, test.client)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(test.state().user.status).toBe(transition === 'suspension' ? 'SUSPENDED' : 'ACTIVE')
    expect(test.state().user.passwordHash).toBe(transition === 'password-reset' ? 'new-reset-password-hash' : 'stored-password-hash')
    expect(test.state().sessionsRevoked).toBe(false)
  })
  it('rolls back deactivation when revocation fails', async () => {
    const test = fixture('sessions')
    await expect(deactivateOwnAccount(actor, { currentPassword: 'correct-password' }, test.client)).rejects.toThrow('isolated revocation failure')
    expect(test.state().user.status).toBe('ACTIVE')
    expect(test.state().sessionsRevoked).toBe(false)
  })
  it('uses the existing verifier and retains only the current session on password change', async () => {
    const test = fixture()
    await changePassword(actor, { currentPassword: 'old-password-123', newPassword: 'new-password-456', keepSessionId: 'current-website-session' }, test.client)
    expect(mocks.verifyPassword).toHaveBeenCalledWith('old-password-123', 'stored-password-hash')
    expect(test.state().user.passwordHash).toMatch(/^scrypt\$/)
    expect(test.sessionUpdate.mock.calls[0][0]).toMatchObject({ where: { userId: actor.id, revokedAt: null, id: { not: 'current-website-session' } } })
  })
  it('rolls back password writes when other-session revocation fails', async () => {
    const test = fixture('sessions')
    await expect(changePassword(actor, { currentPassword: 'old-password-123', newPassword: 'new-password-456', keepSessionId: 'current-website-session' }, test.client)).rejects.toThrow('isolated revocation failure')
    expect(test.state().user.passwordHash).toBe('stored-password-hash')
  })
})
