import { db, Prisma, type DbClient } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { AppError, badRequest, forbidden, notFound } from '@/lib/errors'
import {
  applyProviderRefund,
  markPaymentCancelled,
  markPaymentFailed,
  markPaymentProcessing,
  markPaymentSucceeded,
  type ProviderSettlement,
} from '@/server/services/payment-service'
import { withWebhookLease } from '@/lib/webhook-lease'
import { DatabaseQueue } from '@/lib/queue/db-queue'
import { currentProviderName, getPaymentProvider } from './index'
import { onPaymentSucceeded } from '@/server/services/order-service'
import {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  type PaymentProviderName,
  type ProviderEventType,
  type ProviderWebhookEvent,
} from './types'

/**
 * Inbound payment webhooks.
 *
 * This is the only path by which the outside world changes payment state, so it
 * assumes every request is hostile until proved otherwise:
 *
 *   1. **Signature.** HMAC-SHA256 over the *raw* body — not a re-serialised
 *      parse of it, which would verify a different byte string than the one
 *      that was signed — keyed by `PAYMENT_WEBHOOK_SECRET`, compared in
 *      constant time (`safeEqual`, via `verifySignedPayload`). Unsigned,
 *      mis-signed and malformed headers are all rejected identically, so a
 *      prober learns nothing from the response.
 *   2. **Freshness.** The signed material includes the timestamp, so a captured
 *      "payment.succeeded" cannot be replayed later to mark another order paid:
 *      outside the tolerance window it is refused, and the timestamp cannot be
 *      moved without invalidating the signature.
 *   3. **Persistence before action.** The event is written to `WebhookEvent`
 *      before anything is done with it, and `(provider, eventId)` is unique.
 *      The database — not an in-memory set, which would not survive a restart
 *      and would not be shared between instances — is what makes a duplicate
 *      delivery a no-op. Processing then claims the row with a conditional
 *      status update, so two workers handling the same delivery at the same
 *      moment cannot both run the handler.
 *
 * The HTTP route is owned elsewhere; it should call `verifyAndRecordWebhook`
 * and then `processWebhookEvent`, and translate a thrown `AppError` into a
 * status code. Returning 2xx for an event that failed to process would tell the
 * provider not to retry.
 *
 * Note for a Stripe deployment: `PAYMENT_WEBHOOK_SECRET` must hold the endpoint
 * signing secret (`whsec_…`), since that is the key Stripe signs with.
 */

/** Header the receiver reads. Stripe sends `stripe-signature`; a route may map it. */
export const WEBHOOK_SIGNATURE_HEADER = 'x-roro-signature'

export type WebhookEventStatus = 'RECEIVED' | 'PROCESSING' | 'PROCESSED' | 'FAILED'

export interface VerifyWebhookRequestOptions {
  provider?: PaymentProviderName
  toleranceSeconds?: number
  /** Injectable clock for tests. */
  nowSeconds?: number
  client?: DbClient
}

export interface RecordedWebhook {
  /** `WebhookEvent.id` — pass this to `processWebhookEvent`. */
  webhookEventId: string
  /** The provider's event id. */
  eventId: string
  eventType: ProviderEventType
  /** True when this exact event was already stored by an earlier delivery. */
  isDuplicate: boolean
  status: string
}


/**
 * Verify a raw delivery and persist it. Never acts on the event — recording and
 * acting are separate so a handler crash cannot lose the fact that the event
 * arrived.
 */
