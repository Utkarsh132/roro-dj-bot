import { sha256Hex } from '@/lib/crypto'
import { getEnv } from '@/lib/env'
import { AppError, badRequest } from '@/lib/errors'
import { isCurrency, type Currency } from '@/lib/money'
import {
  buildSignatureHeader,
  isProviderEventType,
  verifySignedPayload,
  type CaptureInput,
  type CreatePaymentIntentInput,
  type PaymentIntentResult,
  type PaymentProvider,
  type ProviderEventType,
  type ProviderWebhookEvent,
  type RefundInput,
  type RefundResult,
  type SignatureVerification,
  type VerifyWebhookOptions,
} from './types'

/**
 * A fully working payment provider that needs no external account.
 *
 * This is not a mock that pretends everything succeeded. It has a real,
 * documented behaviour model, it issues references that carry their own
 * meaning, and it emits webhook payloads signed with the same HMAC scheme the
 * receiver verifies — so the whole money path (intent → webhook → order state →
 * refund) is genuinely exercisable offline, including the failure branches.
 *
 * Outcomes are a deterministic function of the input, never random:
 *
 *   * `metadata.simulate` = `succeed` | `decline` | `requires_action` wins if set.
 *   * otherwise an amount whose last two minor units are `13` (1.13, 59.13, …)
 *     is declined. Every other amount succeeds.
 *
 * The provider holds no state. A reference encodes the amount, currency and
 * disposition of the intent, so `retrieve`, `capture` and `refund` behave
 * identically across process restarts and across test workers. The consequence
 * is that `retrieve` reports the intent's deterministic disposition rather than
 * live capture state — the database is the authority on what was actually
 * captured, which is the correct division of responsibility anyway.
 */

export const SIMULATED_PROVIDER_NAME = 'simulated'

/** Amounts ending in these minor units are declined. */
const DECLINE_SUFFIX = 13

export type SimulatedOutcome = 'ok' | 'declined' | 'action'

const REF_PATTERN = /^sim_pi_(\d{1,12})_([A-Z]{3})_(ok|declined|action)_([0-9a-f]{8})$/

export function simulatedOutcomeFor(
  amountMinor: number,
  metadata?: Record<string, string>,
): SimulatedOutcome {
  const directive = metadata?.simulate
  if (directive === 'decline') return 'declined'
  if (directive === 'succeed') return 'ok'
  if (directive === 'requires_action') return 'action'
  return amountMinor % 100 === DECLINE_SUFFIX ? 'declined' : 'ok'
}

function digestOf(idempotencyKey: string): string {
  return sha256Hex(`simulated-provider:${idempotencyKey}`).slice(0, 8)
}

export function buildSimulatedRef(input: {
  amountMinor: number
  currency: Currency
  outcome: SimulatedOutcome
  idempotencyKey: string
}): string {
  return `sim_pi_${input.amountMinor}_${input.currency}_${input.outcome}_${digestOf(input.idempotencyKey)}`
}

export interface DecodedSimulatedRef {
  amountMinor: number
  currency: Currency
  outcome: SimulatedOutcome
  digest: string
}

export function decodeSimulatedRef(providerRef: string): DecodedSimulatedRef {
  const match = REF_PATTERN.exec(providerRef)
  if (!match) {
    throw badRequest('Unknown payment reference.', { providerRef })
  }
  const [, amount, currency, outcome, digest] = match
  if (!isCurrency(currency)) {
    throw badRequest('Unsupported currency on payment reference.', { providerRef })
  }
  return {
    amountMinor: Number.parseInt(amount, 10),
    currency,
    outcome: outcome as SimulatedOutcome,
    digest,
  }
}

function assertChargeable(input: CreatePaymentIntentInput): void {
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw badRequest('A payment amount must be a positive whole number of minor units.', {
      amountMinor: input.amountMinor,
    })
  }
  if (!input.idempotencyKey) {
    throw badRequest('A payment intent requires an idempotency key.')
  }
}

// ---------------------------------------------------------------------------
// Webhook production
// ---------------------------------------------------------------------------

export interface SimulatedWebhookInput {
  type: ProviderEventType
  providerRef: string
  amountMinor: number
  currency: Currency
  refundedMinor?: number
  failureReason?: string | null
  /** Defaults to the configured webhook secret, i.e. a genuinely valid signature. */
  secret?: string
  /** Unix seconds. Defaults to now; set it to build a deliberately stale delivery. */
  timestampSeconds?: number
  /** Defaults to a value derived from the event, so a redelivery repeats its id. */
  eventId?: string
}

export interface SimulatedWebhookDelivery {
  eventId: string
  body: string
  signatureHeader: string
}

/**
 * Build a signed delivery exactly as an external provider would send it.
 * Used by local development, the seed script and tests to drive the real
 * receiver — nothing here bypasses signature verification.
 */
