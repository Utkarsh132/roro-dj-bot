import { beforeEach, describe, expect, it, vi } from 'vitest'
const recoveryMocks = vi.hoisted(() => ({ settle: vi.fn(), fulfill: vi.fn() }))
vi.mock('@/server/services/payment-service', () => ({
  markPaymentSucceeded: recoveryMocks.settle,
  markPaymentProcessing: vi.fn(), markPaymentFailed: vi.fn(), markPaymentCancelled: vi.fn(), applyProviderRefund: vi.fn(),
}))
vi.mock('@/server/services/order-service', () => ({ onPaymentSucceeded: recoveryMocks.fulfill }))
import { AppError } from '@/lib/errors'
import { __resetEnvForTests } from '@/lib/env'
import type { DbClient } from '@/lib/db'
import {
  buildSignatureHeader,
  computeWebhookSignature,
  parseSignatureHeader,
  verifySignedPayload,
} from './types'
import { buildSimulatedWebhook, simulatedProvider } from './simulated-provider'
import {
  acceptPaymentWebhook,
  defaultWebhookHandlers,
  processWebhookEvent,
  processQueuedWebhookEvent,
  verifyAndRecordWebhook,
  type WebhookHandlers,
} from './webhook'

/**
 * These tests exercise the money path's front door with no database: the
 * `WebhookEvent` table is replaced by an in-memory store that enforces the same
 * `(provider, eventId)` unique constraint and the same conditional status
 * updates, which is exactly what the real idempotency guard relies on.
 */

const SECRET = 'whsec_test_secret_value_0123456789'
const OTHER_SECRET = 'whsec_a_different_secret_value_98765'
const PROVIDER_REF = 'sim_pi_5900_EUR_ok_ab12cd34'

function useEnv(overrides: Record<string, string> = {}): void {
  __resetEnvForTests({
    ...process.env,
    NODE_ENV: 'test',
    PAYMENT_PROVIDER: 'simulated',
    PAYMENT_WEBHOOK_SECRET: SECRET,
    ...overrides,
  })
}

// ---------------------------------------------------------------------------
// In-memory stand-in for the WebhookEvent table
// ---------------------------------------------------------------------------

interface FakeWebhookRow {
  id: string
  provider: string
  eventId: string
  eventType: string
  signature: string | null
  rawBody: string | null
  payload: unknown
  status: string
  error: string | null
  receivedAt: Date
  processedAt: Date | null
  leaseToken: string | null
  leaseExpiresAt: Date | null
  attempts: number
}

interface FakeDb {
  client: DbClient
  rows: Map<string, FakeWebhookRow>
  jobs: Map<string, Record<string, unknown>>
  failJobInsert: () => void
}

function matches(row: FakeWebhookRow, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === 'OR') return (expected as Record<string, unknown>[]).some((clause) => matches(row, clause))
    const value = (row as unknown as Record<string, unknown>)[key]
    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      const condition = expected as { in?: unknown[]; lte?: Date; gt?: Date }
      if (condition.in) return condition.in.includes(value)
      if (condition.lte) return value instanceof Date && value <= condition.lte
      if (condition.gt) return value instanceof Date && value > condition.gt
    }
    return value === expected
  })
}

