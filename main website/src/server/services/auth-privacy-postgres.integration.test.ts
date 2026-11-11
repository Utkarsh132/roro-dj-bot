import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { parse } from 'dotenv'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSession, type AuthContext } from '@/lib/auth'
import type { RealtimeEvent } from '@/lib/realtime'

const mocks = vi.hoisted(() => ({ verify: vi.fn(), setCookie: vi.fn(), email: vi.fn() }))
vi.mock('@/lib/db', () => ({ db: {} }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ set: mocks.setCookie }) }))
vi.mock('@/lib/crypto', async original => ({ ...await original<typeof import('@/lib/crypto')>(), verifyPassword: mocks.verify, hashPassword: async (p: string) => `hash:${p}` }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: vi.fn() }))
vi.mock('@/lib/session-revocation', () => ({ announceSessionRevocation: vi.fn(), subscribeSessionRevocations: vi.fn() }))
vi.mock('./search-service', () => ({ indexEntity: vi.fn() }))
vi.mock('./email-service', () => ({ sendTemplatedEmail: mocks.email }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn() }))
import { signIn, changePassword, verifyEmail, verifyEmailByCode } from './auth-service'
import { deactivateOwnAccount } from './account-settings-service'
import { sha256Base64Url } from '@/lib/crypto'
import { createNotificationBatchGate, NotificationStreams } from '@/lib/notification-stream'

function deferred() { let release!: () => void; const promise = new Promise<void>(r => { release = r }); return { promise, release } }
const optIn = process.env.RORO_AUTH_PG_TEST === '1'

