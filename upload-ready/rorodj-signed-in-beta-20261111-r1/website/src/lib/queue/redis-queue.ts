import { Queue as BullQueue, Worker as BullWorker, type Job } from 'bullmq'
import { getEnv } from '@/lib/env'
import { AppError } from '@/lib/errors'
import {
  DEFAULT_BACKOFF,
  DEFAULT_MAX_ATTEMPTS,
  QUEUE_NAMES,
  queueForJob,
  queuesForHandlers,
  resolveRunAt,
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
 * Legacy BullMQ driver for explicit migration/draining only. New work always
 * uses PostgreSQL; availability must never select independent authorities.
 *
 * BullMQ's own retry/backoff and its `failed` set give us retries and the
 * dead-letter state for free: a job that exhausts `attempts` stays in `failed`
 * and is never redelivered, which is exactly the DEAD status the database
 * driver models by hand.
 *
 * The connection is created here rather than reused from `lib/redis.ts`,
 * because BullMQ's blocking worker connection requires
 * `maxRetriesPerRequest: null` and the shared client deliberately fails fast.
 */

const QUEUE_PREFIX = 'roro'

type LooseHandler = (payload: never, context: JobContext) => Promise<void>

function connectionOptions(url: string) {
  return { url, maxRetriesPerRequest: null }
}

export class RedisJobQueue implements JobQueue {
  readonly driver = 'redis' as const

  private readonly url: string
  private readonly queues = new Map<QueueName, BullQueue>()
  private readonly workers: BullWorker[] = []

  constructor(url?: string) {
    const redisUrl = url ?? getEnv().redisUrl
    if (!redisUrl) {
      throw new AppError('INTERNAL', 'The Redis queue driver requires REDIS_URL.')
    }
    this.url = redisUrl
  }

  private queueFor(name: QueueName): BullQueue {
    const existing = this.queues.get(name)
    if (existing) return existing
    const created = new BullQueue(name, {
      connection: connectionOptions(this.url),
      prefix: QUEUE_PREFIX,
      defaultJobOptions: {
        // Keep a bounded history so the failed set stays usable as a
        // dead-letter view without growing without bound.
        removeOnComplete: { count: 1_000 },
        removeOnFail: { count: 5_000 },
      },
    })
    created.on('error', (error) => {
      console.error('[queue] redis queue error', { queue: name, error: error.message })
    })
    this.queues.set(name, created)
    return created
  }

  async enqueue<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    options: EnqueueOptions = {},
  ): Promise<EnqueuedJob> {
    const now = new Date()
    const runAt = resolveRunAt(options, now)
    const queue = queueForJob(name)
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
    const backoff = options.backoff ?? DEFAULT_BACKOFF
    const delay = Math.max(0, runAt.getTime() - now.getTime())
    const bull = this.queueFor(queue)

    if (options.jobId) {
      // BullMQ silently returns the existing job when a custom id is reused, so
      // check first rather than reporting a duplicate as newly created.
      const existing = await bull.getJob(options.jobId)
      if (existing) {
        return { id: options.jobId, name, queue, runAt, maxAttempts, created: false }
      }
    }

    const job = await bull.add(name, payload, {
      delay,
      attempts: maxAttempts,
      backoff: { type: 'exponential', delay: backoff.baseMs },
      ...(options.jobId ? { jobId: options.jobId } : {}),
    })

    return {
      id: String(job.id),
      name,
      queue,
      runAt,
      maxAttempts,
      created: true,
    }
  }

  async schedule<N extends JobName>(
    name: N,
    payload: JobPayloads[N],
    when: Date | number,
    options: Omit<EnqueueOptions, 'delayMs' | 'runAt'> = {},
  ): Promise<EnqueuedJob> {
    const runAt = when instanceof Date ? when : new Date(Date.now() + when)
    return this.enqueue(name, payload, { ...options, runAt })
  }

  async process(handlers: JobHandlerRegistry, options: ProcessOptions = {}): Promise<QueueRunner> {
    const queues = options.queues ?? queuesForHandlers(handlers)

    for (const queueName of queues) {
      const worker = new BullWorker(
        queueName,
        async (job: Job) => {
          const name = job.name as JobName
          const handler = handlers[name] as unknown as LooseHandler | undefined
          const maxAttempts = job.opts.attempts ?? DEFAULT_MAX_ATTEMPTS
          const context: JobContext = {
            id: String(job.id),
            name,
            queue: queueName,
            attempt: job.attemptsMade + 1,
            maxAttempts,
            isLastAttempt: job.attemptsMade + 1 >= maxAttempts,
          }
          if (!handler) {
            throw new AppError('INTERNAL', `No handler registered for job "${job.name}".`)
          }
          try {
            await handler(job.data as never, context)
          } catch (error) {
            options.onError?.(error, context)
            throw error
          }
        },
        {
          connection: connectionOptions(this.url),
          prefix: QUEUE_PREFIX,
          concurrency: options.concurrency ?? 4,
        },
      )

      worker.on('failed', (job, error) => {
        console.error('[queue] job failed', {
          id: job?.id,
          name: job?.name,
          attempt: job?.attemptsMade,
          deadLettered: job ? job.attemptsMade >= (job.opts.attempts ?? DEFAULT_MAX_ATTEMPTS) : false,
          error: error.message,
        })
      })
      worker.on('error', (error) => {
        console.error('[queue] worker error', { queue: queueName, error: error.message })
      })

      this.workers.push(worker)
    }

    return {
      stop: async () => {
        await Promise.all(this.workers.map((worker) => worker.close()))
        this.workers.length = 0
      },
    }
  }

  async listDeadLetter(limit = 50): Promise<DeadLetterJob[]> {
    const out: DeadLetterJob[] = []
    for (const queueName of QUEUE_NAMES) {
      const failed = await this.queueFor(queueName).getFailed(0, limit - 1)
      for (const job of failed) {
        const attempts = job.attemptsMade
        const maxAttempts = job.opts.attempts ?? DEFAULT_MAX_ATTEMPTS
        // Jobs with retries left are transient failures, not dead letters.
        if (attempts < maxAttempts) continue
        out.push({
          id: String(job.id),
          name: job.name,
          queue: queueName,
          payload: job.data,
          attempts,
          lastError: job.failedReason ?? null,
          failedAt: job.finishedOn ? new Date(job.finishedOn) : null,
        })
      }
    }
    return out.slice(0, limit)
  }

  async retryDeadLetter(id: string): Promise<boolean> {
    for (const queueName of QUEUE_NAMES) {
      const job = await this.queueFor(queueName).getJob(id)
      if (!job) continue
      if (!(await job.isFailed())) return false
      await job.retry()
      return true
    }
    return false
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()))
    this.workers.length = 0
    await Promise.all([...this.queues.values()].map((queue) => queue.close()))
    this.queues.clear()
  }
}