function createFakeDb(): FakeDb {
  const rows = new Map<string, FakeWebhookRow>()
  const unique = new Map<string, string>()
  let sequence = 0

  const webhookEvent = {
    async create({ data }: { data: Record<string, unknown> }) {
      const key = `${String(data.provider)}:${String(data.eventId)}`
      if (unique.has(key)) {
        const error = new Error('Unique constraint failed on (provider, eventId)') as Error & {
          code: string
        }
        error.code = 'P2002'
        throw error
      }
      sequence += 1
      const row: FakeWebhookRow = {
        id: `we_${sequence}`,
        provider: String(data.provider),
        eventId: String(data.eventId),
        eventType: String(data.eventType),
        signature: (data.signature as string | null) ?? null,
        rawBody: (data.rawBody as string | null) ?? null,
        payload: data.payload,
        status: String(data.status),
        error: null,
        receivedAt: new Date(),
        processedAt: null,
        leaseToken: null, leaseExpiresAt: null, attempts: 0,
      }
      unique.set(key, row.id)
      rows.set(row.id, row)
      return row
    },

    async createMany({ data }: { data: Record<string, unknown>[] }) {
      try { await webhookEvent.create({ data: data[0] }); return { count: 1 } }
      catch (error) { if ((error as { code?: string }).code === 'P2002') return { count: 0 }; throw error }
    },
    async findFirst({ where }: { where: Record<string, unknown> }) {
      return [...rows.values()].find((row) => matches(row, where)) ?? null
    },
    async findUnique({ where }: { where: Record<string, unknown> }) {
      if (typeof where.id === 'string') return rows.get(where.id) ?? null
      const composite = where.provider_eventId as { provider: string; eventId: string } | undefined
      if (!composite) return null
      const id = unique.get(`${composite.provider}:${composite.eventId}`)
      return id ? (rows.get(id) ?? null) : null
    },

    async updateMany({
      where,
      data,
    }: {
      where: { id: string; [key: string]: unknown }
      data: Record<string, unknown>
    }) {
      const row = rows.get(where.id)
      if (!row) return { count: 0 }
      if (!matches(row, where)) return { count: 0 }
      if (data.attempts) data = { ...data, attempts: row.attempts + (data.attempts as { increment: number }).increment }
      Object.assign(row, data)
      return { count: 1 }
    },

    async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
      const row = rows.get(where.id)
      if (!row) throw new Error('Row not found')
      Object.assign(row, data)
      return row
    },
  }

  const jobs = new Map<string, Record<string, unknown>>()
  let jobInsertFails = false
  const client = { webhookEvent, jobRecord: {
    async findUnique({ where }: { where: { id: string } }) { return jobs.get(where.id) ?? null },
    async updateMany({ where, data }: { where: { id: string; status: string }; data: Record<string, unknown> }) {
      const row = jobs.get(where.id); if (!row || row.status !== where.status) return { count: 0 }
      Object.assign(row, data); return { count: 1 }
    },
    async createMany({ data }: { data: Record<string, unknown>[] }) {
      if (jobInsertFails) throw new Error('injected durable job insertion failure')
      if (jobs.has(String(data[0].id))) return { count: 0 }
      jobs.set(String(data[0].id), data[0]); return { count: 1 }
    },
    async create({ data }: { data: Record<string, unknown> }) {
      if (jobInsertFails) throw new Error('injected durable job insertion failure')
      if (jobs.has(String(data.id))) throw Object.assign(new Error('unique job'), { code: 'P2002' })
      const row = { ...data }; jobs.set(String(data.id), row); return row
    },
  }, async $transaction(fn: (tx: unknown) => Promise<unknown>) {
    const beforeRows = structuredClone(rows), beforeUnique = new Map(unique), beforeJobs = structuredClone(jobs)
    try { return await fn({ webhookEvent, jobRecord: client.jobRecord }) } catch (error) {
      rows.clear(); for (const [key, value] of beforeRows) rows.set(key, value)
      unique.clear(); for (const [key, value] of beforeUnique) unique.set(key, value)
      jobs.clear(); for (const [key, value] of beforeJobs) jobs.set(key, value)
      throw error
    }
  } }
  return { client: client as unknown as DbClient, rows, jobs, failJobInsert: () => { jobInsertFails = true } }
}

function countingHandlers(behaviour?: () => void): {
  handlers: WebhookHandlers
  calls: () => number
} {
  let calls = 0
  const handler = async () => {
    calls += 1
    behaviour?.()
    return { changed: true }
  }
  return {
    handlers: {
      'payment.processing': handler,
      'payment.succeeded': handler,
      'payment.failed': handler,
      'payment.cancelled': handler,
      'payment.refunded': handler,
    },
    calls: () => calls,
  }
}

function validDelivery(overrides: Partial<Parameters<typeof buildSimulatedWebhook>[0]> = {}) {
  return buildSimulatedWebhook({
    type: 'payment.succeeded',
    providerRef: PROVIDER_REF,
    amountMinor: 5900,
    currency: 'EUR',
    secret: SECRET,
    ...overrides,
  })
}

beforeEach(() => {
  useEnv()
})

