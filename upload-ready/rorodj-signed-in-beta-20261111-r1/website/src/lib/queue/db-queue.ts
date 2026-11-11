import { randomUUID } from 'node:crypto'
import { JobStatus } from '@/generated/prisma'
import { db, Prisma, type DbClient } from '@/lib/db'
import { conflict, isAppError } from '@/lib/errors'
import {
  DEFAULT_BACKOFF,
  DEFAULT_MAX_ATTEMPTS,
  backoffDelayMs,
  handledJobNames,
  queueForJob,
  queuesForHandlers,
  resolveRunAt,
  type BackoffOptions,
  type DeadLetterJob,
  type EnqueueOptions,
  type EnqueuedJob,
  type JobContext,
  type JobHandlerRegistry,
  type JobName,
  type JobPayloads,
  type JobQueue,
  type ProcessOptions,
  type QueueName,
  type QueueRunner,
} from './types'

/**
 * Job queue backed by the `JobRecord` table.
 *
 * This is the authority for all new jobs — durable, polled, and fully
 * inspectable in SQL. It is deliberately not clever: correctness comes
 * from claiming a row with a conditional UPDATE, so two pollers can race and
 * only one wins.
 *
 * Status meanings, which the schema's enum alone does not convey:
 *   PENDING   — waiting for its `runAt`, never attempted or explicitly requeued
 *   RUNNING   — claimed by a worker; `attempts` already counts this run
 *   FAILED    — the last attempt threw; `runAt` holds the backoff deadline
 *   DEAD      — attempts exhausted; the dead-letter state, never retried
 *   SUCCEEDED — terminal success
 */

const RUNNABLE_STATUSES: JobStatus[] = [JobStatus.PENDING, JobStatus.FAILED]
const ACTIVE_STATUSES: JobStatus[] = [JobStatus.PENDING, JobStatus.FAILED, JobStatus.RUNNING]
const ERROR_TEXT_LIMIT = 2_000
const DEFAULT_POLL_INTERVAL_MS = 1_000
const DEFAULT_STALLED_AFTER_MS = 5 * 60 * 1000

export function describeError(error: unknown): string {
  if (isAppError(error)) return `${error.code}: ${error.message}`
  if (error instanceof Error) return error.message || error.name
  return String(error)
}

function truncate(value: string): string {
  return value.length > ERROR_TEXT_LIMIT ? `${value.slice(0, ERROR_TEXT_LIMIT - 1)}…` : value
}

export interface FailureOutcome {
  status: typeof JobStatus.FAILED | typeof JobStatus.DEAD
  runAt: Date
  lastError: string
  finishedAt: Date | null
}

/**
 * The single place that decides retry-versus-dead-letter. `attempts` is the
 * count *including* the run that just failed, because a job's attempt counter
 * is incremented when it is claimed rather than when it finishes — a worker
 * that dies mid-job must not get a free extra try.
 */
export function resolveFailure(input: {
  attempts: number
  maxAttempts: number
  now: Date
  error: unknown
  backoff?: BackoffOptions
}): FailureOutcome {
  const lastError = truncate(describeError(input.error))
  const exhausted = input.attempts >= input.maxAttempts

  if (exhausted) {
    return {
      status: JobStatus.DEAD,
      runAt: input.now,
      lastError,
      finishedAt: input.now,
    }
  }

  const delay = backoffDelayMs(input.attempts, input.backoff ?? DEFAULT_BACKOFF)
  return {
    status: JobStatus.FAILED,
    runAt: new Date(input.now.getTime() + delay),
    lastError,
    finishedAt: null,
  }
}

export interface DatabaseQueueOptions {
  client?: DbClient
  /** Rows claimed per poll pass, per queue. */
  batchSize?: number
  stalledAfterMs?: number
  now?: () => Date
}

interface ClaimedJob {
  id: string
  name: string
  queue: string
  payload: unknown
  attempts: number
  maxAttempts: number
  leaseToken: string
}

