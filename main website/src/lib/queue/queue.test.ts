import { beforeEach, describe, expect, it, vi } from 'vitest'

// These tests exercise pure logic and the database driver against an in-memory
// stand-in for the `jobRecord` model, so they need neither Redis nor Postgres.
vi.mock('server-only', () => ({}))
vi.mock('@/lib/db', () => ({ db: {}, Prisma: {} }))

import type { DbClient } from '@/lib/db'
import { closeQueue, getQueue } from './index'
import { DatabaseQueue, resolveFailure } from './db-queue'
import { DEFAULT_BACKOFF, backoffDelayMs, queueForJob, type JobHandlerRegistry } from './types'

interface Row {
  id: string
  queue: string
  name: string
  payload: unknown
  status: string
  attempts: number
  maxAttempts: number
  lastError: string | null
  runAt: Date
  startedAt: Date | null
  finishedAt: Date | null
  createdAt: Date
  leaseToken: string | null
  leaseExpiresAt: Date | null
  heartbeatAt: Date | null
}

type Where = Record<string, unknown>

function matches(row: Row, where: Where | undefined): boolean {
  if (!where) return true
  return Object.entries(where).every(([field, condition]) => {
    if (field === 'OR') return (condition as Where[]).some((clause) => matches(row, clause))
    const value = (row as unknown as Record<string, unknown>)[field]
    if (condition instanceof Date || condition === null || typeof condition !== 'object') {
      return value instanceof Date && condition instanceof Date
        ? value.getTime() === condition.getTime()
        : value === condition
    }
    const test = condition as Record<string, unknown>
    if ('in' in test) return (test.in as unknown[]).includes(value)
    if ('lte' in test) return value instanceof Date && value.getTime() <= (test.lte as Date).getTime()
    if ('gt' in test) return value instanceof Date && value.getTime() > (test.gt as Date).getTime()
    if ('lt' in test) return value instanceof Date && value.getTime() < (test.lt as Date).getTime()
    throw new Error(`fake client: unsupported condition ${JSON.stringify(condition)}`)
  })
}

function applyData(row: Row, data: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const op = value as { increment?: number; decrement?: number }
      if (typeof op.increment === 'number') {
        ;(row as unknown as Record<string, number>)[field] += op.increment
        continue
      }
      if (typeof op.decrement === 'number') {
        ;(row as unknown as Record<string, number>)[field] -= op.decrement
        continue
      }
    }
    ;(row as unknown as Record<string, unknown>)[field] = value
  }
}

function createFakeDb() {
  const rows: Row[] = []
  let sequence = 0

  const jobRecord = {
    async create({ data }: { data: Record<string, unknown> }) {
      sequence += 1
      const row: Row = {
        id: (data.id as string) ?? `job-${sequence}`,
        queue: data.queue as string,
        name: data.name as string,
        payload: data.payload,
        status: (data.status as string) ?? 'PENDING',
        attempts: 0,
        maxAttempts: (data.maxAttempts as number) ?? 5,
        lastError: null,
        runAt: (data.runAt as Date) ?? new Date(),
        startedAt: null,
        finishedAt: null,
        createdAt: new Date(1_700_000_000_000 + sequence),
        leaseToken: null, leaseExpiresAt: null, heartbeatAt: null,
      }
      if (rows.some((existing) => existing.id === row.id)) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' })
      }
      rows.push(row)
      return { ...row }
    },
    async createMany({ data }: { data: Record<string, unknown>[] }) {
      try { await jobRecord.create({ data: data[0] }); return { count: 1 } }
      catch (error) { if ((error as { code?: string }).code === 'P2002') return { count: 0 }; throw error }
    },
    async findFirst({ where }: { where: Where }) {
      return rows.find((row) => matches(row, where)) ?? null
    },
    async findUnique({ where }: { where: { id: string } }) {
      const row = rows.find((candidate) => candidate.id === where.id)
      return row ? { ...row } : null
    },
    async findMany({ where, take }: { where?: Where; take?: number } = {}) {
      const found = rows
        .filter((row) => matches(row, where))
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
      return (take ? found.slice(0, take) : found).map((row) => ({ ...row }))
    },
    async updateMany({ where, data }: { where: Where; data: Record<string, unknown> }) {
      const affected = rows.filter((row) => matches(row, where))
      for (const row of affected) applyData(row, data)
      return { count: affected.length }
    },
    async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
      const row = rows.find((candidate) => candidate.id === where.id)
      if (!row) throw new Error(`fake client: no job ${where.id}`)
      applyData(row, data)
      return { ...row }
    },
  }

  return {
    client: { jobRecord } as unknown as DbClient,
    rows,
    byId: (id: string) => rows.find((row) => row.id === id),
  }
}