describe('queued webhook verification', () => {
  it('verifies original bytes at receipt time after a legitimate queue delay and processes only once', async () => {
    const { client, rows } = createFakeDb()
    const { handlers, calls } = countingHandlers()
    const receivedSeconds = Math.floor(Date.now() / 1000) - 3600
    const delivery = validDelivery({ timestampSeconds: receivedSeconds })
    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client, nowSeconds: receivedSeconds })
    rows.get(recorded.webhookEventId)!.receivedAt = new Date(receivedSeconds * 1000)
    const first = await processQueuedWebhookEvent(recorded.webhookEventId, { client, handlers })
    const replay = await processQueuedWebhookEvent(recorded.webhookEventId, { client, handlers })
    expect(first.outcome).toBe('processed')
    expect(replay.outcome).toBe('skipped')
    expect(calls()).toBe(1)
  })

  it.each(['rawBody', 'signature', 'eventId'] as const)('rejects tampered %s before a settlement handler runs', async (field) => {
    const { client, rows } = createFakeDb()
    const { handlers, calls } = countingHandlers()
    const delivery = validDelivery()
    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client })
    rows.get(recorded.webhookEventId)![field] += 'tampered'
    await expect(processQueuedWebhookEvent(recorded.webhookEventId, { client, handlers })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(calls()).toBe(0)
    expect(rows.get(recorded.webhookEventId)?.status).toBe('FAILED')
  })

  it('fails visibly for a historical row without original signed bytes', async () => {
    const { client, rows } = createFakeDb()
    const { handlers, calls } = countingHandlers()
    const delivery = validDelivery()
    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client })
    rows.get(recorded.webhookEventId)!.rawBody = null
    await expect(processQueuedWebhookEvent(recorded.webhookEventId, { client, handlers })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
    expect(calls()).toBe(0)
  })
})

// ---------------------------------------------------------------------------