type LooseHandler = (payload: never, context: JobContext) => Promise<void>

export class DatabaseQueue implements JobQueue {
  readonly driver = 'database' as const

  private readonly client: DbClient
  private readonly batchSize: number
  private readonly stalledAfterMs: number
  private readonly now: () => Date

  constructor(options: DatabaseQueueOptions = {}) {
    this.client = options.client ?? db
    this.batchSize = options.batchSize ?? 10
    this.stalledAfterMs = options.stalledAfterMs ?? DEFAULT_STALLED_AFTER_MS
    this.now = options.now ?? (() => new Date())
  }

  async enqueue<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    options: EnqueueOptions = {},
  ): Promise<EnqueuedJob> {
    const now = this.now()
    const runAt = resolveRunAt(options, now)
    const queue = queueForJob(name)
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS

    if (options.jobId) {
      const existing = await this.client.jobRecord.findUnique({ where: { id: options.jobId } })
      if (existing && (ACTIVE_STATUSES as string[]).includes(existing.status)) {
        if (existing.name !== name || existing.queue !== queue) throw conflict('This job ID already belongs to another operation.')
        return {
          id: existing.id,
          name,
          queue,
          runAt: existing.runAt,
          maxAttempts: existing.maxAttempts,
          created: false,
        }
      }
    }

    const data = {
      ...(options.jobId ? { id: options.jobId } : {}),
      queue,
      name,
      payload: payload as unknown as Prisma.InputJsonValue,
      status: JobStatus.PENDING,
      maxAttempts,
      runAt,
    }

    if (options.jobId) {
      const inserted = await this.client.jobRecord.createMany({ data: [data], skipDuplicates: true })
      const record = await this.client.jobRecord.findUnique({ where: { id: options.jobId } })
      if (!record) throw conflict('The durable job could not be recorded.')
      if (record.name !== name || record.queue !== queue) throw conflict('This job ID already belongs to another operation.')
      return { id: record.id, name, queue, runAt: record.runAt,
        maxAttempts: record.maxAttempts, created: inserted.count === 1 }
    }
    const record = await this.client.jobRecord.create({ data })
    return { id: record.id, name, queue, runAt: record.runAt, maxAttempts, created: true }

  }

  async schedule<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    when: Date | number,
    options: Omit<EnqueueOptions, 'delayMs' | 'runAt'> = {},
  ): Promise<EnqueuedJob> {
    const runAt = when instanceof Date ? when : new Date(this.now().getTime() + when)
    return this.enqueue(name, payload, { ...options, runAt })
  }

  async process(handlers: JobHandlerRegistry, options: ProcessOptions = {}): Promise<QueueRunner> {
    const queues = options.queues ?? queuesForHandlers(handlers)
    const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    let stopped = false
    let timer: NodeJS.Timeout | null = null
    let inFlight: Promise<unknown> = Promise.resolve()

    const tick = async (): Promise<void> => {
      if (stopped) return
      try {
        await this.reclaimStalled(queues)
        let processed = 0
        // Keep draining while work remains, so a burst is not paced by the poll
        // interval.
        do {
          processed = await this.runDueJobs(handlers, { ...options, queues })
        } while (processed > 0 && !stopped)
      } catch (error) {
        console.error('[queue] poll failed', { error: describeError(error) })
      } finally {
        if (!stopped) timer = setTimeout(schedule, interval)
      }
    }

    const schedule = () => {
      inFlight = tick()
    }

    schedule()

    return {
      stop: async () => {
        stopped = true
        if (timer) clearTimeout(timer)
        await inFlight.catch(() => undefined)
      },
    }
  }

  /**
   * One pass: claim and run every job that is due right now. Exposed because a
   * single deterministic pass is far easier to test than a polling loop.
   * Returns the number of jobs run.
   */
  async runDueJobs(handlers: JobHandlerRegistry, options: ProcessOptions = {}): Promise<number> {
    const names = handledJobNames(handlers)
    if (names.length === 0) return 0

    const queues = options.queues ?? queuesForHandlers(handlers)
    const concurrency = Math.max(1, options.concurrency ?? 1)
    const claimed = await this.claim(names, queues, concurrency)
    if (claimed.length === 0) return 0

    let index = 0
    const workers = Array.from({ length: Math.min(concurrency, claimed.length) }, async () => {
      while (index < claimed.length) {
        const job = claimed[index++]
        await this.runClaimed(job, handlers, options)
      }
    })
    await Promise.all(workers)
    return claimed.length
  }

  /**
   * Claim due jobs with a conditional UPDATE. Two processes may read the same
   * candidate row, but only the update whose `status` predicate still matches
   * takes it, so a job is never handed to two workers.
   */
  private async claim(names: JobName[], queues: QueueName[], take: number): Promise<ClaimedJob[]> {
    const now = this.now()
    const candidates = await this.client.jobRecord.findMany({
      where: {
        queue: { in: queues },
        name: { in: names },
        status: { in: RUNNABLE_STATUSES },
        runAt: { lte: now },
      },
      orderBy: [{ runAt: 'asc' }, { createdAt: 'asc' }],
      take: Math.max(take, this.batchSize),
    })

    const claimed: ClaimedJob[] = []
    for (const candidate of candidates) {
      if (claimed.length >= take) break
      const leaseToken = randomUUID()
      const result = await this.client.jobRecord.updateMany({
        where: { id: candidate.id, status: candidate.status, attempts: candidate.attempts, runAt: { lte: now } },
        data: {
          status: JobStatus.RUNNING,
          startedAt: now,
          attempts: { increment: 1 },
          finishedAt: null,
          leaseToken, heartbeatAt: now, leaseExpiresAt: new Date(now.getTime() + this.stalledAfterMs),
        },
      })
      if (result.count === 1) {
        claimed.push({
          id: candidate.id,
          name: candidate.name,
          queue: candidate.queue,
          payload: candidate.payload,
          attempts: candidate.attempts + 1,
          maxAttempts: candidate.maxAttempts,
          leaseToken,
        })
      }
    }
    return claimed
  }

  private async runClaimed(
    job: ClaimedJob,
    handlers: JobHandlerRegistry,
    options: ProcessOptions,
  ): Promise<void> {
    const abort = new AbortController()
    const leaseWhere = () => ({ id: job.id, status: JobStatus.RUNNING,
      leaseToken: job.leaseToken, leaseExpiresAt: { gt: this.now() } })
    const assertLease = async () => {
      if (abort.signal.aborted) throw conflict('This background attempt no longer owns its processing lease.')
      const row = await this.client.jobRecord.findFirst({ where: leaseWhere(), select: { id: true } })
      if (!row) { abort.abort(); throw conflict('This background attempt no longer owns its processing lease.') }
    }
    const context: JobContext = {
      id: job.id, name: job.name as JobName, queue: job.queue as QueueName,
      attempt: job.attempts, maxAttempts: job.maxAttempts,
      isLastAttempt: job.attempts >= job.maxAttempts, assertLease, signal: abort.signal,
    }
    const handler = handlers[context.name] as unknown as LooseHandler | undefined
    if (!handler) {
      await this.client.jobRecord.updateMany({ where: leaseWhere(), data: {
        status: JobStatus.PENDING, attempts: { decrement: 1 }, startedAt: null,
        leaseToken: null, leaseExpiresAt: null, heartbeatAt: null,
      } })
      return
    }
    let heartbeatPending = false
    let renewal: Promise<void> = Promise.resolve()
    const heartbeat = setInterval(() => {
      if (heartbeatPending) return
      heartbeatPending = true
      renewal = (async () => {
        try {
          const now = this.now()
          const result = await this.client.jobRecord.updateMany({ where: leaseWhere(), data: {
            heartbeatAt: now, leaseExpiresAt: new Date(now.getTime() + this.stalledAfterMs),
          } })
          if (result.count !== 1) abort.abort()
        } catch { abort.abort() } finally { heartbeatPending = false }
      })()
    }, Math.max(10, Math.min(30_000, Math.floor(this.stalledAfterMs / 3))))
    heartbeat.unref?.()
    try {
      await assertLease()
      await handler(job.payload as never, context)
      await assertLease()
      const completed = await this.client.jobRecord.updateMany({ where: leaseWhere(), data: {
        status: JobStatus.SUCCEEDED, finishedAt: this.now(), lastError: null,
        leaseToken: null, leaseExpiresAt: null,
      } })
      if (completed.count !== 1) throw conflict('The background completion lease expired.')
    } catch (error) {
      const outcome = resolveFailure({ attempts: job.attempts, maxAttempts: job.maxAttempts,
        now: this.now(), error, backoff: options.backoff })
      // A reclaimed attempt must not overwrite the replacement worker's state.
      await this.client.jobRecord.updateMany({ where: leaseWhere(), data: {
        status: outcome.status, runAt: outcome.runAt, lastError: outcome.lastError,
        finishedAt: outcome.finishedAt, leaseToken: null, leaseExpiresAt: null,
      } })
      options.onError?.(error, context)
      console.error('[queue] job failed', { id: job.id, name: job.name,
        attempt: job.attempts, status: outcome.status, error: outcome.lastError })
    } finally { clearInterval(heartbeat); await renewal }
  }

  /**
   * Recover jobs left RUNNING by a worker that died. Their attempt was already
   * counted, so they either retry with backoff or dead-letter like any other
   * failure.
   */
  async reclaimStalled(queues?: QueueName[]): Promise<number> {
    const now = this.now()
    const cutoff = new Date(now.getTime() - this.stalledAfterMs)
    const stalled = await this.client.jobRecord.findMany({
      where: {
        status: JobStatus.RUNNING,
        OR: [{ leaseExpiresAt: { lte: now } }, { leaseExpiresAt: null, startedAt: { lt: cutoff } }],
        ...(queues ? { queue: { in: queues } } : {}),
      },
      take: this.batchSize,
    })

    let reclaimed = 0
    for (const job of stalled) {
      const outcome = resolveFailure({
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        now,
        error: new Error('Worker stopped before the job finished.'),
      })
      const changed = await this.client.jobRecord.updateMany({
        where: { id: job.id, status: JobStatus.RUNNING, leaseToken: job.leaseToken, leaseExpiresAt: job.leaseExpiresAt },
        data: {
          status: outcome.status,
          runAt: outcome.runAt,
          lastError: outcome.lastError,
          finishedAt: outcome.finishedAt, leaseToken: null, leaseExpiresAt: null,
        },
      })
      reclaimed += changed.count
    }
    return reclaimed
  }

  async listDeadLetter(limit = 50): Promise<DeadLetterJob[]> {
    const rows = await this.client.jobRecord.findMany({
      where: { status: JobStatus.DEAD },
      orderBy: { finishedAt: 'desc' },
      take: limit,
    })
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      queue: row.queue,
      payload: row.payload,
      attempts: row.attempts,
      lastError: row.lastError,
      failedAt: row.finishedAt,
    }))
  }

  async retryDeadLetter(id: string): Promise<boolean> {
    const result = await this.client.jobRecord.updateMany({
      where: { id, status: JobStatus.DEAD },
      data: {
        status: JobStatus.PENDING,
        attempts: 0,
        runAt: this.now(),
        startedAt: null,
        finishedAt: null, leaseToken: null, leaseExpiresAt: null, heartbeatAt: null,
      },
    })
    return result.count === 1
  }

  async close(): Promise<void> {
    // The Prisma client is a shared singleton owned by db.ts; nothing to close.
  }
}