describe.skipIf(!optIn)('isolated local PostgreSQL auth and notification ordering', () => {
  const schema = `roro_auth_audit_${randomBytes(6).toString('hex')}`
  let admin: Pool
  let pool: Pool
  let client: PrismaClient
  beforeAll(async () => {
    const env = parse(await readFile('.env'))
    const connectionString = env.DATABASE_URL
    if (!connectionString || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname)) throw new Error('This opt-in test requires a local database.')
    admin = new Pool({ connectionString, max: 1 })
    await admin.query(`CREATE SCHEMA "${schema}"`)
    // Copy table structure only. No existing users, sessions or values enter
    // the fixture. FK relationships to original tables are not copied by LIKE.
    await admin.query(`CREATE TABLE "${schema}"."User" (LIKE public."User" INCLUDING ALL)`)
    await admin.query(`CREATE TABLE "${schema}"."Session" (LIKE public."Session" INCLUDING ALL)`)
    await admin.query(`CREATE TABLE "${schema}"."EmailToken" (LIKE public."EmailToken" INCLUDING ALL)`)
    for (const [column, type] of [['role', 'UserRole'], ['staffRole', 'StaffRole'], ['status', 'AccountStatus']]) {
      const values = await admin.query<{ enumlabel: string }>(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname=$1 ORDER BY e.enumsortorder`, [type])
      const literals = values.rows.map(row => `'${row.enumlabel.replaceAll("'", "''")}'`).join(',')
      await admin.query(`CREATE TYPE "${schema}"."${type}" AS ENUM (${literals})`)
      await admin.query(`ALTER TABLE "${schema}"."User" ALTER COLUMN "${column}" DROP DEFAULT`)
      await admin.query(`ALTER TABLE "${schema}"."User" ALTER COLUMN "${column}" TYPE "${schema}"."${type}" USING "${column}"::text::"${schema}"."${type}"`)
    }
    await admin.query(`ALTER TABLE "${schema}"."User" ALTER COLUMN "role" SET DEFAULT 'ARTIST', ALTER COLUMN "status" SET DEFAULT 'PENDING_VERIFICATION'`)
    const purposes = await admin.query<{ enumlabel: string }>(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='EmailTokenPurpose' ORDER BY e.enumsortorder`)
    await admin.query(`CREATE TYPE "${schema}"."EmailTokenPurpose" AS ENUM (${purposes.rows.map(row => `'${row.enumlabel.replaceAll("'", "''")}'`).join(',')})`)
    await admin.query(`ALTER TABLE "${schema}"."EmailToken" ALTER COLUMN "purpose" TYPE "${schema}"."EmailTokenPurpose" USING "purpose"::text::"${schema}"."EmailTokenPurpose"`)

    pool = new Pool({ connectionString, max: 4, options: `-c search_path=${schema}` })
    client = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) })
  })
  afterAll(async () => {
    await client?.$disconnect(); await pool?.end()
    if (admin) { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end() }
  })
  beforeEach(async () => {
    vi.clearAllMocks(); mocks.verify.mockImplementation(async (_password, hash) => hash === 'hash:old-password-123'); mocks.email.mockResolvedValue(undefined)
    await client.emailToken.deleteMany({}); await client.session.deleteMany({}); await client.user.deleteMany({})
    await client.user.create({ data: { id: 'synthetic-user', email: 'synthetic@test.invalid', emailNormalized: 'synthetic@test.invalid', passwordHash: 'hash:old-password-123', handle: 'synthetic', handleDisplay: 'Synthetic', handleConfusable: 'synthetic', displayName: 'Synthetic', status: 'ACTIVE' } })
  })
  async function resetTransition() {
    await client.$transaction(async tx => {
      await tx.user.update({ where: { id: 'synthetic-user' }, data: { passwordHash: 'hash:reset-password-456' } })
      await tx.session.updateMany({ where: { userId: 'synthetic-user', revokedAt: null }, data: { revokedAt: new Date() } })
    })
  }
  async function session() {
    return client.session.create({ data: { userId: 'synthetic-user', tokenHash: randomBytes(16).toString('hex'), csrfSecret: 'synthetic', expiresAt: new Date(Date.now() + 60_000) } })
  }
  it('prevents delayed signup from issuing a session after a completed reset', async () => {
    await resetTransition()
    await expect(createSession('synthetic-user', 'hash:old-password-123', client)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    expect(await client.session.count()).toBe(0); expect(mocks.setCookie).not.toHaveBeenCalled()
  })
  it('rejects real ORM login CAS when reset commits after verification starts', async () => {
    const reached = deferred(); const resume = deferred()
    mocks.verify.mockImplementationOnce(async () => { reached.release(); await resume.promise; return true })
    const login = signIn({ email: 'synthetic@test.invalid', password: 'old-password-123' }, client)
    const rejected = expect(login).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    await reached.promise; await resetTransition(); resume.release(); await rejected
    expect(await client.session.count()).toBe(0); expect(mocks.setCookie).not.toHaveBeenCalled()
  })
  it('holds the credential lock through session insert and reset subsequently revokes it', async () => {
    const reached = deferred(); const resume = deferred()
    const wrapped = { ...client, $transaction: async (fn: Parameters<PrismaClient['$transaction']>[0]) => client.$transaction(async tx => {
      const result = await (fn as (t: typeof tx) => Promise<unknown>)(tx)
      reached.release(); await resume.promise; return result
    }) } as unknown as PrismaClient
    // Delegates are prototype getters, so pass the real reader explicitly.
    Object.assign(wrapped, { user: client.user })
    const login = signIn({ email: 'synthetic@test.invalid', password: 'old-password-123' }, wrapped)
    await reached.promise
    let committed = false
    const reset = resetTransition().then(() => { committed = true })
    await new Promise(r => setTimeout(r, 75)); expect(committed).toBe(false); expect(mocks.setCookie).not.toHaveBeenCalled()
    resume.release(); await login; await reset
    expect(await client.session.count({ where: { revokedAt: null } })).toBe(0)
    expect(await client.session.count()).toBe(1)
    expect(mocks.setCookie).toHaveBeenCalledTimes(2)
  })
  it('refuses stale verified password change against the actual stored credential', async () => {
    const existing = await session(); const reached = deferred(); const resume = deferred()
    mocks.verify.mockImplementationOnce(async () => { reached.release(); await resume.promise; return true })
    const actor = { id: 'synthetic-user' } as AuthContext['user']
    const change = changePassword(actor, { currentPassword: 'old-password-123', newPassword: 'changed-password-789', keepSessionId: existing.id }, client)
    const rejected = expect(change).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await reached.promise; await resetTransition(); resume.release(); await rejected
    expect((await client.user.findUniqueOrThrow({ where: { id: actor.id } })).passwordHash).toBe('hash:reset-password-456')
    expect(await client.session.count({ where: { revokedAt: null } })).toBe(0)
  })
  it('refuses deactivation after a reset commits during verification of the old password', async () => {
    await session(); const reached = deferred(); const resume = deferred()
    mocks.verify.mockImplementationOnce(async () => { reached.release(); await resume.promise; return true })
    const action = deactivateOwnAccount({ id: 'synthetic-user' } as AuthContext['user'], { currentPassword: 'old-password-123' }, client)
    const rejected = expect(action).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await reached.promise; await resetTransition(); resume.release(); await rejected
    expect((await client.user.findUniqueOrThrow({ where: { id: 'synthetic-user' } })).status).toBe('ACTIVE')
  })
  it('reserves only five guesses across twelve real simultaneous stale code reads', async () => {
    await client.emailToken.create({ data: { userId: 'synthetic-user', purpose: 'VERIFY_EMAIL', tokenHash: sha256Base64Url('synthetic-link'), codeHash: sha256Base64Url('123456'), expiresAt: new Date(Date.now() + 60_000) } })
    const reached = deferred(); const resume = deferred(); let reads = 0
    const wrapped = { user: client.user, emailToken: {
      findFirst: async (args: Parameters<typeof client.emailToken.findFirst>[0]) => { const row = await client.emailToken.findFirst(args); if (++reads === 12) reached.release(); await resume.promise; return row },
      updateMany: client.emailToken.updateMany.bind(client.emailToken),
    } } as unknown as PrismaClient
    const guesses = Array.from({ length: 12 }, () => expect(verifyEmailByCode('synthetic@test.invalid', '999999', wrapped)).rejects.toMatchObject({ code: 'BAD_REQUEST' }))
    await reached.promise; resume.release(); await Promise.all(guesses)
    expect((await client.emailToken.findFirstOrThrow()).attempts).toBe(5)
    expect((await client.user.findUniqueOrThrow({ where: { id: 'synthetic-user' } })).emailVerifiedAt).toBeNull()
  })
  it('rolls back verification and token consumption when the durable welcome write fails', async () => {
    await client.user.update({ where: { id: 'synthetic-user' }, data: { status: 'PENDING_VERIFICATION' } })
    await client.emailToken.create({ data: { userId: 'synthetic-user', purpose: 'VERIFY_EMAIL', tokenHash: sha256Base64Url('synthetic-link'), expiresAt: new Date(Date.now() + 60_000) } })
    mocks.email.mockRejectedValueOnce(new Error('synthetic durable welcome failure'))
    await expect(verifyEmail('synthetic-link', client)).rejects.toThrow('durable welcome failure')
    expect((await client.emailToken.findFirstOrThrow()).consumedAt).toBeNull()
    expect((await client.user.findUniqueOrThrow({ where: { id: 'synthetic-user' } })).status).toBe('PENDING_VERIFICATION')
    await verifyEmail('synthetic-link', client)
    expect((await client.emailToken.findFirstOrThrow()).consumedAt).toBeInstanceOf(Date)
  })
  it('does not reactivate a suspension committed before a verification write', async () => {
    await client.user.update({ where: { id: 'synthetic-user' }, data: { status: 'PENDING_VERIFICATION' } })
    await client.emailToken.create({ data: { userId: 'synthetic-user', purpose: 'VERIFY_EMAIL', tokenHash: sha256Base64Url('synthetic-link'), expiresAt: new Date(Date.now() + 60_000) } })
    const reached = deferred(); const resume = deferred()
    const wrapped = { emailToken: client.emailToken, $transaction: async (fn: Parameters<PrismaClient['$transaction']>[0]) => client.$transaction(async tx => {
      let first = true
      const guarded = { emailToken: tx.emailToken, user: { findUnique: tx.user.findUnique.bind(tx.user), updateMany: async (args: Parameters<typeof tx.user.updateMany>[0]) => {
        if (first) { first = false; reached.release(); await resume.promise }
        return tx.user.updateMany(args)
      } } }
      return (fn as (t: typeof tx) => Promise<unknown>)(guarded as unknown as typeof tx)
    }) } as unknown as PrismaClient
    const verification = verifyEmail('synthetic-link', wrapped)
    await reached.promise; await client.user.update({ where: { id: 'synthetic-user' }, data: { status: 'SUSPENDED' } }); resume.release()
    expect((await verification).status).toBe('SUSPENDED')
  })
  it('retains a stream and denies private snippets after DB revocation despite a missing broadcast', async () => {
    const existing = await session(); let handler!: (event: RealtimeEvent) => void
    const hub = new NotificationStreams({ gate: createNotificationBatchGate(client),
      events: async (_channel, callback) => { handler = callback; return () => undefined }, revocations: async () => () => undefined,
    })
    const abort = new AbortController()
    const reader = (await hub.open({ user: { id: 'synthetic-user' }, sessionId: existing.id } as AuthContext, abort.signal)).getReader()
    await reader.read(); handler({ type: 'notification', data: 'allowed synthetic excerpt' })
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('allowed synthetic excerpt')
    await resetTransition(); handler({ type: 'notification', data: 'forbidden synthetic excerpt' })
    await expect(reader.read()).rejects.toThrow('connection ended'); abort.abort()
  })
  it('serializes actual notification enqueue locks ahead of revocation commit', async () => {
    const existing = await session(); const reached = deferred(); const resume = deferred()
    const gate = createNotificationBatchGate({ $transaction: async (fn: Parameters<PrismaClient['$transaction']>[0]) => client.$transaction(async tx => {
      const value = await (fn as (t: typeof tx) => Promise<unknown>)(tx); reached.release(); await resume.promise; return value
    }) } as Pick<PrismaClient, '$transaction'>)
    let authorized = false
    const check = gate('synthetic-user', [existing.id], map => { authorized = map.has(existing.id) })
    await reached.promise; expect(authorized).toBe(true)
    let revoked = false; const revoke = resetTransition().then(() => { revoked = true })
    await new Promise(r => setTimeout(r, 75)); expect(revoked).toBe(false)
    resume.release(); await check; await revoke
    await createNotificationBatchGate(client)('synthetic-user', [existing.id], map => { expect(map.size).toBe(0) })
  })
})