export async function verifyAndRecordWebhook(
  rawBody: string,
  signatureHeader: string | null | undefined,
  options: VerifyWebhookRequestOptions = {},
): Promise<RecordedWebhook> {
  const client = options.client ?? db
  const providerName = options.provider ?? currentProviderName()
  const provider = getPaymentProvider(providerName)
  const secret = getEnv().payments.webhookSecret

  const verification = provider.verifyWebhookSignature(rawBody, signatureHeader, {
    secret,
    toleranceSeconds: options.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
    nowSeconds: options.nowSeconds,
  })

  if (!verification.ok) {
    if (verification.reason === 'no_secret') {
      // Our misconfiguration, not the caller's problem — but still never says so
      // in the response body.
      throw new AppError('INTERNAL', 'Webhook processing is not configured.', {
        logDetail: { provider: providerName, reason: 'PAYMENT_WEBHOOK_SECRET is empty' },
      })
    }
    // One message for every failure mode: which check failed is a hint we do
    // not owe an unauthenticated caller.
    throw forbidden('Webhook signature verification failed.', {
      provider: providerName,
      reason: verification.reason,
    })
  }

  // Parsed only after the signature holds, so unverified bytes never reach a
  // parser that does anything but reject them.
  const event = provider.parseWebhookEvent(rawBody)

  // INSERT ... ON CONFLICT DO NOTHING is essential inside an acceptance
  // transaction: catching a PostgreSQL unique error would leave it aborted.
  const created = await client.webhookEvent.createMany({ data: [{
    provider: providerName, eventId: event.id, eventType: event.type,
    signature: signatureHeader?.slice(0, 500) ?? null, rawBody,
    payload: event.raw as Prisma.InputJsonValue, status: 'RECEIVED',
  }], skipDuplicates: true })
  const record = await client.webhookEvent.findUnique({
    where: { provider_eventId: { provider: providerName, eventId: event.id } },
  })
  if (!record) throw notFound('Recorded webhook not found.')
  return { webhookEventId: record.id, eventId: record.eventId,
    eventType: record.eventType as ProviderEventType, isDuplicate: created.count === 0, status: record.status }

}

/** A 202 may be returned only after both the event and its job commit. */
export async function acceptPaymentWebhook(rawBody: string, signature: string | null | undefined,
  options: VerifyWebhookRequestOptions = {}): Promise<RecordedWebhook> {
  const client = options.client ?? db
  const accept = async (tx: DbClient) => {
    const recorded = await verifyAndRecordWebhook(rawBody, signature, { ...options, client: tx })
    if (recorded.status !== 'PROCESSED') {
      const queue = new DatabaseQueue({ client: tx })
      const jobId = `payment-webhook-${recorded.webhookEventId}`
      await queue.enqueue('payments.webhook.process', { webhookEventId: recorded.webhookEventId }, { jobId })
      // A newly verified provider redelivery is explicit authority to resume a
      // dead-letter attempt after repair. Keep one durable row and retry audit.
      await queue.retryDeadLetter(jobId)
    }
    return recorded
  }
  return '$transaction' in client ? client.$transaction(accept) : accept(client)
}

// ---------------------------------------------------------------------------
// Processing
// ---------------------------------------------------------------------------

export type WebhookHandler = (
  settlement: ProviderSettlement,
  client: DbClient,
) => Promise<{ changed: boolean }>

export type WebhookHandlers = Record<ProviderEventType, WebhookHandler>

/** Handlers are injectable so delivery semantics can be exercised in isolation. */
export const defaultWebhookHandlers: WebhookHandlers = {
  'payment.processing': (settlement, client) => markPaymentProcessing(settlement, client),
  'payment.succeeded': async (settlement, client) => {
    const result = await markPaymentSucceeded(settlement, client)
    // Payment settlement and fulfilment have separate durable checkpoints.
    // A retry after settlement must still resume a PAID, unfinished order.
    if (result.payment.orderId) await onPaymentSucceeded(result.payment.orderId, client)
    return result
  },
  'payment.failed': (settlement, client) => markPaymentFailed(settlement, client),
  'payment.cancelled': (settlement, client) => markPaymentCancelled(settlement, client),
  'payment.refunded': (settlement, client) => applyProviderRefund(settlement, client),
}

export interface ProcessWebhookOptions {
  client?: DbClient
  handlers?: WebhookHandlers
  /** Supplied only after verifying exact persisted bytes in the job path. */
  verifiedEvent?: ProviderWebhookEvent
  now?: () => Date
  leaseMs?: number
  assertJobLease?: () => Promise<void>
}

