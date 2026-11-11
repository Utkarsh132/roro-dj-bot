import 'server-only'
import { db, Prisma, type DbClient } from '@/lib/db'
import { getEnv } from '@/lib/env'
import { AppError, forbidden, notFound } from '@/lib/errors'
import { parseOrThrow } from '@/lib/validation'
import { verifySignedPayload } from '@/lib/payments/types'
import { royaltyWebhookSchema, type RoyaltyWebhookInput } from './schemas'
import {
  distributeRoyaltyLine,
  type DistributionOutcome,
} from '@/server/services/publishing-service'
import { DatabaseQueue } from '@/lib/queue/db-queue'
import { withWebhookLease } from '@/lib/webhook-lease'

/**
 * Inbound royalty webhooks from the publishing network.
 *
 * This is the only path by which money enters the publishing ledger, so it
 * assumes every request is hostile. It reuses the payment webhook's machinery
 * rather than growing a second one — `verifySignedPayload` for the signature,
 * the `WebhookEvent` table for delivery de-duplication — because two
 * implementations of "is this request genuine" is one more than can be kept
 * correct.
 *
 * Four properties, in the order they are established:
 *
 *   1. **Signature over the raw bytes.** HMAC-SHA256 keyed by
 *      `PAYMENT_WEBHOOK_SECRET`, compared in constant time, computed over the
 *      exact body received. A re-serialised parse would verify a different byte
 *      string than the one that was signed.
 *   2. **Freshness.** The timestamp is inside the signed material, so a
 *      captured statement cannot be replayed next quarter to pay it again.
 *   3. **Delivery de-duplication.** `(provider, eventId)` is unique in the
 *      database — not an in-memory set, which would not survive a restart and
 *      would not be shared between instances.
 *   4. **Line-level idempotency.** Independently of (3), each statement line is
 *      unique on `externalId`. Both guards are load-bearing: a network can send
 *      one line under two delivery ids, and can redeliver one id containing
 *      many lines. Only the second guard survives that first case.
 */

export const PUBLISHING_WEBHOOK_PROVIDER = 'publishing'
export const PUBLISHING_SIGNATURE_HEADER = 'x-roro-publishing-signature'

/**
 * How far out of date a delivery may be. Deliberately shorter than a payment
 * webhook's: royalty statements are batch-generated, not user-triggered, so
 * there is no interactive latency to accommodate.
 */
const TOLERANCE_SECONDS = 300

export interface RecordedPublishingWebhook {
  webhookEventId: string
  eventId: string
  isDuplicate: boolean
  status: string
  payload: RoyaltyWebhookInput
}


/**
 * Verify a delivery and persist it. Never acts on it — recording and acting are
 * separate so a crash mid-distribution cannot lose the fact that money arrived.
 */
export async function verifyAndRecordPublishingWebhook(
  rawBody: string,
  signatureHeader: string | null | undefined,
  options: { nowSeconds?: number; client?: DbClient } = {},
): Promise<RecordedPublishingWebhook> {
  const client = options.client ?? db
  const secret = getEnv().payments.webhookSecret

  const verification = verifySignedPayload(rawBody, signatureHeader, {
    secret,
    toleranceSeconds: TOLERANCE_SECONDS,
    nowSeconds: options.nowSeconds,
  })

  if (!verification.ok) {
    if (verification.reason === 'no_secret') {
      // Our misconfiguration, not the caller's — and still never said out loud
      // in the response body.
      throw new AppError('INTERNAL', 'Publishing webhook processing is not configured.', {
        logDetail: { reason: 'PAYMENT_WEBHOOK_SECRET is empty' },
      })
    }
    // One message for every failure mode. Which check failed is a hint we do
    // not owe an unauthenticated caller.
    throw forbidden('Webhook signature verification failed.', {
      provider: PUBLISHING_WEBHOOK_PROVIDER,
      reason: verification.reason,
    })
  }

  // Parsed only after the signature holds, so unverified bytes never reach a
  // parser that does anything but reject them.
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawBody)
  } catch {
    throw new AppError('BAD_REQUEST', 'Webhook body must be valid JSON.')
  }
  const payload = parseOrThrow(royaltyWebhookSchema, parsedJson)

  const created = await client.webhookEvent.createMany({ data: [{
    provider: PUBLISHING_WEBHOOK_PROVIDER, eventId: payload.eventId, eventType: payload.eventType,
    signature: signatureHeader?.slice(0, 500) ?? null, rawBody,
    payload: parsedJson as Prisma.InputJsonValue, status: 'RECEIVED',
  }], skipDuplicates: true })
  const record = await client.webhookEvent.findUnique({ where: {
    provider_eventId: { provider: PUBLISHING_WEBHOOK_PROVIDER, eventId: payload.eventId },
  } })
  if (!record) throw notFound('Recorded publishing webhook not found.')
  return { webhookEventId: record.id, eventId: record.eventId, isDuplicate: created.count === 0,
    status: record.status, payload }

}