describe('backoffDelayMs', () => {
  it('doubles per attempt from the base delay', () => {
    expect(backoffDelayMs(1)).toBe(DEFAULT_BACKOFF.baseMs)
    expect(backoffDelayMs(2)).toBe(DEFAULT_BACKOFF.baseMs * 2)
    expect(backoffDelayMs(3)).toBe(DEFAULT_BACKOFF.baseMs * 4)
  })

  it('never exceeds the cap', () => {
    expect(backoffDelayMs(50)).toBe(DEFAULT_BACKOFF.maxMs)
  })

  it('treats attempt 0 as the first retry rather than an immediate retry', () => {
    expect(backoffDelayMs(0)).toBe(DEFAULT_BACKOFF.baseMs)
  })
})

describe('resolveFailure', () => {
  const now = new Date('2026-01-01T00:00:00.000Z')

  it('schedules a retry while attempts remain', () => {
    const outcome = resolveFailure({ attempts: 1, maxAttempts: 3, now, error: new Error('boom') })
    expect(outcome.status).toBe('FAILED')
    expect(outcome.finishedAt).toBeNull()
    expect(outcome.runAt.getTime()).toBe(now.getTime() + DEFAULT_BACKOFF.baseMs)
    expect(outcome.lastError).toBe('boom')
  })

  it('dead-letters on the final attempt', () => {
    const outcome = resolveFailure({ attempts: 3, maxAttempts: 3, now, error: new Error('boom') })
    expect(outcome.status).toBe('DEAD')
    expect(outcome.finishedAt).toEqual(now)
  })

  it('backs off further with each attempt', () => {
    const first = resolveFailure({ attempts: 1, maxAttempts: 5, now, error: 'x' })
    const second = resolveFailure({ attempts: 2, maxAttempts: 5, now, error: 'x' })
    expect(second.runAt.getTime() - now.getTime()).toBe(
      (first.runAt.getTime() - now.getTime()) * 2,
    )
  })
})

describe('queueForJob', () => {
  it('routes slow media work away from mail', () => {
    expect(queueForJob('audio.process')).toBe('media')
    expect(queueForJob('email.deliver')).toBe('mail')
    expect(queueForJob('trending.recompute')).toBe('default')
  })
})

