import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Pool } from 'pg'
import { parse } from 'dotenv'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma'
import type { AuthContext } from '@/lib/auth'
import type { DbClient } from '@/lib/db'
import { LocalStorageDriver } from '@/lib/storage/local-driver'
import type { StorageDriver } from '@/lib/storage/types'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', async () => ({ db: {}, Prisma: (await import('@/generated/prisma')).Prisma }))
vi.mock('./search-service', () => ({ indexEntity: vi.fn() }))
vi.mock('./email-service', () => ({ sendTemplatedEmail: vi.fn() }))
vi.mock('@/lib/badges', () => ({ syncBadges: vi.fn() }))
vi.mock('@/lib/session-revocation', () => ({ announceSessionRevocation: vi.fn() }))
import { cancelUploadReservation, cleanupUploadReservations, completeUploadReservation, createUploadReservation, getUploadStatus,
  putUploadPart, RESUMABLE_UPLOAD_LIMITS, scheduleUploadCleanup } from './resumable-upload-service'
import { DatabaseQueue } from '@/lib/queue/db-queue'

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
function body(bytes: Buffer, signal?: AbortSignal) {
  let offset = 0
  return new Request('http://localhost/synthetic-upload', { method: 'PUT', signal,
    body: new ReadableStream<Uint8Array>({ pull(c) { if (offset === bytes.length) { c.close(); return }; const end = Math.min(bytes.length, offset + 65_536); c.enqueue(bytes.subarray(offset, end)); offset = end } }, { highWaterMark: 0 }), duplex: 'half' } as RequestInit)
}
function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r }); return { promise, release } }
const enabled = process.env.RORO_UPLOAD_PG_TEST === '1'

