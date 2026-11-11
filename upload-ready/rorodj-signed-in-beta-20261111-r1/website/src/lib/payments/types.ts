import { createHmac } from 'node:crypto'
import { safeEqual } from '@/lib/crypto'
import type { Currency } from '@/lib/money'
import type { PaymentPurpose } from '@/generated/prisma'

/**
 * The payment provider contract.
 *
 * Roro never talks to a PSP directly from a service: it talks to a
 * `PaymentProvider`. That keeps the money rules (which live in
 * `src/server/services/payment-service.ts`) testable offline and makes the
 * difference between "simulated" and "stripe" a configuration choice rather
 * than a code change.
 *
 * The webhook wire format lives in this file rather than in `webhook.ts`
 * because both sides need it — the simulated provider signs payloads with it
 * and the receiver verifies them with it — and putting it here keeps the
 * provider adapters and the receiver free of an import cycle.
 */

// ---------------------------------------------------------------------------
// Provider vocabulary
// ---------------------------------------------------------------------------

export type PaymentProviderName = 'simulated' | 'stripe'

/**
 * Provider-side status, deliberately distinct from the `PaymentStatus` enum in
 * the database. A provider never sets our status directly; the payment service
 * maps it, so an unexpected provider value can never write an invalid state.
 */
export type ProviderPaymentStatus =
  | 'requires_payment'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type ProviderEventType =
  | 'payment.processing'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'payment.cancelled'
  | 'payment.refunded'

export const PROVIDER_EVENT_TYPES: readonly ProviderEventType[] = [
  'payment.processing',
  'payment.succeeded',
  'payment.failed',
  'payment.cancelled',
  'payment.refunded',
]

export function isProviderEventType(value: unknown): value is ProviderEventType {
  return typeof value === 'string' && (PROVIDER_EVENT_TYPES as readonly string[]).includes(value)
}

// ---------------------------------------------------------------------------
// Requests and results
// ---------------------------------------------------------------------------

export interface CreatePaymentIntentInput {
  /** Our `Payment.id`, echoed back on every event so we can reconcile. */
  paymentId: string
  /**
   * Deterministically derived from the thing being paid for. Sent to the
   * provider as well as stored, so a double-submit cannot create two charges
   * on either side.
   */
  idempotencyKey: string
  amountMinor: number
  currency: Currency
  purpose: PaymentPurpose
  description?: string
  /** Low-cardinality, non-sensitive context only. Never card data. */
  metadata?: Record<string, string>
}

export interface PaymentIntentResult {
  providerRef: string
  status: ProviderPaymentStatus
  amountMinor: number
  currency: Currency
  /** Handed to the client SDK to complete the payment. Never a secret at rest. */
  clientSecret?: string
  nextAction?: { type: 'redirect'; url: string }
  failureReason?: string
  raw: unknown
}

export interface CaptureInput {
  providerRef: string
  /** Omitted means capture the full authorised amount. */
  amountMinor?: number
}

export interface RefundInput {
  providerRef: string
  amountMinor: number
  reason?: string
  /** Prevents the provider from issuing the same refund twice on a retry. */
  idempotencyKey: string
}

export interface RefundResult {
  refundRef: string
  providerRef: string
  amountMinor: number
  currency: Currency
  status: 'succeeded' | 'pending' | 'failed'
  raw: unknown
}

export interface ProviderWebhookEvent {
  /** Provider-assigned event id. Half of the `(provider, eventId)` idempotency key. */
  id: string
  type: ProviderEventType
  providerRef: string
  amountMinor: number
  currency: Currency
  /** Cumulative refunded total as the provider sees it, for refund events. */
  refundedMinor: number
  failureReason: string | null
  occurredAt: Date
  raw: unknown
}

export interface VerifyWebhookOptions {
  /** Shared signing secret. The receiver passes `env.payments.webhookSecret`. */
  secret: string
  toleranceSeconds?: number
  /** Injectable clock, so an expiry test does not need to wait. */
  nowSeconds?: number
}

export type SignatureFailureReason =
  | 'no_secret'
  | 'missing'
  | 'malformed'
  | 'expired'
  | 'mismatch'

