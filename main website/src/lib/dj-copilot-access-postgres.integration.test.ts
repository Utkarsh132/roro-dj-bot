import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parse } from 'dotenv'
import { Pool } from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma'
import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ sessionRead: vi.fn() }))
vi.mock('@/lib/db', async () => ({ db: { session: { findUnique: mocks.sessionRead } }, Prisma: (await import('@/generated/prisma')).Prisma }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ set: vi.fn() }) }))
vi.mock('@/lib/session-revocation', () => ({ announceSessionRevocation: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ enforceRateLimit: vi.fn() }))
import { __resetEnvForTests } from './env'
import { getWebsiteSession } from './auth'
import { sha256Base64Url } from './crypto'
import { grantKey, readCopilotPolicy, requireCopilotPolicy } from './dj-copilot-access'
import { relayDjRequest, type DJWebsiteAccess } from './dj-bot-proxy'
import { changeCopilotPolicy } from '@/server/services/dj-copilot-policy-admin'
import { resetPassword } from '@/server/services/auth-service'
const optIn = process.env.RORO_BETA_AUTH_PG_TEST === '1'
describe.skipIf(!optIn)('isolated PostgreSQL beta policy and live session authority', () => {
  const schema = `roro_beta_auth_${randomBytes(6).toString('hex')}`
  let admin: Pool; let pool: Pool; let client: PrismaClient
  const identity = { userId: 'beta-owner-a', sessionId: 'beta-session-a' }
  const lookup = () => getWebsiteSession(identity.userId, identity.sessionId)
  async function policy() { requireCopilotPolicy(await readCopilotPolicy(identity.userId, client)) }
  function access(overrides: Partial<DJWebsiteAccess> = {}): DJWebsiteAccess {
    return { authenticate: async () => await lookup() ? identity : null, isActive: async () => Boolean(await lookup()), assertCsrf: async () => {}, assertCopilot: policy, secret: () => 'synthetic-isolated-key-at-least-32-characters', ...overrides }
  }
  const request = (stream = false) => new Request(`http://localhost:3000/api/dj-bot/api/v1/chat${stream ? '/stream' : ''}`, { method: 'POST', headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' }, body: '{}' })
  async function openPolicy() { await changeCopilotPolicy({ action: 'enable', execute: true }, client); await changeCopilotPolicy({ action: 'grant', userId: identity.userId, execute: true }, client) }
  beforeAll(async () => {
    const env = parse(await readFile('.env')); const connectionString = env.DATABASE_URL
    if (!connectionString) throw Error('Explicit local fixture DB required')
    const url = new URL(connectionString)
    if (url.hostname !== '127.0.0.1' || url.port !== '55434' || url.pathname !== '/roro') throw Error('Only verified loopback fixture database allowed')
    admin = new Pool({ connectionString, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`)
    const tables = ['User', 'Session', 'EmailToken', 'FeatureFlag']
    for (const table of tables) await admin.query(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`)
    const columns = await admin.query<{ table: string; column: string; type: string; default_expr: string | null }>(`SELECT c.relname AS table,a.attname AS column,t.typname AS type,pg_get_expr(d.adbin,d.adrelid) AS default_expr FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_type t ON t.oid=a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND t.typtype='e' AND a.attnum>0`, [tables])
    const types = new Set<string>()
    for (const col of columns.rows) {
      if (!types.has(col.type)) {
        const labels = await admin.query<{ enumlabel: string }>(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname=$1 ORDER BY e.enumsortorder`, [col.type])
        await admin.query(`CREATE TYPE "${schema}"."${col.type}" AS ENUM (${labels.rows.map(x => `'${x.enumlabel.replaceAll("'", "''")}'`).join(',')})`); types.add(col.type)
      }
      await admin.query(`ALTER TABLE "${schema}"."${col.table}" ALTER COLUMN "${col.column}" DROP DEFAULT, ALTER COLUMN "${col.column}" TYPE "${schema}"."${col.type}" USING "${col.column}"::text::"${schema}"."${col.type}"`)
      if (col.default_expr) await admin.query(`ALTER TABLE "${schema}"."${col.table}" ALTER COLUMN "${col.column}" SET DEFAULT ${col.default_expr.replace(`::"${col.type}"`, `::"${schema}"."${col.type}"`)}`)
    }
    pool = new Pool({ connectionString, max: 3, options: `-c search_path=${schema}` }); client = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) })
    mocks.sessionRead.mockImplementation(args => client.session.findUnique(args))
  }, 60_000)
  beforeEach(async () => {
    __resetEnvForTests({ NODE_ENV: 'test', RORO_DJ_BETA_MODE: 'true' })
    await client.emailToken.deleteMany({}); await client.session.deleteMany({}); await client.featureFlag.deleteMany({}); await client.user.deleteMany({})
    await client.user.createMany({ data: ['a', 'b'].map(letter => ({ id: `beta-owner-${letter}`, email: `synthetic-beta-${letter}@invalid`, emailNormalized: `synthetic-beta-${letter}@invalid`, handle: `syntheticbeta${letter}`, handleDisplay: 'Same display name', handleConfusable: `syntheticbeta${letter}`, displayName: 'Synthetic beta', passwordHash: 'synthetic-not-a-login', status: 'ACTIVE', emailVerifiedAt: new Date() })) })
    await client.session.create({ data: { id: identity.sessionId, userId: identity.userId, tokenHash: 'synthetic-token-a', csrfSecret: 'synthetic-csrf', expiresAt: new Date(Date.now() + 60_000) } })
  })
  afterAll(async () => { await client?.$disconnect(); await pool?.end(); if (admin) { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end() } })
  it('fails beta closed without global/membership state while leaving website sessions intact', async () => {
    const before = await lookup(); expect(before).not.toBeNull()
    expect(await readCopilotPolicy(identity.userId, client)).toEqual({ enabled: false, beta_required: true, approved: false })
    await changeCopilotPolicy({ action: 'enable', execute: true }, client)
    expect((await readCopilotPolicy(identity.userId, client)).approved).toBe(false); expect(await lookup()).toEqual(before)
  })
  it('grants exact existing IDs without creating/altering accounts; review writes nothing', async () => {
    const before = await client.user.findMany({ orderBy: { id: 'asc' } })
    expect((await changeCopilotPolicy({ action: 'grant', userId: identity.userId }, client)).executed).toBe(false)
    expect(await client.featureFlag.count()).toBe(0); await openPolicy()
    expect((await readCopilotPolicy(identity.userId, client)).approved).toBe(true)
    expect((await readCopilotPolicy('beta-owner-b', client)).approved).toBe(false)
    expect(await client.user.findMany({ orderBy: { id: 'asc' } })).toEqual(before)
    await expect(changeCopilotPolicy({ action: 'grant', userId: 'missing-existing-id', execute: true }, client)).rejects.toThrow('not found')
    await expect(changeCopilotPolicy({ action: 'grant', userId: 'synthetic-beta-b@invalid', execute: true }, client)).rejects.toThrow('immutable')
    expect(await client.user.count()).toBe(2)
  })
  it('refuses inactive approval while allowing withdrawal of an old grant', async () => {
    await openPolicy(); await client.user.update({ where: { id: identity.userId }, data: { status: 'SUSPENDED' } })
    await expect(changeCopilotPolicy({ action: 'grant', userId: identity.userId, execute: true }, client)).rejects.toThrow('active, verified')
    await changeCopilotPolicy({ action: 'withdraw', userId: identity.userId, execute: true }, client)
    expect((await readCopilotPolicy(identity.userId, client)).approved).toBe(false); expect(await lookup()).toBeNull()
  })
  it.each(['withdraw', 'disable'] as const)('aborts DB-authorized active streaming on %s without false logout', async action => {
    await openPolicy(); const before = await lookup(); let signal: AbortSignal | null | undefined
    const upstream = vi.fn(async (_url: URL | RequestInfo, options?: RequestInit) => { signal = options?.signal; return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('{"type":"status","stage":"generation"}\n')); signal?.addEventListener('abort', () => controller.error(Error('test interrupted')), { once: true }) } })) })
    const response = await relayDjRequest(request(true), ['api', 'v1', 'chat', 'stream'], upstream, access()); const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('generation')
    await changeCopilotPolicy({ action, userId: action === 'withdraw' ? identity.userId : undefined, execute: true }, client)
    const timer = setTimeout(() => { void reader.cancel() }, 4000); const event = await reader.read(); clearTimeout(timer)
    expect(signal?.aborted).toBe(true); expect(JSON.parse(new TextDecoder().decode(event.value))).toMatchObject({ type: 'error', code: action === 'withdraw' ? 'beta_not_approved' : 'copilot_disabled' })
    expect((await reader.read()).done).toBe(true); expect(await lookup()).toEqual(before)
  })
  it.each(['SUSPENDED', 'DEACTIVATED', 'expiry', 'revoked'] as const)('rejects %s despite retained membership', async state => {
    await openPolicy()
    if (state === 'SUSPENDED' || state === 'DEACTIVATED') await client.user.update({ where: { id: identity.userId }, data: { status: state } })
    else await client.session.update({ where: { id: identity.sessionId }, data: state === 'expiry' ? { expiresAt: new Date(Date.now() - 1000) } : { revokedAt: new Date() } })
    expect(await lookup()).toBeNull(); const upstream = vi.fn(); const response = await relayDjRequest(request(), ['api', 'v1', 'chat'], upstream, access())
    expect(response.status).toBe(401); expect(upstream).not.toHaveBeenCalled()
  })
  it('actual atomic reset consumes token and revokes access while retaining membership', async () => {
    await openPolicy(); const token = 'synthetic-reset-beta-test'; await client.emailToken.create({ data: { userId: identity.userId, purpose: 'PASSWORD_RESET', tokenHash: sha256Base64Url(token), expiresAt: new Date(Date.now() + 60_000) } })
    await resetPassword({ token, newPassword: 'synthetic-recovery-password-14' }, client)
    expect(await lookup()).toBeNull(); expect((await readCopilotPolicy(identity.userId, client)).approved).toBe(true)
    expect((await client.emailToken.findFirstOrThrow()).consumedAt).not.toBeNull(); expect((await client.session.findUniqueOrThrow({ where: { id: identity.sessionId } })).revokedAt).not.toBeNull()
    expect((await client.user.findUniqueOrThrow({ where: { id: identity.userId } })).passwordHash).toMatch(/^scrypt\$/)
    await expect(resetPassword({ token, newPassword: 'another-synthetic-password-14' }, client)).rejects.toThrow()
  })
  it('fails protected on real transaction-local SQL timeout and recovers without revocation', async () => {
    await openPolicy(); const before = await lookup(); const upstream = vi.fn()
    const unavailable = access({ assertCopilot: async () => { await client.$transaction(async tx => { await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '10ms'"); await tx.$queryRawUnsafe('SELECT pg_sleep(0.05)') }) } })
    const response = await relayDjRequest(request(), ['api', 'v1', 'chat'], upstream, unavailable)
    expect(response.status).toBe(503); expect((await response.json()).code).toBe('auth_unavailable'); expect(upstream).not.toHaveBeenCalled()
    expect(await lookup()).toEqual(before); await policy()
  })
  it('independent disable outside beta leaves normal website authority available', async () => {
    __resetEnvForTests({ NODE_ENV: 'test' }); const before = await lookup(); await changeCopilotPolicy({ action: 'disable', execute: true }, client)
    expect((await readCopilotPolicy(identity.userId, client)).enabled).toBe(false); expect(await lookup()).toEqual(before)
    expect(await client.featureFlag.findUnique({ where: { key: grantKey(identity.userId) } })).toBeNull()
  })
})