describe.skipIf(!enabled)('isolated PostgreSQL resumable upload workflows and outages', () => {
  const schema = `roro_upload_${randomBytes(6).toString('hex')}`
  let admin: Pool; let pool: Pool; let client: PrismaClient; let storage: LocalStorageDriver; let scratch: string
  let a: AuthContext; let b: AuthContext
  const bytes = Buffer.alloc(RESUMABLE_UPLOAD_LIMITS.chunkSize + 65_536, 7)
  bytes.write('RIFF'); bytes.write('WAVE', 8)
  const input = () => ({ purpose: 'AUDIO_MASTER' as const, visibility: 'PRIVATE' as const, filename: 'synthetic-resume.wav', byteSize: bytes.length, sha256: hash(bytes) })
  beforeAll(async () => {
    const env = parse(await readFile('.env'))
    const connectionString = env.DATABASE_URL
    if (!connectionString || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname)) throw new Error('This opt-in test requires a separate local PostgreSQL service.')
    admin = new Pool({ connectionString, max: 1 }); await admin.query(`CREATE SCHEMA "${schema}"`)
    for (const type of ['UserRole', 'StaffRole', 'AccountStatus', 'AssetPurpose', 'AssetVisibility', 'AssetStatus', 'JobStatus']) {
      const labels = await admin.query<{ enumlabel: string }>('SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=\'public\' AND t.typname=$1 ORDER BY e.enumsortorder', [type])
      await admin.query(`CREATE TYPE "${schema}"."${type}" AS ENUM (${labels.rows.map(r => `'${r.enumlabel.replaceAll("'", "''")}'`).join(',')})`)
    }
    for (const table of ['User', 'Session', 'Asset', 'UploadReservation', 'UploadPart', 'JobRecord']) await admin.query(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`)
    for (const [table, column, type, defaultValue] of [
      ['User', 'role', 'UserRole', 'ARTIST'], ['User', 'staffRole', 'StaffRole', null], ['User', 'status', 'AccountStatus', 'PENDING_VERIFICATION'],
      ['Asset', 'purpose', 'AssetPurpose', null], ['Asset', 'visibility', 'AssetVisibility', 'PRIVATE'], ['Asset', 'status', 'AssetStatus', 'UPLOADING'],
      ['UploadReservation', 'purpose', 'AssetPurpose', null], ['UploadReservation', 'visibility', 'AssetVisibility', null],
      ['JobRecord', 'status', 'JobStatus', 'PENDING'],
    ]) {
      await admin.query(`ALTER TABLE "${schema}"."${table}" ALTER COLUMN "${column}" DROP DEFAULT`)
      await admin.query(`ALTER TABLE "${schema}"."${table}" ALTER COLUMN "${column}" TYPE "${schema}"."${type}" USING "${column}"::text::"${schema}"."${type}"`)
      if (defaultValue) await admin.query(`ALTER TABLE "${schema}"."${table}" ALTER COLUMN "${column}" SET DEFAULT '${defaultValue}'`)
    }
    pool = new Pool({ connectionString, max: 6, options: `-c search_path=${schema}` })
    client = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) })
    await assertIsolatedScope()
    scratch = await mkdtemp(path.join(os.tmpdir(), 'roro-resumable-test-'))
    storage = new LocalStorageDriver({ root: scratch, bucket: 'synthetic-only', baseUrl: 'http://localhost' })
  })
  afterAll(async () => {
    await client?.$disconnect(); await pool?.end()
    if (admin) { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end() }
    if (scratch) await rm(scratch, { recursive: true, force: true })
  })
  beforeEach(async () => {
    vi.clearAllMocks()
    await assertIsolatedScope()
    await client.jobRecord.deleteMany(); await client.uploadPart.deleteMany(); await client.uploadReservation.deleteMany(); await client.asset.deleteMany(); await client.session.deleteMany(); await client.user.deleteMany()
    await rm(path.join(scratch, 'synthetic-only'), { recursive: true, force: true })
    async function account(id: string): Promise<AuthContext> {
      const user = await client.user.create({ data: { id, email: `${id}@test.invalid`, emailNormalized: `${id}@test.invalid`, passwordHash: 'synthetic-only', handle: id, handleDisplay: id, handleConfusable: id, displayName: id, status: 'ACTIVE' } })
      const session = await client.session.create({ data: { userId: id, tokenHash: randomBytes(24).toString('hex'), csrfSecret: 'synthetic-only', expiresAt: new Date(Date.now() + 3_600_000) } })
      return { user, sessionId: session.id }
    }
    a = await account('synthetic-a'); b = await account('synthetic-b')
  })
  async function assertIsolatedScope() {
    if (!/^roro_upload_[0-9a-f]{12}$/.test(schema)) throw new Error('Invalid isolated upload schema.')
    const direct = await client.$queryRaw<Array<{ scope: string }>>`SELECT current_schema() AS scope`
    if (direct[0]?.scope !== schema) throw new Error('Upload fixture refused a non-isolated root client.')
    await client.$transaction(async tx => {
      const transaction = await tx.$queryRaw<Array<{ scope: string }>>`SELECT current_schema() AS scope`
      if (transaction[0]?.scope !== schema) throw new Error('Upload fixture refused a non-isolated transaction.')
    })
  }
  async function part(id: string, number: number, owner = a, driver: StorageDriver = storage, db: DbClient = client) {
    const offset = number * RESUMABLE_UPLOAD_LIMITS.chunkSize; const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + RESUMABLE_UPLOAD_LIMITS.chunkSize))
    return putUploadPart(owner, id, number, body(chunk), { offset, byteSize: chunk.length, sha256: hash(chunk) }, db, driver)
  }
  async function ready() { const r = await createUploadReservation(a, input(), client, storage); await part(r.id, 0); await part(r.id, 1); return r }
  it('reads proxied route requests without cloning their native private state', async () => {
    const r = await createUploadReservation(a, input(), client, storage)
    const chunk = bytes.subarray(0, RESUMABLE_UPLOAD_LIMITS.chunkSize)
    const request = new Proxy(body(chunk), { get(target, key) { return Reflect.get(target, key, target) } })
    expect(() => new Request(request)).toThrow()
    const result = await putUploadPart(a, r.id, 0, request, { offset: 0, byteSize: chunk.length, sha256: hash(chunk) }, client, storage)
    expect(result.completedParts).toEqual([0])
    expect(await storage.get((await client.uploadPart.findFirstOrThrow()).storageKey)).toEqual(chunk)
  })
  it('resumes by exact file identity across a new session; complete lost-response retries return one private asset', async () => {
    const reserved = await createUploadReservation(a, input(), client, storage); await part(reserved.id, 0)
    expect((await getUploadStatus(a, reserved.id, client)).completedParts).toEqual([0])
    const session = await client.session.create({ data: { userId: a.user.id, tokenHash: randomBytes(24).toString('hex'), csrfSecret: 'synthetic', expiresAt: new Date(Date.now() + 3_600_000) } })
    const resumed = { ...a, sessionId: session.id }
    expect((await createUploadReservation(resumed, input(), client, storage)).id).toBe(reserved.id)
    await part(reserved.id, 1, resumed)
    const complete = await completeUploadReservation(resumed, reserved.id, new AbortController().signal, client, storage)
    const retry = await completeUploadReservation(resumed, reserved.id, new AbortController().signal, client, storage)
    expect(retry.asset.id).toBe(complete.asset.id); expect(complete.asset).toMatchObject({ status: 'READY', visibility: 'PRIVATE', ownerId: a.user.id, sha256: hash(bytes) })
    expect(await client.asset.count()).toBe(1); expect(await storage.get(complete.asset.storageKey)).toEqual(bytes)
    const duplicate = await createUploadReservation(resumed, input(), client, storage)
    expect(duplicate.asset?.id).toBe(complete.asset.id); expect(duplicate).not.toHaveProperty('storageKey'); expect(duplicate.asset).not.toHaveProperty('storageKey')
  })
  it('denies foreign reads/writes/cancellation and rejects wrong offsets, sizes, and conflicting completed chunks', async () => {
    const r = await createUploadReservation(a, input(), client, storage)
    await expect(getUploadStatus(b, r.id, client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(part(r.id, 0, b)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(cancelUploadReservation(b, r.id, client)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(putUploadPart(a, r.id, 0, body(bytes), { offset: 1, byteSize: bytes.length, sha256: hash(bytes) }, client, storage)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await part(r.id, 0)
    expect((await part(r.id, 0)).completedParts).toEqual([0])
    await expect(putUploadPart(a, r.id, 0, body(bytes.subarray(0, RESUMABLE_UPLOAD_LIMITS.chunkSize)), { offset: 0, byteSize: RESUMABLE_UPLOAD_LIMITS.chunkSize, sha256: 'a'.repeat(64) }, client, storage)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).ownedKeys).toHaveLength(1)
  })
  it.each(['revoked', 'expired', 'suspended'])('refuses every private operation after %s authority', async cause => {
    const r = await createUploadReservation(a, input(), client, storage)
    if (cause === 'revoked') await client.session.update({ where: { id: a.sessionId }, data: { revokedAt: new Date() } })
    if (cause === 'expired') await client.session.update({ where: { id: a.sessionId }, data: { expiresAt: new Date(Date.now() - 1) } })
    if (cause === 'suspended') await client.user.update({ where: { id: a.user.id }, data: { status: 'SUSPENDED' } })
    await expect(getUploadStatus(a, r.id, client)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    await expect(part(r.id, 0)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    await expect(completeUploadReservation(a, r.id, new AbortController().signal, client, storage)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  })
  it('checks fresh logout authority after part storage and after final assembly', async () => {
    const r = await createUploadReservation(a, input(), client, storage)
    const base = storage.putStream.bind(storage)
    const wrapped = Object.create(storage) as StorageDriver
    wrapped.putStream = async (...args) => { const result = await base(...args); await client.session.update({ where: { id: a.sessionId }, data: { revokedAt: new Date() } }); return result }
    await expect(part(r.id, 0, a, wrapped)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    expect((await client.uploadPart.findFirstOrThrow()).state).toBe('WRITING'); expect(await client.asset.count()).toBe(0)
    await client.session.update({ where: { id: a.sessionId }, data: { revokedAt: null } }); await part(r.id, 0); await part(r.id, 1)
    await expect(completeUploadReservation(a, r.id, new AbortController().signal, client, wrapped)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    expect(await client.asset.count()).toBe(0)
  })
  it('serializes part writers and competing finalizers using real database leases', async () => {
    const r = await createUploadReservation(a, input(), client, storage); const reached = barrier(); const proceed = barrier()
    const wrapped = Object.create(storage) as StorageDriver; const base = storage.putStream.bind(storage)
    wrapped.putStream = async (...args) => { reached.release(); await proceed.promise; return base(...args) }
    const writing = part(r.id, 0, a, wrapped); await reached.promise
    await expect(part(r.id, 1)).rejects.toMatchObject({ code: 'CONFLICT' }); proceed.release(); await writing; await part(r.id, 1)
    const first = barrier(); const finish = barrier()
    wrapped.putStream = async (...args) => { first.release(); await finish.promise; return base(...args) }
    const finalizing = completeUploadReservation(a, r.id, new AbortController().signal, client, wrapped); await first.promise
    await expect(completeUploadReservation(a, r.id, new AbortController().signal, client, storage)).rejects.toMatchObject({ code: 'CONFLICT' })
    finish.release(); await finalizing; expect(await client.asset.count()).toBe(1)
  })
  it('retains acknowledged READY parts and assets after a lost database commit response', async () => {
    const r = await createUploadReservation(a, input(), client, storage)
    let failPart = true; let failComplete = true
    const wrapped = { uploadReservation: client.uploadReservation, $transaction: (async (fn: (tx: DbClient) => Promise<unknown>) => {
      const result = await client.$transaction(fn)
      if (failPart && result && typeof result === 'object' && 'completedParts' in result && (result.completedParts as number[]).includes(0)) { failPart = false; throw new Error('synthetic lost part acknowledgement') }
      if (failComplete && result && typeof result === 'object' && 'asset' in result && 'upload' in result) { failComplete = false; throw new Error('synthetic lost complete acknowledgement') }
      return result
    }) as PrismaClient['$transaction'] } as unknown as PrismaClient
    await expect(part(r.id, 0, a, storage, wrapped)).rejects.toThrow('lost part acknowledgement')
    expect((await part(r.id, 0)).completedParts).toEqual([0]); await part(r.id, 1)
    await expect(completeUploadReservation(a, r.id, new AbortController().signal, wrapped, storage)).rejects.toThrow('lost complete acknowledgement')
    const accepted = await completeUploadReservation(a, r.id, new AbortController().signal, client, storage)
    expect(await client.asset.count()).toBe(1); expect(await storage.get(accepted.asset.storageKey)).toEqual(bytes)
  })
  it('marks missing/corrupt parts for bounded resend and recovers without exposing or replacing accepted media', async () => {
    const r = await ready(); const p = await client.uploadPart.findFirstOrThrow({ where: { uploadId: r.id, number: 1 } })
    await storage.put(p.storageKey, Buffer.alloc(p.byteSize, 2))
    await expect(completeUploadReservation(a, r.id, new AbortController().signal, client, storage)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect((await getUploadStatus(a, r.id, client)).completedParts).toEqual([0]); await part(r.id, 1)
    const accepted = await completeUploadReservation(a, r.id, new AbortController().signal, client, storage)
    expect(await storage.get(accepted.asset.storageKey)).toEqual(bytes)
    const before = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    expect(before.ownedKeys.length).toBe(5)
    await cleanupUploadReservations({}, client, storage, new Date(Date.now() + 48 * 60_000))
    expect(await storage.exists(accepted.asset.storageKey)).toBe(true)
    for (const key of before.ownedKeys.filter(k => k !== accepted.asset.storageKey)) expect(await storage.exists(key)).toBe(false)
  })
  it('cancellation and expiry clean exact owned scratch keys only, leaving legacy/private files untouched', async () => {
    await storage.put('legacy/private-original.wav', Buffer.from('original-preserved'))
    const r = await createUploadReservation(a, input(), client, storage); await part(r.id, 0)
    const before = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    await cancelUploadReservation(a, r.id, client)
    await expect(part(r.id, 1)).rejects.toMatchObject({ code: 'CONFLICT' })
    await cleanupUploadReservations({}, client, storage)
    for (const key of before.ownedKeys) expect(await storage.exists(key)).toBe(false)
    expect(await storage.get('legacy/private-original.wav')).toEqual(Buffer.from('original-preserved'))
    const expired = await createUploadReservation(a, input(), client, storage)
    await client.uploadReservation.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1) } })
    await expect(part(expired.id, 0)).rejects.toMatchObject({ code: 'GONE' })
    expect((await cleanupUploadReservations({}, client, storage)).cleaned).toBe(1)
  })
  it('allows outage retry and refuses cleanup while an active lease owns scratch bytes', async () => {
    const r = await createUploadReservation(a, input(), client, storage)
    const wrapped = Object.create(storage) as StorageDriver; wrapped.putStream = async () => { throw new Error('synthetic storage outage') }
    await expect(part(r.id, 0, a, wrapped)).rejects.toThrow('storage outage')
    expect((await getUploadStatus(a, r.id, client)).completedParts).toEqual([]); await part(r.id, 0)
    const row = await client.uploadReservation.update({ where: { id: r.id }, data: { state: 'CANCELLED', leaseToken: 'active', leaseExpiresAt: new Date(Date.now() + 3_600_000) } })
    expect((await cleanupUploadReservations({}, client, storage)).inspected).toBe(0)
    expect(await storage.exists(row.ownedKeys.at(-1)!)).toBe(true)
    await client.uploadReservation.update({ where: { id: r.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } })
    await cleanupUploadReservations({}, client, storage)
    expect(await storage.exists(row.ownedKeys.at(-1)!)).toBe(false)
  })
  it('enforces owner and global byte reservations while identical requests remain idempotent', async () => {
    const first = await createUploadReservation(a, input(), client, storage)
    expect((await createUploadReservation(a, input(), client, storage)).id).toBe(first.id)
    await createUploadReservation(a, { ...input(), filename: 'second.wav' }, client, storage)
    await expect(createUploadReservation(a, { ...input(), filename: 'third.wav' }, client, storage)).rejects.toMatchObject({ code: 'CONFLICT' })
    await client.uploadReservation.updateMany({ data: { byteSize: 2 * 1024 * 1024 * 1024 - 1 } })
    await expect(createUploadReservation(b, input(), client, storage)).rejects.toMatchObject({ code: 'CAPACITY_EXCEEDED' })
    await expect(createUploadReservation(b, { ...input(), sha256: 'not-a-digest' }, client, storage)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })
  it('caps cumulative uncertain attempt bytes, finalization retries and never sweeps legacy bytes', async () => {
    const r = await ready()
    const row = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    await client.uploadReservation.update({ where: { id: r.id }, data: { ownedKeys: [...row.ownedKeys, ...Array.from({ length: 4 }, (_, n) => `synthetic/attempt-${n}.complete`)] } })
    await expect(completeUploadReservation(a, r.id, new AbortController().signal, client, storage)).rejects.toMatchObject({ code: 'CONFLICT' })
    const other = await createUploadReservation(b, input(), client, storage)
    await client.uploadReservation.update({ where: { id: r.id }, data: { ownedKeys: Array.from({ length: 1024 }, (_, n) => `synthetic/attempt-${n}.part`) } })
    await expect(part(other.id, 0, b)).rejects.toMatchObject({ code: 'CAPACITY_EXCEEDED' })
    expect(await client.asset.count()).toBe(0)
  })
  it('durably schedules scoped cleanup, survives duplicate scheduling and executes the stored workflow', async () => {
    expect(await scheduleUploadCleanup(client, new Date(), storage)).toBe(false)
    const r = await createUploadReservation(a, input(), client, storage); await part(r.id, 0); await cancelUploadReservation(a, r.id, client)
    const row = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } }); const now = new Date()
    expect(await scheduleUploadCleanup(client, now, storage)).toBe(true); expect(await scheduleUploadCleanup(client, now, storage)).toBe(true)
    expect(await client.jobRecord.count()).toBe(1)
    const runner = await new DatabaseQueue({ client, now: () => now }).process({ 'files.cleanup': async payload => {
      expect(payload.resumableOnly).toBe(true); await cleanupUploadReservations({}, client, storage, now)
    } }, { pollIntervalMs: 10, concurrency: 1, queues: ['default'] })
    const until = Date.now() + 5_000
    while (Date.now() < until && (await client.jobRecord.findFirstOrThrow()).status !== 'SUCCEEDED') await new Promise(r => setTimeout(r, 20))
    await runner.stop()
    expect((await client.jobRecord.findFirstOrThrow()).status).toBe('SUCCEEDED')
    expect((await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).cleanedAt).not.toBeNull()
    for (const key of row.ownedKeys) expect(await storage.exists(key)).toBe(false)
  })
  it('reclaims acknowledged keys once while unknown-only tombstones retain quota without repeated jobs', async () => {
    const r = await createUploadReservation(a, input(), client, storage); await part(r.id, 0)
    const before = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    const unknown = `upload-reservations/${a.user.id}/${r.id}/synthetic-unknown.part`
    await storage.put(unknown, Buffer.from('unknown-writer-must-remain'))
    await client.uploadReservation.update({ where: { id: r.id }, data: { ownedKeys: { push: unknown } } })
    await cancelUploadReservation(a, r.id, client)
    expect(await scheduleUploadCleanup(client, new Date(), storage)).toBe(true)
    const deleting = vi.spyOn(storage, 'delete')
    expect((await cleanupUploadReservations({}, client, storage)).cleaned).toBe(0)
    const row = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    expect(row).toMatchObject({ state: 'EXPIRED', ownedKeys: [unknown], settledKeys: [], cleanedAt: null })
    expect(await storage.exists(before.ownedKeys[0])).toBe(false)
    expect(await storage.get(unknown)).toEqual(Buffer.from('unknown-writer-must-remain'))
    for (let minute = 1; minute <= 3; minute++) {
      expect(await scheduleUploadCleanup(client, new Date(Date.now() + minute * 60_000), storage)).toBe(false)
      expect((await cleanupUploadReservations({}, client, storage)).inspected).toBe(0)
    }
    expect(deleting).toHaveBeenCalledTimes(1); expect(await client.jobRecord.count()).toBe(1)
    deleting.mockRestore()
  })
  it('filters unknown tombstones before the batch limit and ignores other storage buckets', async () => {
    const oldest = new Date(Date.now() - 3_600_000)
    await client.uploadReservation.createMany({ data: Array.from({ length: 30 }, (_, number) => ({
      ownerId: a.user.id, purpose: 'AUDIO_MASTER' as const, visibility: 'PRIVATE' as const,
      originalName: `unknown-${number}.wav`, byteSize: bytes.length, sha256: hash(bytes), chunkSize: RESUMABLE_UPLOAD_LIMITS.chunkSize,
      storageBucket: storage.bucket, state: 'EXPIRED', expiresAt: oldest, updatedAt: oldest,
      ownedKeys: [`synthetic-unknown-${number}.part`],
    })) })
    const r = await createUploadReservation(b, input(), client, storage); await part(r.id, 0, b); await cancelUploadReservation(b, r.id, client)
    expect((await cleanupUploadReservations({ limit: 1 }, client, storage)).cleaned).toBe(1)
    expect((await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).cleanedAt).not.toBeNull()
    expect(await client.uploadReservation.count({ where: { cleanedAt: null } })).toBe(30)
    expect(await scheduleUploadCleanup(client, new Date(), storage)).toBe(false)
    await client.uploadReservation.create({ data: { ownerId: b.user.id, purpose: 'AUDIO_MASTER', visibility: 'PRIVATE',
      originalName: 'other-bucket.wav', byteSize: bytes.length, sha256: hash(bytes), storageBucket: 'different-private-bucket',
      state: 'EXPIRED', expiresAt: oldest } })
    expect(await scheduleUploadCleanup(client, new Date(), storage)).toBe(false)
  })
  it.each(['before commit', 'after commit'] as const)('recovers a lost pruning acknowledgement %s without discarding unknown ledger', async mode => {
    const r = await createUploadReservation(a, input(), client, storage); await part(r.id, 0)
    const key = (await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).ownedKeys[0]
    const unknown = 'synthetic-pending-writer.part'
    await client.uploadReservation.update({ where: { id: r.id }, data: { state: 'CANCELLED', ownedKeys: { push: unknown } } })
    let failed = false
    const wrapped = new Proxy(client, { get(target, property) {
      if (property === '$executeRaw') return async (...args: Parameters<PrismaClient['$executeRaw']>) => {
        if (!failed && String((args[0] as { text?: string }).text).includes('array_remove')) {
          failed = true
          if (mode === 'after commit') await target.$executeRaw(...args)
          throw new Error('synthetic lost pruning acknowledgement')
        }
        return target.$executeRaw(...args)
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    await expect(cleanupUploadReservations({}, wrapped, storage)).rejects.toThrow('lost pruning acknowledgement')
    expect(await storage.exists(key)).toBe(false)
    const uncertain = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    expect(uncertain.ownedKeys).toContain(unknown); expect(uncertain.cleanedAt).toBeNull()
    expect(uncertain.ownedKeys.includes(key)).toBe(mode === 'before commit')
    await cleanupUploadReservations({}, client, storage)
    expect((await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).ownedKeys).toEqual([unknown])
    expect(await scheduleUploadCleanup(client, new Date(), storage)).toBe(false)
  })
  it('fences an expired finalizer and defers its uncertain key without deleting the accepted retry', async () => {
    const r = await ready(); const reached = barrier(); const resume = barrier(); const wrapped = Object.create(storage) as StorageDriver
    const base = storage.putStream.bind(storage)
    wrapped.putStream = async (...args) => { const result = await base(...args); reached.release(); await resume.promise; return result }
    const abandoned = completeUploadReservation(a, r.id, new AbortController().signal, client, wrapped)
    const rejected = expect(abandoned).rejects.toMatchObject({ code: 'CONFLICT' })
    await reached.promise
    const stale = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } }); const staleKey = stale.finalStorageKey!
    await client.uploadReservation.update({ where: { id: r.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } })
    const accepted = await completeUploadReservation(a, r.id, new AbortController().signal, client, storage)
    expect(accepted.asset.storageKey).not.toBe(staleKey)
    expect((await cleanupUploadReservations({}, client, storage)).cleaned).toBe(0)
    expect(await storage.exists(staleKey)).toBe(true); expect(await storage.get(accepted.asset.storageKey)).toEqual(bytes)
    resume.release(); await rejected
    expect((await cleanupUploadReservations({}, client, storage, new Date(Date.now() + 48 * 60_000))).cleaned).toBe(1)
    expect(await storage.exists(staleKey)).toBe(false); expect(await storage.get(accepted.asset.storageKey)).toEqual(bytes)
    expect(await client.asset.count()).toBe(1)
  })
  it('never treats deadline passage as settlement while a native/remote write is still pending', async () => {
    const r = await ready(); const reached = barrier(); const publish = barrier(); const wrapped = Object.create(storage) as StorageDriver
    Object.defineProperty(wrapped, 'name', { value: 's3' })
    wrapped.putStream = async (key, stream, options) => {
      // Synthetic transport fixture models an in-flight external writer. The
      // application assembly/storage paths remain bounded and do not buffer.
      const chunks: Uint8Array[] = []; const reader = stream.getReader()
      for (;;) { const item = await reader.read(); if (item.done) break; chunks.push(item.value) }
      reader.releaseLock(); reached.release(); await publish.promise
      return storage.put(key, Buffer.concat(chunks), options)
    }
    const old = completeUploadReservation(a, r.id, new AbortController().signal, client, wrapped)
    const rejected = expect(old).rejects.toMatchObject({ code: 'CONFLICT' }); await reached.promise
    const stale = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } }); const key = stale.finalStorageKey!
    await client.uploadReservation.update({ where: { id: r.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } })
    const accepted = await completeUploadReservation(a, r.id, new AbortController().signal, client, storage)
    const future = new Date(Date.now() + 48 * 60_000)
    expect((await cleanupUploadReservations({}, client, storage, future)).cleaned).toBe(0)
    expect((await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).settledKeys).not.toContain(key)
    expect((await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).cleanedAt).toBeNull()
    expect(await scheduleUploadCleanup(client, future, storage)).toBe(false)
    publish.release(); await rejected
    expect(await storage.exists(key)).toBe(true)
    expect((await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })).settledKeys).toContain(key)
    expect(await scheduleUploadCleanup(client, future, storage)).toBe(true)
    expect((await cleanupUploadReservations({}, client, storage, future)).cleaned).toBe(1)
    expect(await storage.exists(key)).toBe(false); expect(await storage.get(accepted.asset.storageKey)).toEqual(bytes)
  })
  it('keeps remote failed/aborted writer outcomes unknown for operator reconciliation', async () => {
    const r = await createUploadReservation(a, input(), client, storage); const wrapped = Object.create(storage) as StorageDriver
    Object.defineProperty(wrapped, 'name', { value: 's3' }); wrapped.putStream = async () => { throw new Error('synthetic remote acknowledgement unavailable') }
    await expect(part(r.id, 0, a, wrapped)).rejects.toThrow('remote acknowledgement unavailable')
    await cancelUploadReservation(a, r.id, client)
    const before = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    expect(before.settledKeys).toEqual([])
    expect((await cleanupUploadReservations({}, client, storage, new Date(Date.now() + 2 * 24 * 60 * 60_000))).cleaned).toBe(0)
    const after = await client.uploadReservation.findUniqueOrThrow({ where: { id: r.id } })
    expect(after.cleanedAt).toBeNull(); expect(after.ownedKeys).toEqual(before.ownedKeys)
    expect(await scheduleUploadCleanup(client, new Date(Date.now() + 2 * 24 * 60 * 60_000), storage)).toBe(false)
    expect(await client.jobRecord.count()).toBe(0)
  })
  it('does not accept truncated, bad-hash, cancelled or wrong-whole-file bytes', async () => {
    const r = await createUploadReservation(a, input(), client, storage); const chunk = bytes.subarray(0, RESUMABLE_UPLOAD_LIMITS.chunkSize)
    await expect(putUploadPart(a, r.id, 0, body(chunk.subarray(0, 65_536)), { offset: 0, byteSize: chunk.length, sha256: hash(chunk) }, client, storage)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(putUploadPart(a, r.id, 0, body(chunk), { offset: 0, byteSize: chunk.length, sha256: 'f'.repeat(64) }, client, storage)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    const cancelled = new AbortController(); cancelled.abort()
    await expect(putUploadPart(a, r.id, 0, body(chunk, cancelled.signal), { offset: 0, byteSize: chunk.length, sha256: hash(chunk) }, client, storage)).rejects.toMatchObject({ name: 'AbortError' })
    await cancelUploadReservation(a, r.id, client)
    const wrong = await createUploadReservation(a, { ...input(), sha256: 'b'.repeat(64) }, client, storage); await part(wrong.id, 0); await part(wrong.id, 1)
    await expect(completeUploadReservation(a, wrong.id, new AbortController().signal, client, storage)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect((await getUploadStatus(a, wrong.id, client)).state).toBe('CANCELLED'); expect(await client.asset.count()).toBe(0)
  })
})