export interface ProcessPublishingWebhookResult {
  webhookEventId: string
  outcome: 'processed' | 'skipped' | 'busy'
  distributions: DistributionOutcome[]
}

/**
 * Distribute every line in a recorded delivery, exactly once.
 *
 * The claim is a conditional update from `RECEIVED`/`FAILED` to `PROCESSING`:
 * whichever transaction wins gets a row count of 1 and every other caller stops.
 * A failure leaves the row `FAILED` and therefore retryable, because the network
 * will redeliver and the duplicate guard must not turn that retry into a silent
 * drop.
 *
 * Lines are distributed one at a time rather than in one large transaction. A
 * statement can carry hundreds of works, and one unmatchable line should not
 * roll back the ninety-nine that were fine — each line is atomic in itself,
 * which is the unit that matters.
 */
export async function processPublishingWebhook(
  webhookEventId: string,
  options: { client?: DbClient; now?: () => Date; leaseMs?: number; assertJobLease?: () => Promise<void>; verifiedPayload?: RoyaltyWebhookInput } = {},
): Promise<ProcessPublishingWebhookResult> {
  const client = options.client ?? db

  const leased = await withWebhookLease(webhookEventId, options, async (assertLease) => {
    const record = await client.webhookEvent.findUnique({ where: { id: webhookEventId } })
    if (!record) throw notFound('Webhook event not found.')
    const payload = options.verifiedPayload ?? parseOrThrow(royaltyWebhookSchema, record.payload)
    const distributions: DistributionOutcome[] = []
    for (const line of payload.lines) {
      await assertLease()
      const distribution = await distributeRoyaltyLine(line, client)
      distributions.push(distribution)
      // Retry duplicated lines too: a crash may have committed the ledger but
      // stopped before enqueuing its instruction. Stable IDs prevent duplicates.
      if (distribution.status === 'RECORDED') await new DatabaseQueue({ client }).enqueue(
        'publishing.payout.instruct', { distributionId: distribution.distributionId },
        { jobId: `publishing-payout-${distribution.distributionId}` },
      )
    }
    return distributions
  })
  return { webhookEventId, outcome: leased.outcome,
    distributions: leased.outcome === 'processed' ? leased.result : [] }
}

/** Receiver acknowledgement requires a durable event and job in one commit. */
export async function acceptPublishingWebhook(rawBody: string, signature: string | null | undefined,
  options: { nowSeconds?: number; client?: DbClient } = {}): Promise<RecordedPublishingWebhook> {
  const client = options.client ?? db
  const accept = async (tx: DbClient) => {
    const recorded = await verifyAndRecordPublishingWebhook(rawBody, signature, { ...options, client: tx })
    if (recorded.status !== 'PROCESSED') {
      const queue = new DatabaseQueue({ client: tx })
      const jobId = `publishing-webhook-${recorded.webhookEventId}`
      await queue.enqueue('publishing.webhook.process', { webhookEventId: recorded.webhookEventId }, { jobId })
      // A newly verified provider redelivery is explicit authority to resume a
      // dead-letter attempt after repair. Keep one durable row and retry audit.
      await queue.retryDeadLetter(jobId)
    }
    return recorded
  }
  return '$transaction' in client ? client.$transaction(accept) : accept(client)
}

export async function processQueuedPublishingWebhook(id: string,
  options: { client?: DbClient; assertJobLease?: () => Promise<void> } = {}): Promise<ProcessPublishingWebhookResult> {
  const client = options.client ?? db
  const record = await client.webhookEvent.findUnique({ where: { id } })
  if (!record || record.provider !== PUBLISHING_WEBHOOK_PROVIDER) throw notFound('Publishing webhook not found.')
  let verifiedPayload: RoyaltyWebhookInput | undefined
  if (record.status !== 'PROCESSED') {
    if (!record.rawBody) throw new AppError('PRECONDITION_FAILED', 'This historical webhook lacks its signed bytes and needs review.')
    const verified = verifySignedPayload(record.rawBody, record.signature, {
      secret: getEnv().payments.webhookSecret, toleranceSeconds: TOLERANCE_SECONDS,
      nowSeconds: Math.floor(record.receivedAt.getTime() / 1000),
    })
    if (!verified.ok) throw forbidden('Stored publishing webhook verification failed.')
    const payload = parseOrThrow(royaltyWebhookSchema, JSON.parse(record.rawBody))
    verifiedPayload = payload
    if (payload.eventId !== record.eventId || payload.eventType !== record.eventType) throw forbidden('Stored publishing identity changed.')
  }
  return processPublishingWebhook(id, { ...options, verifiedPayload })
}