export interface ProcessWebhookResult {
  webhookEventId: string
  eventType: ProviderEventType | null
  /** `processed` ran a handler; `skipped` means another worker had it, or it was already done. */
  outcome: 'processed' | 'skipped' | 'busy'
  /** False when the handler decided the event was a no-op (a redelivery). */
  changed: boolean
}

/**
 * Act on a recorded event, exactly once.
 *
 * The claim is a conditional update from `RECEIVED`/`FAILED` to `PROCESSING`:
 * whichever transaction wins gets a row count of 1 and every other caller gets
 * 0 and stops. A failed attempt is left retryable — the provider will redeliver
 * the same event id, and the duplicate guard must not turn that retry into a
 * silent drop.
 */
export async function processWebhookEvent(
  webhookEventId: string,
  options: ProcessWebhookOptions = {},
): Promise<ProcessWebhookResult> {
  const client = options.client ?? db
  const handlers = options.handlers ?? defaultWebhookHandlers

  let eventType: ProviderEventType | null = null
  const leased = await withWebhookLease(webhookEventId, options, async (assertLease) => {
    const record = await client.webhookEvent.findUnique({ where: { id: webhookEventId } })
    if (!record) throw notFound('Webhook event not found.')
    const provider = getPaymentProvider(record.provider as PaymentProviderName)
    const event: ProviderWebhookEvent = options.verifiedEvent ?? provider.parseWebhookEvent(record.rawBody ?? JSON.stringify(record.payload))
    eventType = event.type
    const handler = handlers[event.type]
    if (!handler) throw badRequest('No handler for this webhook event type.')
    await assertLease()
    return await handler({ providerRef: event.providerRef, amountMinor: event.amountMinor,
      currency: event.currency, occurredAt: event.occurredAt, failureReason: event.failureReason,
      refundedMinor: event.refundedMinor }, client)
  })
  return { webhookEventId, eventType, outcome: leased.outcome,
    changed: leased.outcome === 'processed' ? leased.result.changed : false }

}

/**
 * A delayed job verifies the original signature at its recorded receipt time.
 * The HTTP receiver already enforced freshness then; using the worker clock
 * would reject every legitimate delivery queued for more than five minutes.
 * Reserialized JSON is never substituted for the original signed bytes.
 */
export async function processQueuedWebhookEvent(
  webhookEventId: string,
  options: Omit<ProcessWebhookOptions, 'verifiedEvent'> = {},
): Promise<ProcessWebhookResult> {
  const client = options.client ?? db
  const record = await client.webhookEvent.findUnique({ where: { id: webhookEventId } })
  if (!record) throw notFound('Webhook event not found.')
  if (record.status === 'PROCESSED') return processWebhookEvent(webhookEventId, options)
  try {
    if (!record.rawBody || record.rawBody.length > 1_048_576) {
      throw preconditionFailedForWebhook()
    }
    const provider = getPaymentProvider(record.provider as PaymentProviderName)
    const verification = provider.verifyWebhookSignature(record.rawBody, record.signature, {
      secret: getEnv().payments.webhookSecret,
      toleranceSeconds: DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
      nowSeconds: Math.floor(record.receivedAt.getTime() / 1000),
    })
    if (!verification.ok) throw forbidden('Stored webhook signature verification failed.')
    const event = provider.parseWebhookEvent(record.rawBody)
    if (event.id !== record.eventId || event.type !== record.eventType) {
      throw forbidden('Stored webhook identity verification failed.')
    }
    return await processWebhookEvent(webhookEventId, { ...options, verifiedEvent: event })
  } catch (error) {
    await client.webhookEvent.updateMany({
      where: { id: webhookEventId, status: { in: ['RECEIVED', 'FAILED'] } },
      data: { status: 'FAILED', error: 'Queued webhook verification or processing failed.' },
    }).catch(() => undefined)
    throw error
  }
}

function preconditionFailedForWebhook(): AppError {
  return new AppError('PRECONDITION_FAILED', 'This stored webhook lacks its original signed bytes and needs review.')
}