export function buildSimulatedWebhook(input: SimulatedWebhookInput): SimulatedWebhookDelivery {
  const secret = input.secret ?? getEnv().payments.webhookSecret
  if (!secret) {
    throw new AppError('INTERNAL', 'PAYMENT_WEBHOOK_SECRET is not configured.')
  }

  const created = input.timestampSeconds ?? Math.floor(Date.now() / 1000)
  const eventId =
    input.eventId ??
    `sim_evt_${sha256Hex(`${input.type}:${input.providerRef}:${input.refundedMinor ?? 0}:${created}`).slice(0, 24)}`

  const body = JSON.stringify({
    id: eventId,
    type: input.type,
    created,
    data: {
      providerRef: input.providerRef,
      amountMinor: input.amountMinor,
      currency: input.currency,
      refundedMinor: input.refundedMinor ?? 0,
      failureReason: input.failureReason ?? null,
    },
  })

  return { eventId, body, signatureHeader: buildSignatureHeader(body, secret, created) }
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

class SimulatedPaymentProvider implements PaymentProvider {
  readonly name = 'simulated' as const

  async createPaymentIntent(input: CreatePaymentIntentInput): Promise<PaymentIntentResult> {
    assertChargeable(input)
    const outcome = simulatedOutcomeFor(input.amountMinor, input.metadata)
    const providerRef = buildSimulatedRef({
      amountMinor: input.amountMinor,
      currency: input.currency,
      outcome,
      idempotencyKey: input.idempotencyKey,
    })

    return {
      providerRef,
      // A declined card still produces an intent; it fails at capture, which is
      // how real providers behave and is what the failure path must exercise.
      status: 'requires_payment',
      amountMinor: input.amountMinor,
      currency: input.currency,
      clientSecret: `${providerRef}_secret_${digestOf(`${input.idempotencyKey}:secret`)}`,
      ...(outcome === 'action'
        ? { nextAction: { type: 'redirect' as const, url: `${getEnv().appUrl}/checkout/simulated/${providerRef}` } }
        : {}),
      raw: { provider: 'simulated', paymentId: input.paymentId, purpose: input.purpose, outcome },
    }
  }

  async capture(input: CaptureInput): Promise<PaymentIntentResult> {
    const decoded = decodeSimulatedRef(input.providerRef)
    const amountMinor = input.amountMinor ?? decoded.amountMinor
    if (amountMinor > decoded.amountMinor) {
      throw badRequest('Cannot capture more than the authorised amount.', {
        providerRef: input.providerRef,
        amountMinor,
      })
    }

    const declined = decoded.outcome === 'declined'
    return {
      providerRef: input.providerRef,
      status: declined ? 'failed' : 'succeeded',
      amountMinor,
      currency: decoded.currency,
      ...(declined ? { failureReason: 'card_declined' } : {}),
      raw: { provider: 'simulated', captured: !declined },
    }
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const decoded = decodeSimulatedRef(input.providerRef)
    if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw badRequest('A refund amount must be a positive whole number of minor units.')
    }
    // The provider only knows the authorised amount; the cap against what was
    // actually captured (and already refunded) is enforced in the payment
    // service, which is the only component that knows the whole history.
    if (input.amountMinor > decoded.amountMinor) {
      throw badRequest('Cannot refund more than the captured amount.', {
        providerRef: input.providerRef,
        amountMinor: input.amountMinor,
      })
    }

    return {
      refundRef: `sim_re_${digestOf(input.idempotencyKey)}`,
      providerRef: input.providerRef,
      amountMinor: input.amountMinor,
      currency: decoded.currency,
      status: 'succeeded',
      raw: { provider: 'simulated', reason: input.reason ?? null },
    }
  }

  async retrieve(providerRef: string): Promise<PaymentIntentResult> {
    const decoded = decodeSimulatedRef(providerRef)
    return {
      providerRef,
      status: decoded.outcome === 'declined' ? 'failed' : 'requires_payment',
      amountMinor: decoded.amountMinor,
      currency: decoded.currency,
      raw: { provider: 'simulated', outcome: decoded.outcome },
    }
  }

  verifyWebhookSignature(
    rawBody: string,
    signatureHeader: string | null | undefined,
    options: VerifyWebhookOptions,
  ): SignatureVerification {
    return verifySignedPayload(rawBody, signatureHeader, options)
  }

  parseWebhookEvent(rawBody: string): ProviderWebhookEvent {
    let payload: unknown
    try {
      payload = JSON.parse(rawBody)
    } catch {
      throw badRequest('Webhook body is not valid JSON.')
    }

    const root = asRecord(payload)
    const data = asRecord(root?.data)
    if (!root || !data) throw badRequest('Webhook payload has an unexpected shape.')

    const { id, type, created } = root
    const { providerRef, amountMinor, currency, refundedMinor, failureReason } = data

    if (typeof id !== 'string' || id === '') throw badRequest('Webhook event is missing an id.')
    if (!isProviderEventType(type)) throw badRequest('Unsupported webhook event type.', { type })
    if (typeof providerRef !== 'string' || providerRef === '') {
      throw badRequest('Webhook event is missing a payment reference.')
    }
    if (!Number.isInteger(amountMinor)) throw badRequest('Webhook event has a non-integer amount.')
    if (typeof currency !== 'string' || !isCurrency(currency)) {
      throw badRequest('Webhook event has an unsupported currency.')
    }
    if (typeof created !== 'number' || !Number.isFinite(created)) {
      throw badRequest('Webhook event is missing a timestamp.')
    }

    return {
      id,
      type,
      providerRef,
      amountMinor: amountMinor as number,
      currency,
      refundedMinor: Number.isInteger(refundedMinor) ? (refundedMinor as number) : 0,
      failureReason: typeof failureReason === 'string' ? failureReason : null,
      occurredAt: new Date(created * 1000),
      raw: payload,
    }
  }
}

export const simulatedProvider: PaymentProvider = new SimulatedPaymentProvider()