describe('signature wire format', () => {
  it('accepts a signature produced with the same secret and body', () => {
    const now = 1_800_000_000
    const body = '{"hello":"world"}'
    const header = buildSignatureHeader(body, SECRET, now)

    expect(verifySignedPayload(body, header, { secret: SECRET, nowSeconds: now })).toEqual({
      ok: true,
      timestampSeconds: now,
    })
  })

  it('rejects a body that was modified after signing', () => {
    const now = 1_800_000_000
    const body = JSON.stringify({ amountMinor: 5900 })
    const header = buildSignatureHeader(body, SECRET, now)
    const tampered = JSON.stringify({ amountMinor: 1 })

    expect(verifySignedPayload(tampered, header, { secret: SECRET, nowSeconds: now })).toEqual({
      ok: false,
      reason: 'mismatch',
    })
  })

  it('rejects a signature made with a different secret', () => {
    const now = 1_800_000_000
    const body = '{"a":1}'
    const header = buildSignatureHeader(body, OTHER_SECRET, now)

    expect(verifySignedPayload(body, header, { secret: SECRET, nowSeconds: now })).toEqual({
      ok: false,
      reason: 'mismatch',
    })
  })

  it('rejects a stale delivery even though its signature is genuine', () => {
    const signedAt = 1_800_000_000
    const body = '{"a":1}'
    const header = buildSignatureHeader(body, SECRET, signedAt)

    expect(
      verifySignedPayload(body, header, {
        secret: SECRET,
        nowSeconds: signedAt + 301,
        toleranceSeconds: 300,
      }),
    ).toEqual({ ok: false, reason: 'expired' })

    expect(
      verifySignedPayload(body, header, {
        secret: SECRET,
        nowSeconds: signedAt + 299,
        toleranceSeconds: 300,
      }).ok,
    ).toBe(true)
  })

  it('rejects a timestamp too far in the future', () => {
    const now = 1_800_000_000
    const body = '{"a":1}'
    const header = buildSignatureHeader(body, SECRET, now + 3600)

    expect(verifySignedPayload(body, header, { secret: SECRET, nowSeconds: now })).toEqual({
      ok: false,
      reason: 'expired',
    })
  })

  it('cannot be replayed by moving the timestamp forward', () => {
    const signedAt = 1_800_000_000
    const body = '{"a":1}'
    const signature = computeWebhookSignature(body, SECRET, signedAt)
    // The timestamp is part of the signed material, so rewriting `t` breaks v1.
    const replayed = `t=${signedAt + 10_000},v1=${signature}`

    expect(
      verifySignedPayload(body, replayed, { secret: SECRET, nowSeconds: signedAt + 10_000 }),
    ).toEqual({ ok: false, reason: 'mismatch' })
  })

  it('rejects missing, empty and malformed headers', () => {
    const body = '{"a":1}'
    const options = { secret: SECRET, nowSeconds: 1_800_000_000 }

    expect(verifySignedPayload(body, null, options)).toEqual({ ok: false, reason: 'missing' })
    expect(verifySignedPayload(body, '   ', options)).toEqual({ ok: false, reason: 'missing' })
    expect(verifySignedPayload(body, 'nonsense', options)).toEqual({ ok: false, reason: 'malformed' })
    expect(verifySignedPayload(body, 't=abc,v1=deadbeef', options)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    // Right shape, wrong digest length: never treated as a valid candidate.
    expect(verifySignedPayload(body, 't=1800000000,v1=abcd', options)).toEqual({
      ok: false,
      reason: 'malformed',
    })
    expect(verifySignedPayload(body, 't=1800000000', options)).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('refuses to verify anything when no secret is configured', () => {
    expect(verifySignedPayload('{}', 't=1,v1=x', { secret: '' })).toEqual({
      ok: false,
      reason: 'no_secret',
    })
  })

  it('accepts one of several signatures during a secret rotation', () => {
    const now = 1_800_000_000
    const body = '{"a":1}'
    const header = `t=${now},v1=${computeWebhookSignature(body, OTHER_SECRET, now)},v1=${computeWebhookSignature(body, SECRET, now)}`

    expect(parseSignatureHeader(header)?.signatures).toHaveLength(2)
    expect(verifySignedPayload(body, header, { secret: SECRET, nowSeconds: now }).ok).toBe(true)
  })
})

describe('simulated provider deliveries', () => {
  it('produces payloads the receiver accepts and can parse', () => {
    const delivery = validDelivery()

    expect(
      simulatedProvider.verifyWebhookSignature(delivery.body, delivery.signatureHeader, {
        secret: SECRET,
      }).ok,
    ).toBe(true)

    const event = simulatedProvider.parseWebhookEvent(delivery.body)
    expect(event.id).toBe(delivery.eventId)
    expect(event.type).toBe('payment.succeeded')
    expect(event.providerRef).toBe(PROVIDER_REF)
    expect(event.amountMinor).toBe(5900)
    expect(event.currency).toBe('EUR')
  })

  it('gives a redelivery of the same event the same id', () => {
    const first = validDelivery({ timestampSeconds: 1_800_000_000 })
    const second = validDelivery({ timestampSeconds: 1_800_000_000 })
    expect(second.eventId).toBe(first.eventId)
  })

  it('rejects payloads that are not well-formed events', () => {
    expect(() => simulatedProvider.parseWebhookEvent('not json')).toThrow(AppError)
    expect(() => simulatedProvider.parseWebhookEvent('{"id":"e1"}')).toThrow(AppError)
    expect(() =>
      simulatedProvider.parseWebhookEvent(
        JSON.stringify({ id: 'e1', type: 'payment.exploded', created: 1, data: {} }),
      ),
    ).toThrow(AppError)
  })
})

describe('verifyAndRecordWebhook', () => {
  it('records a verified event before anything acts on it', async () => {
    const { client, rows } = createFakeDb()
    const delivery = validDelivery()

    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client })

    expect(recorded.isDuplicate).toBe(false)
    expect(recorded.eventId).toBe(delivery.eventId)
    expect(recorded.eventType).toBe('payment.succeeded')
    const row = rows.get(recorded.webhookEventId)
    expect(row?.status).toBe('RECEIVED')
    expect(row?.processedAt).toBeNull()
  })

  it('rejects an unsigned delivery', async () => {
    const { client, rows } = createFakeDb()
    const delivery = validDelivery()

    await expect(verifyAndRecordWebhook(delivery.body, null, { client })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(rows.size).toBe(0)
  })

  it('rejects a tampered body and stores nothing', async () => {
    const { client, rows } = createFakeDb()
    const delivery = validDelivery()
    const tampered = delivery.body.replace('5900', '1')

    await expect(
      verifyAndRecordWebhook(tampered, delivery.signatureHeader, { client }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(rows.size).toBe(0)
  })

  it('rejects a delivery signed with the wrong secret', async () => {
    const { client } = createFakeDb()
    const delivery = validDelivery({ secret: OTHER_SECRET })

    await expect(
      verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('rejects an expired delivery', async () => {
    const { client } = createFakeDb()
    const signedAt = 1_800_000_000
    const delivery = validDelivery({ timestampSeconds: signedAt })

    await expect(
      verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, {
        client,
        nowSeconds: signedAt + 3600,
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('fails loudly when no webhook secret is configured', async () => {
    useEnv({ PAYMENT_WEBHOOK_SECRET: '' })
    const { client } = createFakeDb()
    const delivery = validDelivery()

    await expect(
      verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client }),
    ).rejects.toMatchObject({ code: 'INTERNAL' })
  })

  it('recognises a duplicate delivery through the unique constraint', async () => {
    const { client, rows } = createFakeDb()
    const delivery = validDelivery({ timestampSeconds: 1_800_000_000 })

    const first = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, {
      client,
      nowSeconds: 1_800_000_000,
    })
    const second = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, {
      client,
      nowSeconds: 1_800_000_000,
    })

    expect(first.isDuplicate).toBe(false)
    expect(second.isDuplicate).toBe(true)
    expect(second.webhookEventId).toBe(first.webhookEventId)
    expect(rows.size).toBe(1)
  })
})

describe('processWebhookEvent', () => {
  it('runs the handler once and marks the event processed', async () => {
    const { client, rows } = createFakeDb()
    const { handlers, calls } = countingHandlers()
    const delivery = validDelivery()

    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client })
    const result = await processWebhookEvent(recorded.webhookEventId, { client, handlers })

    expect(result.outcome).toBe('processed')
    expect(result.changed).toBe(true)
    expect(calls()).toBe(1)
    expect(rows.get(recorded.webhookEventId)?.status).toBe('PROCESSED')
  })

  it('processes a duplicate delivery exactly once', async () => {
    const { client, rows } = createFakeDb()
    const { handlers, calls } = countingHandlers()
    const delivery = validDelivery({ timestampSeconds: 1_800_000_000 })
    const at = { nowSeconds: 1_800_000_000 }

    const first = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, {
      client,
      ...at,
    })
    await processWebhookEvent(first.webhookEventId, { client, handlers })

    // The provider retries the identical delivery.
    const second = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, {
      client,
      ...at,
    })
    const result = await processWebhookEvent(second.webhookEventId, { client, handlers })

    expect(second.isDuplicate).toBe(true)
    expect(result.outcome).toBe('skipped')
    expect(calls()).toBe(1)
    expect(rows.size).toBe(1)
  })

  it('processes once when the same event is handled concurrently', async () => {
    const { client } = createFakeDb()
    const { handlers, calls } = countingHandlers()
    const delivery = validDelivery()

    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client })
    const outcomes = await Promise.all([
      processWebhookEvent(recorded.webhookEventId, { client, handlers }),
      processWebhookEvent(recorded.webhookEventId, { client, handlers }),
    ])

    expect(calls()).toBe(1)
    expect(outcomes.filter((o) => o.outcome === 'processed')).toHaveLength(1)
    expect(outcomes.filter((o) => o.outcome === 'busy')).toHaveLength(1)
  })

  it('leaves a failed event retryable rather than silently swallowing it', async () => {
    const { client, rows } = createFakeDb()
    let shouldFail = true
    const { handlers, calls } = countingHandlers(() => {
      if (shouldFail) {
        shouldFail = false
        throw new Error('database unavailable')
      }
    })
    const delivery = validDelivery()

    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client })
    await expect(
      processWebhookEvent(recorded.webhookEventId, { client, handlers }),
    ).rejects.toThrow('database unavailable')
    expect(rows.get(recorded.webhookEventId)?.status).toBe('FAILED')

    const retry = await processWebhookEvent(recorded.webhookEventId, { client, handlers })
    expect(retry.outcome).toBe('processed')
    expect(calls()).toBe(2)
    expect(rows.get(recorded.webhookEventId)?.status).toBe('PROCESSED')
  })

  it('passes the provider event through to the handler unchanged', async () => {
    const { client } = createFakeDb()
    const seen: Array<Record<string, unknown>> = []
    const handler = async (settlement: Record<string, unknown>) => {
      seen.push(settlement)
      return { changed: true }
    }
    const handlers = {
      'payment.processing': handler,
      'payment.succeeded': handler,
      'payment.failed': handler,
      'payment.cancelled': handler,
      'payment.refunded': handler,
    } as unknown as WebhookHandlers

    const delivery = validDelivery({
      type: 'payment.refunded',
      refundedMinor: 2500,
      timestampSeconds: 1_800_000_000,
    })
    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, {
      client,
      nowSeconds: 1_800_000_000,
    })
    await processWebhookEvent(recorded.webhookEventId, { client, handlers })

    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      providerRef: PROVIDER_REF,
      amountMinor: 5900,
      currency: 'EUR',
      refundedMinor: 2500,
    })
  })

  it('reports a skip for an event id it has never seen', async () => {
    const { client } = createFakeDb()
    const { handlers } = countingHandlers()
    await expect(processWebhookEvent('we_missing', { client, handlers })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })
})


