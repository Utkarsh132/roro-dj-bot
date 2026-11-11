import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parse } from 'dotenv'
import { Pool } from 'pg'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@/generated/prisma'
import type { DbClient } from '@/lib/db'
import type { SessionUser } from '@/lib/auth'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createPayoutForPeriod, markPayoutPaid } from './payout-service'
import { instructPayoutForDistribution } from './publishing-service'

const optIn = process.env.RORO_PAYOUT_PG_TEST === '1'
const actor = { id: 'synthetic-finance', staffRole: 'ADMIN' } as SessionUser
const start = new Date('2026-07-01T00:00:00Z')
const end = new Date('2026-10-01T00:00:00Z')
function deferred() { let release!: () => void; const promise = new Promise<void>(r => { release = r }); return { promise, release } }
const quote = (s: string) => `"${s.replaceAll('"', '""')}"`

describe.skipIf(!optIn)('isolated PostgreSQL payout concurrency and rollback', () => {
  const schema = `roro_payout_audit_${randomBytes(6).toString('hex')}`
  let admin: Pool
  let pool: Pool
  let client: PrismaClient
  beforeAll(async () => {
    const env = parse(await readFile('.env'))
    const connectionString = env.DATABASE_URL
    if (!connectionString || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname)) throw new Error('This opt-in test requires an isolated local database.')
    admin = new Pool({ connectionString, max: 1 })
    await admin.query(`CREATE SCHEMA ${quote(schema)}`)
    // Structure and enum labels only: no existing values are copied, and LIKE
    // does not install foreign keys pointing into the original user tables.
    const types = await admin.query<{ typname: string; enumlabel: string }>(`SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' ORDER BY t.typname,e.enumsortorder`)
    const enums = new Map<string, string[]>()
    for (const row of types.rows) enums.set(row.typname, [...(enums.get(row.typname) ?? []), row.enumlabel])
    for (const [name, values] of enums) await admin.query(`CREATE TYPE ${quote(schema)}.${quote(name)} AS ENUM (${values.map(v => `'${v.replaceAll("'", "''")}'`).join(',')})`)
    const tables = ['User', 'Order', 'OrderItem', 'Payment', 'Dispute', 'Milestone', 'Project', 'Payout', 'RoyaltyDistribution', 'RoyaltyAllocation']
    await admin.query(`SET search_path TO ${quote(schema)},public`)
    for (const table of tables) {
      await admin.query(`CREATE TABLE ${quote(schema)}.${quote(table)} (LIKE public.${quote(table)} INCLUDING ALL)`)
      const columns = await admin.query<{ column_name: string; udt_name: string; column_default: string | null }>(`SELECT column_name,udt_name,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND udt_schema='public'`, [table])
      for (const column of columns.rows) {
        if (!enums.has(column.udt_name)) continue
        const target = `${quote(schema)}.${quote(table)}`
        await admin.query(`ALTER TABLE ${target} ALTER COLUMN ${quote(column.column_name)} DROP DEFAULT`)
        await admin.query(`ALTER TABLE ${target} ALTER COLUMN ${quote(column.column_name)} TYPE ${quote(schema)}.${quote(column.udt_name)} USING ${quote(column.column_name)}::text::${quote(schema)}.${quote(column.udt_name)}`)
        if (column.column_default) await admin.query(`ALTER TABLE ${target} ALTER COLUMN ${quote(column.column_name)} SET DEFAULT ${column.column_default.replaceAll('public.', `${quote(schema)}.`)}`)
      }
    }
    await admin.query('SET search_path TO public')
    pool = new Pool({ connectionString, max: 4, options: `-c search_path=${schema}` })
    client = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) })
  }, 20_000)
  afterAll(async () => {
    await client?.$disconnect(); await pool?.end()
    if (admin) { await admin.query(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`); await admin.end() }
  })
  beforeEach(async () => {
    await client.royaltyAllocation.deleteMany(); await client.royaltyDistribution.deleteMany(); await client.payout.deleteMany()
    await client.orderItem.deleteMany(); await client.order.deleteMany(); await client.user.deleteMany()
    await client.user.create({ data: { id: 'synthetic-payee', email: 'payee@test.invalid', emailNormalized: 'payee@test.invalid', passwordHash: 'synthetic-not-a-password-hash', handle: 'syntheticpayee', handleDisplay: 'SyntheticPayee', handleConfusable: 'syntheticpayee', displayName: 'Synthetic Payee', status: 'ACTIVE' } })
    await client.order.create({ data: { id: 'synthetic-order', number: 'SYNTHETIC-ORDER', buyerId: 'synthetic-payee', status: 'DELIVERED', paidAt: new Date('2026-08-01T00:00:00Z') } })
    await client.orderItem.create({ data: { id: 'synthetic-line', orderId: 'synthetic-order', sellerId: 'synthetic-payee', kind: 'TRACK_LICENCE', titleSnapshot: 'Synthetic release', unitPriceMinor: 1000, totalMinor: 1000, currency: 'EUR', platformFeeMinor: 150, sellerNetMinor: 850 } })
  })
  function pauseFirstPayoutRead() {
    const reached = deferred(); const resume = deferred(); let first = true
    const wrap = (value: DbClient): DbClient => new Proxy(value, { get(target, key) {
      if (key === '$transaction') return undefined
      if (key === 'payout') return { ...target.payout, findFirst: async (args: Parameters<typeof target.payout.findFirst>[0]) => {
        const result = await target.payout.findFirst(args)
        if (first) { first = false; reached.release(); await resume.promise }
        return result
      } }
      return Reflect.get(target, key)
    }, has(target, key) { return key !== '$transaction' && Reflect.has(target, key) } })
    const wrapped = new Proxy(client, { get(target, key) {
      if (key === '$transaction') return (fn: (tx: DbClient) => Promise<unknown>) => target.$transaction(tx => fn(wrap(tx)))
      if (key === 'payout') return wrap(target).payout
      return Reflect.get(target, key)
    } })
    return { client: wrapped as unknown as DbClient, reached: reached.promise, resume: resume.release }
  }
  it('serializes overlapping sales requests, records one payout and refuses the second', async () => {
    const pause = pauseFirstPayoutRead()
    const input = { userId: 'synthetic-payee', periodStart: start, periodEnd: end, currency: 'EUR' as const }
    const first = createPayoutForPeriod(actor, input, pause.client)
    await pause.reached
    let secondSettled = false
    const second = createPayoutForPeriod(actor, input, pause.client).finally(() => { secondSettled = true })
    const resultsPromise = Promise.allSettled([first, second])
    await new Promise(r => setTimeout(r, 75))
    const waited = !secondSettled; pause.resume()
    const results = await resultsPromise
    expect.soft(waited).toBe(true)
    expect.soft(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect.soft(results.filter(r => r.status === 'rejected')).toHaveLength(1)
    expect.soft(await client.payout.count({ where: { kind: 'SALES' } })).toBe(1)
    expect((await client.payout.findFirstOrThrow()).amountMinor).toBe(850)
  })
  async function distribution(id: string, amountMinor: number) {
    await client.royaltyDistribution.create({ data: { id, externalId: id, period: 'Q3-2026', grossMinor: amountMinor, platformFeeMinor: 0, netMinor: amountMinor, platformFeeBps: 0 } })
    await client.royaltyAllocation.create({ data: { distributionId: id, userId: 'synthetic-payee', shareBps: 10000, amountMinor, state: 'PAYABLE' } })
  }
  it('combines concurrent distributions into one pending payout without losing or duplicating amounts', async () => {
    await distribution('synthetic-royalty-a', 600); await distribution('synthetic-royalty-b', 900)
    const pause = pauseFirstPayoutRead()
    const first = instructPayoutForDistribution('synthetic-royalty-a', pause.client)
    await pause.reached
    let secondSettled = false
    const second = instructPayoutForDistribution('synthetic-royalty-b', pause.client).finally(() => { secondSettled = true })
    const resultsPromise = Promise.allSettled([first, second])
    await new Promise(r => setTimeout(r, 75))
    const waited = !secondSettled; pause.resume(); const results = await resultsPromise
    expect.soft(waited).toBe(true); expect(results.every(r => r.status === 'fulfilled')).toBe(true)
    expect.soft(await client.payout.count({ where: { kind: 'ROYALTY' } })).toBe(1)
    expect.soft((await client.payout.findFirstOrThrow()).amountMinor).toBe(1500)
    expect(await client.royaltyAllocation.count({ where: { state: 'INSTRUCTED' } })).toBe(2)
    expect((await instructPayoutForDistribution('synthetic-royalty-a', client)).amountMinor).toBe(0)
    expect.soft((await client.payout.findFirstOrThrow()).amountMinor).toBe(1500)
  })
  it('does not top up a payout after a concurrent paid transition commits', async () => {
    await distribution('synthetic-royalty-a', 600)
    const existing = await client.payout.create({ data: { userId: 'synthetic-payee', kind: 'ROYALTY', amountMinor: 900, currency: 'EUR', periodStart: start, periodEnd: end } })
    const pause = pauseFirstPayoutRead()
    const instruction = instructPayoutForDistribution('synthetic-royalty-a', pause.client)
    await pause.reached
    let paid = false
    const payment = markPayoutPaid(actor, { payoutId: existing.id }, client).then(result => { paid = true; return result })
    await new Promise(r => setTimeout(r, 75)); const waited = !paid; pause.resume()
    const [, paidResult] = await Promise.all([instruction, payment])
    expect.soft(waited).toBe(true)
    expect.soft(paidResult.amountMinor).toBe(1500)
    expect((await client.payout.findUniqueOrThrow({ where: { id: existing.id } })).amountMinor).toBe(1500)
    expect((await client.payout.findUniqueOrThrow({ where: { id: existing.id } })).status).toBe('PAID')
  })
  it('creates a new instruction when the previous payout was already paid, preserving the paid amount', async () => {
    await distribution('synthetic-royalty-a', 600)
    const existing = await client.payout.create({ data: { userId: 'synthetic-payee', kind: 'ROYALTY', amountMinor: 900, currency: 'EUR', periodStart: start, periodEnd: end } })
    await markPayoutPaid(actor, { payoutId: existing.id }, client)
    await instructPayoutForDistribution('synthetic-royalty-a', client)
    expect((await client.payout.findUniqueOrThrow({ where: { id: existing.id } })).amountMinor).toBe(900)
    expect((await client.payout.findFirstOrThrow({ where: { status: 'PENDING' } })).amountMinor).toBe(600)
  })
  it('rolls back instruction and new payout after a real isolated SQL timeout, then resumes exactly once', async () => {
    await distribution('synthetic-royalty-a', 600)
    const wrapped = { $transaction: (fn: (tx: DbClient) => Promise<unknown>) => client.$transaction(async tx => {
      const failing = new Proxy(tx, { get(target, key) {
        if (key === '$transaction') return undefined
        if (key === 'payout') return { ...target.payout, create: async (args: Parameters<typeof target.payout.create>[0]) => {
          await target.payout.create(args)
          await target.$executeRawUnsafe("SET LOCAL statement_timeout='40ms'")
          await target.$queryRawUnsafe('SELECT pg_sleep(0.1)')
          throw new Error('Unreachable: isolated statement timeout did not fire.')
        } }
        return Reflect.get(target, key)
      }, has(target, key) { return key !== '$transaction' && Reflect.has(target, key) } })
      return fn(failing)
    }) } as unknown as DbClient
    await expect(instructPayoutForDistribution('synthetic-royalty-a', wrapped)).rejects.toThrow()
    expect(await client.payout.count()).toBe(0)
    expect((await client.royaltyDistribution.findUniqueOrThrow({ where: { id: 'synthetic-royalty-a' } })).status).toBe('RECORDED')
    expect((await client.royaltyAllocation.findFirstOrThrow()).state).toBe('PAYABLE')
    expect((await instructPayoutForDistribution('synthetic-royalty-a', client)).amountMinor).toBe(600)
    expect((await instructPayoutForDistribution('synthetic-royalty-a', client)).amountMinor).toBe(0)
    expect(await client.payout.count()).toBe(1)
    expect((await client.payout.findFirstOrThrow()).amountMinor).toBe(600)
  })
  it('keeps sales and royalty pools separate for the same payee and period', async () => {
    await distribution('synthetic-royalty-a', 600)
    await instructPayoutForDistribution('synthetic-royalty-a', client)
    await createPayoutForPeriod(actor, { userId: 'synthetic-payee', periodStart: start, periodEnd: end, currency: 'EUR' }, client)
    expect((await client.payout.findMany({ orderBy: { kind: 'asc' } })).map(p => ({ kind: p.kind, amount: p.amountMinor }))).toEqual([
      { kind: 'SALES', amount: 850 }, { kind: 'ROYALTY', amount: 600 },
    ])
  })
})
