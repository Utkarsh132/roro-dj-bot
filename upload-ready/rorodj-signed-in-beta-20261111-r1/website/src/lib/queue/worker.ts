/**
 * Job worker — `npx tsx --conditions=react-server src/lib/queue/worker.ts`.
 *
 * The `--conditions=react-server` flag is required. Handlers here import server
 * services that start with `import 'server-only'`, a package published to throw
 * on import unless resolved through that export condition; without the flag the
 * worker exits at start-up with "This module cannot be imported from a Client
 * Component module".
 *
 * The worker owns no business logic. It loads whatever handler modules exist,
 * fails startup for missing implementations, and runs the durable PostgreSQL
 * queue. Redis legacy work must be drained explicitly before rollout.
 *
 * Handlers are registered, not imported here, so the team that owns
 * `audio.process` can ship it without editing this file:
 *
 *     // src/server/jobs/index.ts
 *     import { registerJobHandler } from '@/lib/queue'
 *     registerJobHandler('audio.process', async (payload, ctx) => { … })
 *
 * Flags:
 *   --strict          fail unimplemented jobs instead of no-oping them
 *   --queues=a,b      only process these queues
 *   --concurrency=N   jobs in flight per queue (default 4)
 */

import type { JobHandlerRegistry, JobName, QueueName } from './types'

// Modules that may register handlers. Missing ones are skipped: this list is a
// convention, not a hard dependency, so the worker still starts in a checkout
// where those slices do not exist yet.
const OPTIONAL_HANDLER_MODULES = ['@/server/jobs']

interface Args {
  strict: boolean
  queues?: QueueName[]
  concurrency: number
}

function parseArgs(argv: string[]): Args {
  const strict = argv.includes('--strict')
  const queuesArg = argv.find((arg) => arg.startsWith('--queues='))
  const concurrencyArg = argv.find((arg) => arg.startsWith('--concurrency='))
  return {
    strict,
    queues: queuesArg
      ? (queuesArg.slice('--queues='.length).split(',').filter(Boolean) as QueueName[])
      : undefined,
    concurrency: concurrencyArg
      ? Math.max(1, Number.parseInt(concurrencyArg.slice('--concurrency='.length), 10) || 4)
      : 4,
  }
}

/** Load .env for a standalone process. Absent in production, where the
 * environment is supplied by the platform. */
async function loadDotenv(): Promise<void> {
  if (process.env.DATABASE_URL) return
  try {
    await import('dotenv/config')
  } catch {
    // dotenv is a dev dependency; a production image simply has real env vars.
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  await loadDotenv()

  const {
    JOB_NAMES,
    getJobHandlers,
    getQueue,
    registerJobHandler,
    hasJobHandler,
    closeQueue,
    queueForJob,
  } = await import('./index')

  for (const specifier of OPTIONAL_HANDLER_MODULES) {
    try {
      await import(specifier)
      console.info(`[worker] loaded handlers from ${specifier}`)
    } catch (error) {
      throw new Error(`Required job handlers could not be loaded from ${specifier}.`, { cause: error })
    }
  }

  await registerOwnedHandlers(registerJobHandler)

  const unimplemented: JobName[] = JOB_NAMES.filter((name) => !hasJobHandler(name))
  if (unimplemented.length > 0) throw new Error(`Missing background job handlers: ${unimplemented.join(', ')}.`)

  const handlers: JobHandlerRegistry = getJobHandlers()
  const queue = await getQueue()

  console.info('[worker] starting', {
    driver: queue.driver,
    queues: args.queues ?? [...new Set(JOB_NAMES.map(queueForJob))],
    concurrency: args.concurrency,
    implemented: JOB_NAMES.filter((name) => !unimplemented.includes(name)),
    placeholders: unimplemented,
    mode: 'strict (every job must have an implementation)',
  })

  const runner = await queue.process(handlers, {
    queues: args.queues,
    concurrency: args.concurrency,
    onError: (error, context) => {
      console.error('[worker] handler error', {
        job: context.name,
        id: context.id,
        attempt: `${context.attempt}/${context.maxAttempts}`,
        error: error instanceof Error ? error.message : String(error),
      })
    },
  })

  // Stable minute IDs tolerate multiple workers. DB jobs are durable; Redis
  // remains optional for other features and never acknowledges new work.
  const reconciliationEnabled = process.env.RORO_RECONCILIATION_ENABLED !== '0'
  const uploadCleanupEnabled = process.env.RORO_UPLOAD_CLEANUP_ENABLED !== '0'
  const { scheduleUploadCleanup } = await import('@/server/services/resumable-upload-service')
  const { enqueueJob } = await import('./index')
  const recover = async () => {
    if (args.queues && !args.queues.includes('default')) return
    if (uploadCleanupEnabled) await scheduleUploadCleanup().catch(() => console.error('[worker] upload reconciliation scheduling unavailable'))
    if (reconciliationEnabled) await enqueueJob('payments.reconcile', { limit: 25 },
      { jobId: `financial-reconcile-${Math.floor(Date.now() / 60_000)}` })
      .catch(() => console.error('[worker] reconciliation scheduling unavailable'))
  }
  await recover()
  const recoveryTimer = setInterval(() => void recover(), 60_000)
  recoveryTimer.unref()

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.info(`[worker] ${signal} received, finishing in-flight jobs…`)
    clearInterval(recoveryTimer)
    await runner.stop()
    await closeQueue()
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

/**
 * Handlers that belong to this slice: email delivery and notification
 * fan-out. Everything else is somebody else's to register.
 */
async function registerOwnedHandlers(
  register: <N extends JobName>(
    name: N,
    handler: NonNullable<JobHandlerRegistry[N]>,
  ) => void,
): Promise<void> {
  const { deliverQueuedEmail } = await import('@/server/services/email-service')
  const { notifyMany } = await import('@/server/services/notification-service')
  const { instructPayoutForDistribution } = await import('@/server/services/publishing-service')
  const { NotificationGroup } = await import('@/generated/prisma')

  register('email.deliver', async (payload, context) => {
    await context.assertLease?.()
    await deliverQueuedEmail(payload)
  })

  register('notification.fanout', async (payload, context) => {
    await context.assertLease?.()
    const group = payload.notification.group
    if (!(group in NotificationGroup)) {
      throw new Error(`Unknown notification group "${group}".`)
    }
    await notifyMany(payload.userIds, {
      group: group as keyof typeof NotificationGroup,
      type: payload.notification.type,
      title: payload.notification.title,
      body: payload.notification.body,
      linkUrl: payload.notification.linkUrl,
      actorId: payload.notification.actorId,
      data: payload.notification.data,
    })
  })

  register('publishing.payout.instruct', async (payload, context) => {
    await context.assertLease?.()
    // Reads the allocations back from the database rather than trusting amounts
    // carried in the payload: a job that sat in the queue while a correction
    // landed must not instruct a payment from the stale figure.
    await instructPayoutForDistribution(payload.distributionId)
  })
}

main().catch((error) => {
  console.error('[worker] fatal', error)
  process.exit(1)
})
