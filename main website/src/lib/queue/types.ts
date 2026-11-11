/**
 * Job queue contract.
 *
 * Job payloads are typed by name so a producer cannot enqueue a shape the
 * handler does not expect. Payloads must stay JSON-serialisable: both drivers
 * round-trip them through JSON (Redis strings, or a Postgres `Json` column).
 */

export const JOB_NAMES = [
  'audio.process',
  'audio.waveform',
  'email.deliver',
  'notification.fanout',
  'rights.record.generate',
  'analytics.aggregate',
  'files.cleanup',
  'trending.recompute',
  'search.index.refresh',
  'payments.webhook.process',
  'publishing.webhook.process',
  'payments.reconcile',
  'orders.fulfill',
  'orders.notify',
  'publishing.payout.instruct',
] as const

export type JobName = (typeof JOB_NAMES)[number]

export function isJobName(value: string): value is JobName {
  return (JOB_NAMES as readonly string[]).includes(value)
}

/**
 * Payload shapes. Jobs reference rows by id rather than carrying whole
 * entities: a payload sitting in a queue for minutes must not act on a stale
 * snapshot of a row that has since changed.
 */
export interface JobPayloads {
  'audio.process': {
    assetId: string
    trackId?: string
    /** Which derivatives to produce; omit for the handler's default set. */
    variants?: string[]
    /** Reserved upload version; older jobs must never replace newer audio. */
    audioVersion?: number
  }
  'audio.waveform': {
    assetId: string
    trackId?: string
    /** Number of peaks in the generated waveform. */
    buckets?: number
  }
  'email.deliver': {
    /** The EmailMessage row created up-front, so a retry never duplicates it. */
    emailMessageId: string
    to: string
    template: string
    /** Template data. The body is not stored on the row, only rendered here. */
    data: Record<string, unknown>
  }
  'notification.fanout': {
    userIds: string[]
    notification: {
      group: string
      type: string
      title: string
      body?: string
      linkUrl?: string
      actorId?: string
      data?: Record<string, unknown>
    }
    /** Optional email fan-out, resolved per recipient against their prefs. */
    email?: { template: string; data: Record<string, unknown> }
  }
  'rights.record.generate': {
    kind: string
    subjectId: string
    requestedByUserId?: string
  }
  'analytics.aggregate': {
    /** ISO date (YYYY-MM-DD) of the window to roll up. */
    day: string
    scope?: 'plays' | 'sales' | 'all'
  }
  'files.cleanup': {
    /** Assets/grants older than this are eligible for removal. */
    olderThanHours?: number
    dryRun?: boolean
    /** Reconcile only new upload reservations; never touch legacy assets/grants. */
    resumableOnly?: boolean
  }
  'trending.recompute': {
    windowDays?: number
  }
  'search.index.refresh': {
    entity: 'track' | 'user' | 'service' | 'post' | 'all'
    ids?: string[]
  }
  'payments.webhook.process': {
    /** The stored raw webhook row; the handler re-verifies before acting. */
    webhookEventId: string
  }
  'publishing.webhook.process': { webhookEventId: string }
  'payments.reconcile': { limit?: number }
  'orders.fulfill': { orderId: string }
  'orders.notify': { orderId: string }
  'publishing.payout.instruct': {
    /**
     * The recorded distribution. The handler reads the allocations back rather
     * than trusting amounts carried in the payload: a job sitting in the queue
     * must not instruct a payment from a stale snapshot.
     */
    distributionId: string
  }
}

export type JobPayload<N extends JobName> = JobPayloads[N]

/** Queues let slow media work run on its own workers without starving email. */
export const QUEUE_NAMES = ['default', 'media', 'mail'] as const
export type QueueName = (typeof QUEUE_NAMES)[number]

const QUEUE_BY_JOB: Record<JobName, QueueName> = {
  'audio.process': 'media',
  'audio.waveform': 'media',
  'email.deliver': 'mail',
  'notification.fanout': 'default',
  'rights.record.generate': 'default',
  'analytics.aggregate': 'default',
  'files.cleanup': 'default',
  'trending.recompute': 'default',
  'search.index.refresh': 'default',
  'payments.webhook.process': 'default',
  'publishing.webhook.process': 'default',
  'payments.reconcile': 'default',
  'orders.fulfill': 'default',
  'orders.notify': 'default',
  'publishing.payout.instruct': 'default',
}

export function queueForJob(name: JobName): QueueName {
  return QUEUE_BY_JOB[name]
}

