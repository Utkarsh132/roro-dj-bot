import { DatabaseQueue } from './db-queue'
import {
  type EnqueueOptions,
  type EnqueuedJob,
  type JobHandler,
  type JobHandlerRegistry,
  type JobName,
  type JobPayloads,
  type JobQueue,
} from './types'

export * from './types'
export { DatabaseQueue, resolveFailure, describeError } from './db-queue'

/**
 * PostgreSQL JobRecord is the sole authority for new work. Redis is deliberately
 * not selected by availability: an outage must never split producers/workers
 * between unrelated queues or lose an acknowledged job. Existing BullMQ jobs
 * remain untouched and are drained explicitly by the legacy migration worker.
 */
let queuePromise: Promise<JobQueue> | null = null

export function getQueue(): Promise<JobQueue> {
  if (!queuePromise) queuePromise = Promise.resolve(new DatabaseQueue())
  return queuePromise
}

/** Drop the cached driver. For tests and for the worker's shutdown path. */
export async function closeQueue(): Promise<void> {
  const pending = queuePromise
  queuePromise = null
  if (!pending) return
  const queue = await pending.catch(() => null)
  await queue?.close()
}

export async function enqueueJob<N extends JobName>(
  name: N,
  payload: JobPayloads[N],
  options?: EnqueueOptions,
): Promise<EnqueuedJob> {
  const queue = await getQueue()
  return queue.enqueue(name, payload, options)
}

export async function scheduleJob<N extends JobName>(
  name: N,
  payload: JobPayloads[N],
  when: Date | number,
  options?: Omit<EnqueueOptions, 'delayMs' | 'runAt'>,
): Promise<EnqueuedJob> {
  const queue = await getQueue()
  return queue.schedule(name, payload, when, options)
}

// ---------------------------------------------------------------------------
// Handler registry
// ---------------------------------------------------------------------------

/**
 * Handlers are registered rather than imported by the worker, so a team that
 * owns `audio.process` can ship its handler without touching the worker entry
 * point. Registering the same name twice replaces the previous handler and
 * warns — silent shadowing would be very hard to debug.
 */
const registry: JobHandlerRegistry = {}

export function registerJobHandler<N extends JobName>(name: N, handler: JobHandler<N>): void {
  if (registry[name]) {
    console.warn(`[queue] handler for "${name}" was replaced by a later registration.`)
  }
  registry[name] = handler as JobHandlerRegistry[N]
}

export function registerJobHandlers(handlers: JobHandlerRegistry): void {
  for (const name of Object.keys(handlers) as JobName[]) {
    const handler = handlers[name]
    if (handler) registerJobHandler(name, handler as JobHandler<typeof name>)
  }
}

export function getJobHandlers(): JobHandlerRegistry {
  return { ...registry }
}

export function hasJobHandler(name: JobName): boolean {
  return typeof registry[name] === 'function'
}

/** Test-only: forget every registered handler. */
export function clearJobHandlers(): void {
  for (const name of Object.keys(registry) as JobName[]) delete registry[name]
}