describe('durable acceptance and payment recovery', () => {
  it('never acknowledges an event whose durable job failed to commit', async () => {
    const fake = createFakeDb(); fake.failJobInsert()
    const delivery = validDelivery()
    await expect(acceptPaymentWebhook(delivery.body, delivery.signatureHeader, { client: fake.client })).rejects.toThrow('durable job')
    expect(fake.rows.size).toBe(0)
    expect(fake.jobs.size).toBe(0)
  })

  it('records an unfinished duplicate and its durable job rather than skipping recovery', async () => {
    const fake = createFakeDb(), delivery = validDelivery()
    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client: fake.client })
    fake.rows.get(recorded.webhookEventId)!.status = 'FAILED'
    const accepted = await acceptPaymentWebhook(delivery.body, delivery.signatureHeader, { client: fake.client })
    expect(accepted.isDuplicate).toBe(true); expect(accepted.status).toBe('FAILED')
    expect(fake.jobs.size).toBe(1)
    const repeat = await acceptPaymentWebhook(delivery.body, delivery.signatureHeader, { client: fake.client })
    expect(repeat.isDuplicate).toBe(true); expect(fake.jobs.size).toBe(1)
  })

  it('makes a verified unfinished redelivery runnable after its job dead-lettered', async () => {
    const fake = createFakeDb(), delivery = validDelivery()
    const first = await acceptPaymentWebhook(delivery.body, delivery.signatureHeader, { client: fake.client })
    fake.rows.get(first.webhookEventId)!.status = 'FAILED'
    const job = [...fake.jobs.values()][0]; job.status = 'DEAD'; job.attempts = 5
    await acceptPaymentWebhook(delivery.body, delivery.signatureHeader, { client: fake.client })
    expect(job.status).toBe('PENDING'); expect(job.attempts).toBe(0)
    expect(fake.jobs.size).toBe(1)
  })

  it('resumes fulfilment even when settlement was already committed', async () => {
    recoveryMocks.settle.mockResolvedValue({ changed: false, payment: { orderId: 'paid-unfinished' } })
    recoveryMocks.fulfill.mockResolvedValue({ changed: true })
    await defaultWebhookHandlers['payment.succeeded']({ providerRef: PROVIDER_REF, amountMinor: 5900,
      currency: 'EUR', occurredAt: new Date() }, createFakeDb().client)
    expect(recoveryMocks.fulfill).toHaveBeenCalledWith('paid-unfinished', expect.anything())
  })

  it('recovers a crashed PROCESSING lease and refuses the old attempt completion', async () => {
    const fake = createFakeDb(), delivery = validDelivery()
    const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader, { client: fake.client })
    let clock = new Date(), release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const old = processWebhookEvent(recorded.webhookEventId, { client: fake.client, now: () => clock, leaseMs: 50,
      handlers: { ...countingHandlers().handlers, 'payment.succeeded': async () => { await gate; return { changed: true } } } })
    await new Promise((resolve) => setTimeout(resolve, 2))
    expect(fake.rows.get(recorded.webhookEventId)?.status).toBe('PROCESSING')
    clock = new Date(clock.getTime() + 100)
    const replacement = await processWebhookEvent(recorded.webhookEventId, { client: fake.client, now: () => clock,
      handlers: countingHandlers().handlers })
    expect(replacement.outcome).toBe('processed')
    const finished = structuredClone(fake.rows.get(recorded.webhookEventId))
    release(); await expect(old).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(fake.rows.get(recorded.webhookEventId)).toEqual(finished)
    expect(finished?.attempts).toBe(2)
  })
})