export const DEFAULT_MAX_ATTEMPTS = 5

export interface BackoffOptions {
  baseMs: number
  factor: number
  maxMs: number
  /** 0–1. Fraction of the delay that may be added as random jitter. */
  jitterRatio?: number
}

export const DEFAULT_BACKOFF: BackoffOptions = {
  baseMs: 10_000,
  factor: 2,
  maxMs: 60 * 60 * 1000,
}

/**
 * Delay before retry number `attempt` (1 = the first retry, after one failed
 * run). Pure and deterministic unless a jitter ratio is supplied, so the
 * schedule can be asserted in tests.
 */
export function backoffDelayMs(attempt: number, options: BackoffOptions = DEFAULT_BACKOFF): number {
  const safeAttempt = Math.max(1, Math.floor(attempt))
  const raw = options.baseMs * options.factor ** (safeAttempt - 1)
  const capped = Math.min(raw, options.maxMs)
  const jitterRatio = options.jitterRatio ?? 0
  if (jitterRatio <= 0) return Math.round(capped)
  return Math.round(capped + capped * jitterRatio * Math.random())
}

export interface EnqueueOptions {
  /** Delay before the job becomes runnable. Ignored when `runAt` is given. */
  delayMs?: number
  runAt?: Date
  maxAttempts?: number
  /**
   * Stable id for de-duplication. Enqueuing the same id twice while the first
   * copy is still pending is a no-op rather than a second run.
   */
  jobId?: string
  backoff?: BackoffOptions
}

export interface EnqueuedJob {
  id: string
  name: JobName
  queue: QueueName
  runAt: Date
  maxAttempts: number
  /** False when a job with the same `jobId` was already pending. */
  created: boolean
}

export interface JobContext<N extends JobName = JobName> {
  id: string
  name: N
  queue: QueueName
  /** 1 on the first run. */
  attempt: number
  maxAttempts: number
  /** True on the final permitted attempt — the next failure dead-letters. */
  isLastAttempt: boolean
  /** Throw before a side effect when this attempt no longer owns its lease. */
  assertLease?: () => Promise<void>
  /** Aborted when heartbeat renewal fails or the lease expires. */
  signal?: AbortSignal
}

export type JobHandler<N extends JobName> = (
  payload: JobPayloads[N],
  context: JobContext<N>,
) => Promise<void>

export type JobHandlerRegistry = {
  [N in JobName]?: JobHandler<N>
}

export interface ProcessOptions {
  /** Defaults to every queue that the registered handlers cover. */
  queues?: QueueName[]
  concurrency?: number
  /** Database driver only: how often to look for due jobs. */
  pollIntervalMs?: number
  backoff?: BackoffOptions
  onError?: (error: unknown, context: JobContext) => void
}

export interface QueueRunner {
  stop(): Promise<void>
}

export interface DeadLetterJob {
  id: string
  name: string
  queue: string
  payload: unknown
  attempts: number
  lastError: string | null
  failedAt: Date | null
}

export type QueueDriverName = 'redis' | 'database'

export interface JobQueue {
  readonly driver: QueueDriverName

  enqueue<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    options?: EnqueueOptions,
  ): Promise<EnqueuedJob>

  /** `when` is an absolute Date or a delay in milliseconds. */
  schedule<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    when: Date | number,
    options?: Omit<EnqueueOptions, 'delayMs' | 'runAt'>,
  ): Promise<EnqueuedJob>

  process(handlers: JobHandlerRegistry, options?: ProcessOptions): Promise<QueueRunner>

  listDeadLetter(limit?: number): Promise<DeadLetterJob[]>

  /** Returns false when the job is gone or is not in a dead-letter state. */
  retryDeadLetter(id: string): Promise<boolean>

  close(): Promise<void>
}

export function resolveRunAt(options: EnqueueOptions | undefined, now: Date): Date {
  if (options?.runAt) return options.runAt
  if (options?.delayMs && options.delayMs > 0) return new Date(now.getTime() + options.delayMs)
  return now
}

export function handledJobNames(handlers: JobHandlerRegistry): JobName[] {
  return (Object.keys(handlers) as JobName[]).filter((name) => typeof handlers[name] === 'function')
}

export function queuesForHandlers(handlers: JobHandlerRegistry): QueueName[] {
  const queues = new Set<QueueName>()
  for (const name of handledJobNames(handlers)) queues.add(queueForJob(name))
  return [...queues]
}