describe('DatabaseQueue', () => {
  let clock = new Date('2026-01-01T00:00:00.000Z')
  const now = () => clock

  beforeEach(() => {
    clock = new Date('2026-01-01T00:00:00.000Z')
    vi.restoreAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  function advance(ms: number) {
    clock = new Date(clock.getTime() + ms)
  }

  it('runs a due job and marks it succeeded', async () => {
    const fake = createFakeDb()
    const queue = new DatabaseQueue({ client: fake.client, now })
    const seen: unknown[] = []
    const handlers: JobHandlerRegistry = {
      'trending.recompute': async (payload) => {
        seen.push(payload)
      },
    }

    const job = await queue.enqueue('trending.recompute', { windowDays: 7 })
    expect(await queue.runDueJobs(handlers)).toBe(1)

    expect(seen).toEqual([{ windowDays: 7 }])
    const row = fake.byId(job.id)
    expect(row?.status).toBe('SUCCEEDED')
    expect(row?.attempts).toBe(1)
    expect(row?.finishedAt).toEqual(clock)
  })

  it('leaves a scheduled job alone until its runAt', async () => {
    const fake = createFakeDb()
    const queue = new DatabaseQueue({ client: fake.client, now })
    const handlers: JobHandlerRegistry = { 'files.cleanup': async () => {} }

    const job = await queue.schedule('files.cleanup', { dryRun: true }, 60_000)
    expect(fake.byId(job.id)?.runAt.getTime()).toBe(clock.getTime() + 60_000)

    expect(await queue.runDueJobs(handlers)).toBe(0)
    expect(fake.byId(job.id)?.status).toBe('PENDING')

    advance(60_000)
    expect(await queue.runDueJobs(handlers)).toBe(1)
    expect(fake.byId(job.id)?.status).toBe('SUCCEEDED')
  })

  it('retries with exponential backoff and then dead-letters', async () => {
    const fake = createFakeDb()
    const queue = new DatabaseQueue({ client: fake.client, now })
    let calls = 0
    const handlers: JobHandlerRegistry = {
      'search.index.refresh': async () => {
        calls += 1
        throw new Error('index unavailable')
      },
    }

    const job = await queue.enqueue('search.index.refresh', { entity: 'track' }, { maxAttempts: 3 })

    await queue.runDueJobs(handlers)
    let row = fake.byId(job.id)
    expect(row?.status).toBe('FAILED')
    expect(row?.attempts).toBe(1)
    expect(row?.lastError).toBe('index unavailable')
    expect(row?.runAt.getTime()).toBe(clock.getTime() + DEFAULT_BACKOFF.baseMs)

    // Not due yet: a failed job must wait out its backoff.
    expect(await queue.runDueJobs(handlers)).toBe(0)
    expect(calls).toBe(1)

    advance(DEFAULT_BACKOFF.baseMs)
    await queue.runDueJobs(handlers)
    row = fake.byId(job.id)
    expect(row?.status).toBe('FAILED')
    expect(row?.attempts).toBe(2)
    expect(row?.runAt.getTime()).toBe(clock.getTime() + DEFAULT_BACKOFF.baseMs * 2)

    advance(DEFAULT_BACKOFF.baseMs * 2)
    await queue.runDueJobs(handlers)
    row = fake.byId(job.id)
    expect(row?.status).toBe('DEAD')
    expect(row?.attempts).toBe(3)
    expect(row?.finishedAt).toEqual(clock)

    // A dead job is never picked up again, however long we wait.
    advance(DEFAULT_BACKOFF.maxMs * 10)
    expect(await queue.runDueJobs(handlers)).toBe(0)
    expect(calls).toBe(3)
  })

  it('recovers a job whose worker died, without granting an extra attempt', async () => {
    const fake = createFakeDb()
    const queue = new DatabaseQueue({ client: fake.client, now, stalledAfterMs: 60_000 })
    const handlers: JobHandlerRegistry = {
      'audio.process': async () => {
        throw new Error('unreachable')
      },
    }

    const job = await queue.enqueue('audio.process', { assetId: 'asset-1' }, { maxAttempts: 2 })
    // Simulate a claim that never finished.
    await fake.client.jobRecord.updateMany({
      where: { id: job.id },
      data: { status: 'RUNNING', startedAt: clock, attempts: 1 },
    })

    advance(120_000)
    expect(await queue.reclaimStalled()).toBe(1)
    const row = fake.byId(job.id)
    expect(row?.status).toBe('FAILED')
    expect(row?.attempts).toBe(1)
    expect(row?.lastError).toMatch(/Worker stopped/)

    // The second (and final) attempt now dead-letters.
    advance(DEFAULT_BACKOFF.baseMs)
    await queue.runDueJobs(handlers)
    expect(fake.byId(job.id)?.status).toBe('DEAD')
  })

  it('lists dead letters and requeues one on demand', async () => {
    const fake = createFakeDb()
    const queue = new DatabaseQueue({ client: fake.client, now })
    const handlers: JobHandlerRegistry = {
      'payments.webhook.process': async () => {
        throw new Error('signature mismatch')
      },
    }

    const job = await queue.enqueue(
      'payments.webhook.process',
      { webhookEventId: 'evt-1' },
      { maxAttempts: 1 },
    )
    await queue.runDueJobs(handlers)

    const dead = await queue.listDeadLetter()
    expect(dead).toHaveLength(1)
    expect(dead[0]).toMatchObject({
      id: job.id,
      name: 'payments.webhook.process',
      queue: 'default',
      attempts: 1,
      lastError: 'signature mismatch',
    })

    expect(await queue.retryDeadLetter(job.id)).toBe(true)
    const row = fake.byId(job.id)
    expect(row?.status).toBe('PENDING')
    expect(row?.attempts).toBe(0)
    expect(await queue.retryDeadLetter(job.id)).toBe(false)
  })

  it('de-duplicates by job id while the first copy is still pending', async () => {
    const fake = createFakeDb()
    const queue = new DatabaseQueue({ client: fake.client, now })

    const first = await queue.enqueue('analytics.aggregate', { day: '2026-01-01' }, { jobId: 'agg-2026-01-01' })
    const second = await queue.enqueue('analytics.aggregate', { day: '2026-01-01' }, { jobId: 'agg-2026-01-01' })

    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.id).toBe(first.id)
    expect(fake.rows).toHaveLength(1)
  })

  it('only claims jobs this worker has a handler for', async () => {
    const fake = createFakeDb()
    const queue = new DatabaseQueue({ client: fake.client, now })
    const handlers: JobHandlerRegistry = { 'files.cleanup': async () => {} }

    const other = await queue.enqueue('rights.record.generate', { kind: 'SPLIT', subjectId: 't1' })
    await queue.enqueue('files.cleanup', {})

    expect(await queue.runDueJobs(handlers)).toBe(1)
    const untouched = fake.byId(other.id)
    expect(untouched?.status).toBe('PENDING')
    expect(untouched?.attempts).toBe(0)
  })
  it('claims only immediately available capacity and two workers execute each job once', async () => {
    const fake = createFakeDb()
    const a = new DatabaseQueue({ client: fake.client, now, batchSize: 10 })
    const b = new DatabaseQueue({ client: fake.client, now, batchSize: 10 })
    const jobs = await Promise.all(Array.from({ length: 4 }, () => a.enqueue('files.cleanup', {})))
    const seen: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const handlers: JobHandlerRegistry = { 'files.cleanup': async (_, context) => { seen.push(context.id); await gate } }
    const first = a.runDueJobs(handlers, { concurrency: 1 })
    const second = b.runDueJobs(handlers, { concurrency: 1 })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(fake.rows.filter((row) => row.status === 'RUNNING')).toHaveLength(2)
    expect(fake.rows.filter((row) => row.status === 'PENDING')).toHaveLength(2)
    release(); await Promise.all([first, second])
    await Promise.all([a.runDueJobs(handlers), b.runDueJobs(handlers)])
    expect(new Set(seen).size).toBe(jobs.length)
    expect(seen).toHaveLength(jobs.length)
  })

  it('a reclaimed worker cannot overwrite the replacement worker completion', async () => {
    const fake = createFakeDb()
    const a = new DatabaseQueue({ client: fake.client, now, stalledAfterMs: 50 })
    const b = new DatabaseQueue({ client: fake.client, now, stalledAfterMs: 50 })
    const job = await a.enqueue('files.cleanup', {}, { maxAttempts: 3 })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let lostLease = false
    const first = a.runDueJobs({ 'files.cleanup': async (_, context) => {
      await gate
      try { await context.assertLease?.() } catch { lostLease = true; throw new Error('old worker lost lease') }
    } })
    await new Promise((resolve) => setTimeout(resolve, 2))
    advance(100)
    expect(await b.reclaimStalled()).toBe(1)
    advance(DEFAULT_BACKOFF.baseMs)
    await b.runDueJobs({ 'files.cleanup': async () => {} })
    const completed = structuredClone(fake.byId(job.id))
    release(); await first
    expect(lostLease).toBe(true)
    expect(fake.byId(job.id)).toEqual(completed)
    expect(completed?.status).toBe('SUCCEEDED')
    expect(completed?.attempts).toBe(2)
  })

  it('renews a long-running lease so another poller cannot reclaim it', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01'))
      const fake = createFakeDb()
      const queue = new DatabaseQueue({ client: fake.client, now: () => new Date(), stalledAfterMs: 90 })
      await queue.enqueue('files.cleanup', {})
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const running = queue.runDueJobs({ 'files.cleanup': async () => { await gate } })
      await vi.advanceTimersByTimeAsync(300)
      expect(await queue.reclaimStalled()).toBe(0)
      expect(fake.rows[0].heartbeatAt?.getTime()).toBeGreaterThan(new Date('2026-01-01').getTime())
      release(); await running
      expect(fake.rows[0].status).toBe('SUCCEEDED')
    } finally { vi.useRealTimers() }
  })

})


describe('new-job authority', () => {
  it('always uses PostgreSQL regardless of Redis availability/configuration', async () => {
    await closeQueue()
    expect((await getQueue()).driver).toBe('database')
    await closeQueue()
  })
})