export type SignatureVerification =
  | { ok: true; timestampSeconds: number }
  | { ok: false; reason: SignatureFailureReason }

export interface PaymentProvider {
  readonly name: PaymentProviderName

  createPaymentIntent(input: CreatePaymentIntentInput): Promise<PaymentIntentResult>
  capture(input: CaptureInput): Promise<PaymentIntentResult>
  refund(input: RefundInput): Promise<RefundResult>
  retrieve(providerRef: string): Promise<PaymentIntentResult>

  /** Pure and side-effect free: it must be safe to call before any DB write. */
  verifyWebhookSignature(
    rawBody: string,
    signatureHeader: string | null | undefined,
    options: VerifyWebhookOptions,
  ): SignatureVerification

  /** Only ever called on a body whose signature already verified. */
  parseWebhookEvent(rawBody: string): ProviderWebhookEvent
}

// ---------------------------------------------------------------------------
// Webhook wire format
// ---------------------------------------------------------------------------

/**
 * `t=<unix seconds>,v1=<hex hmac>` — the same shape Stripe uses, so the two
 * adapters verify identically and a provider swap does not change the receiver.
 *
 * The timestamp is part of the signed material (`<t>.<rawBody>`), which is what
 * makes a captured delivery unreplayable once it falls outside the tolerance
 * window: an attacker cannot move `t` forward without invalidating `v1`.
 */
export const WEBHOOK_SIGNATURE_VERSION = 'v1'

/** Five minutes, matching common PSP guidance for clock skew plus retry lag. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300

export function computeWebhookSignature(
  rawBody: string,
  secret: string,
  timestampSeconds: number,
): string {
  return createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`).digest('hex')
}

export function buildSignatureHeader(
  rawBody: string,
  secret: string,
  timestampSeconds: number,
): string {
  const signature = computeWebhookSignature(rawBody, secret, timestampSeconds)
  return `t=${timestampSeconds},${WEBHOOK_SIGNATURE_VERSION}=${signature}`
}

export function parseSignatureHeader(
  header: string,
): { timestampSeconds: number; signatures: string[] } | null {
  let timestampSeconds: number | null = null
  const signatures: string[] = []

  for (const part of header.split(',')) {
    const index = part.indexOf('=')
    if (index === -1) return null
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (key === 't') {
      if (!/^\d{1,15}$/.test(value)) return null
      timestampSeconds = Number.parseInt(value, 10)
    } else if (key === WEBHOOK_SIGNATURE_VERSION) {
      // A provider may send several signatures during a secret rotation.
      if (!/^[0-9a-f]{64}$/i.test(value)) return null
      signatures.push(value.toLowerCase())
    }
    // Unknown schemes (a future v2) are ignored rather than rejected.
  }

  if (timestampSeconds === null || signatures.length === 0) return null
  return { timestampSeconds, signatures }
}

/**
 * Verify a signed webhook body. Never throws: the caller decides what an
 * invalid signature means, and a thrown error would be a channel for telling
 * an attacker which check failed.
 */
export function verifySignedPayload(
  rawBody: string,
  signatureHeader: string | null | undefined,
  options: VerifyWebhookOptions,
): SignatureVerification {
  const { secret, toleranceSeconds = DEFAULT_WEBHOOK_TOLERANCE_SECONDS } = options
  if (!secret) return { ok: false, reason: 'no_secret' }
  if (!signatureHeader || signatureHeader.trim() === '') return { ok: false, reason: 'missing' }

  const parsed = parseSignatureHeader(signatureHeader)
  if (!parsed) return { ok: false, reason: 'malformed' }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  // Both directions: a far-future timestamp is as suspicious as a stale one.
  if (Math.abs(nowSeconds - parsed.timestampSeconds) > toleranceSeconds) {
    return { ok: false, reason: 'expired' }
  }

  const expected = computeWebhookSignature(rawBody, secret, parsed.timestampSeconds)
  // Constant-time compare: a byte-by-byte early exit would leak the expected
  // digest one character at a time.
  const matched = parsed.signatures.some((candidate) => safeEqual(candidate, expected))
  return matched ? { ok: true, timestampSeconds: parsed.timestampSeconds } : { ok: false, reason: 'mismatch' }
}
