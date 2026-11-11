import { AppError, badRequest } from '@/lib/errors'
import { isCurrency } from '@/lib/money'
import {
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
 * Stripe adapter — structure only.
 *
 * The `stripe` SDK is not a dependency of this project and no Stripe account is
 * configured, so every method that would perform a network call throws instead
 * of pretending to have charged someone. Two methods are real, because they are
 * pure functions over Stripe's documented wire format and need no SDK:
 * `verifyWebhookSignature` (the `Stripe-Signature` header is `t=…,v1=…` HMAC-
 * SHA256 over `<t>.<rawBody>`) and `parseWebhookEvent`.
 *
 * WIRING THIS UP LATER (each step is small and local to this file):
 *   1. `npm i stripe`, then `import Stripe from 'stripe'`.
 *   2. Add a `payments.stripe` section to `src/lib/env.ts` (lead-owned) holding
 *      `secretKey`, `webhookSecret` and `publishableKey`, and read it from
 *      `stripeCredentials()` below instead of `process.env`.
 *   3. Replace each `throw unavailable(...)` with the single SDK call named in
 *      the comment directly above it. The argument shapes already match.
 *
 * Nothing outside this file has to change: services depend on `PaymentProvider`.
 */

export const STRIPE_PROVIDER_NAME = 'stripe'

interface StripeCredentials {
  secretKey: string
  webhookSecret: string
}

/**
 * Credentials are read from `process.env` here rather than from `env.ts`
 * because `env.ts` (lead-owned) has no Stripe section yet. This is the single
 * place to change when it gains one.
 */
export function stripeCredentials(): StripeCredentials {
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim() ?? ''
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? ''

  const missing: string[] = []
  if (!secretKey) missing.push('STRIPE_SECRET_KEY')
  if (!webhookSecret) missing.push('STRIPE_WEBHOOK_SECRET')

  if (missing.length > 0) {
    throw new AppError(
      'PAYMENT_FAILED',
      'Card payments are not available: this deployment has no Stripe credentials configured.',
      { logDetail: { provider: 'stripe', missing } },
    )
  }
  return { secretKey, webhookSecret }
}

function unavailable(operation: string, sdkCall: string): AppError {
  return new AppError(
    'NOT_IMPLEMENTED',
    'Card payments are not available on this deployment yet.',
    {
      logDetail: {
        provider: 'stripe',
        operation,
        reason: 'The stripe SDK is not installed; this adapter is structure only.',
        wireUp: sdkCall,
      },
    },
  )
}

const STRIPE_EVENT_MAP: Record<string, ProviderEventType> = {
  'payment_intent.processing': 'payment.processing',
  'payment_intent.succeeded': 'payment.succeeded',
  'payment_intent.payment_failed': 'payment.failed',
  'payment_intent.canceled': 'payment.cancelled',
  'charge.refunded': 'payment.refunded',
  'charge.refund.updated': 'payment.refunded',
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe' as const

  async createPaymentIntent(input: CreatePaymentIntentInput): Promise<PaymentIntentResult> {
    // Credentials are checked first so a misconfigured deployment reports the
    // missing variable by name rather than a generic "not implemented".
    stripeCredentials()
    void input
    // stripe.paymentIntents.create(
    //   { amount, currency, metadata: { paymentId, purpose }, automatic_payment_methods: { enabled: true } },
    //   { idempotencyKey },
    // )
    throw unavailable('createPaymentIntent', 'stripe.paymentIntents.create')
  }

  async capture(input: CaptureInput): Promise<PaymentIntentResult> {
    stripeCredentials()
    void input
    // stripe.paymentIntents.capture(providerRef, { amount_to_capture: amountMinor })
    throw unavailable('capture', 'stripe.paymentIntents.capture')
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    stripeCredentials()
    void input
    // stripe.refunds.create({ payment_intent: providerRef, amount: amountMinor }, { idempotencyKey })
    throw unavailable('refund', 'stripe.refunds.create')
  }

  async retrieve(providerRef: string): Promise<PaymentIntentResult> {
    stripeCredentials()
    void providerRef
    // stripe.paymentIntents.retrieve(providerRef)
    throw unavailable('retrieve', 'stripe.paymentIntents.retrieve')
  }

  /**
   * Real implementation. Stripe's scheme is HMAC-SHA256 over `<t>.<payload>`
   * with the raw body, which is exactly what `verifySignedPayload` does, so
   * this needs no SDK. `options.secret` must be the Stripe endpoint secret
   * (`whsec_…`), not the platform webhook secret.
   */
  verifyWebhookSignature(
    rawBody: string,
    signatureHeader: string | null | undefined,
    options: VerifyWebhookOptions,
  ): SignatureVerification {
    const secret = options.secret || (process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? '')
    return verifySignedPayload(rawBody, signatureHeader, { ...options, secret })
  }

  /**
   * Real implementation: a projection of Stripe's event envelope onto our
   * provider-neutral shape. Unmapped event types are rejected rather than
   * guessed at, so a new Stripe event can never be silently mis-handled.
   */
  parseWebhookEvent(rawBody: string): ProviderWebhookEvent {
    let payload: unknown
    try {
      payload = JSON.parse(rawBody)
    } catch {
      throw badRequest('Webhook body is not valid JSON.')
    }

    const root = asRecord(payload)
    const object = asRecord(asRecord(root?.data)?.object)
    if (!root || !object) throw badRequest('Webhook payload has an unexpected shape.')

    const id = root.id
    const stripeType = root.type
    if (typeof id !== 'string' || id === '') throw badRequest('Webhook event is missing an id.')
    if (typeof stripeType !== 'string') throw badRequest('Webhook event is missing a type.')

    const type = STRIPE_EVENT_MAP[stripeType]
    if (!isProviderEventType(type)) throw badRequest('Unsupported webhook event type.', { stripeType })

    // A charge event carries the intent id in `payment_intent`; an intent event
    // is itself the reference.
    const providerRef =
      typeof object.payment_intent === 'string' ? object.payment_intent : (object.id as string)
    if (typeof providerRef !== 'string' || providerRef === '') {
      throw badRequest('Webhook event is missing a payment reference.')
    }

    const amountMinor = typeof object.amount === 'number' ? object.amount : null
    if (amountMinor === null || !Number.isInteger(amountMinor)) {
      throw badRequest('Webhook event has a non-integer amount.')
    }

    const currencyRaw = typeof object.currency === 'string' ? object.currency.toUpperCase() : ''
    if (!isCurrency(currencyRaw)) throw badRequest('Webhook event has an unsupported currency.')

    const created = typeof root.created === 'number' ? root.created : null
    if (created === null) throw badRequest('Webhook event is missing a timestamp.')

    const lastError = asRecord(object.last_payment_error)

    return {
      id,
      type,
      providerRef,
      amountMinor,
      currency: currencyRaw,
      refundedMinor: typeof object.amount_refunded === 'number' ? object.amount_refunded : 0,
      failureReason: typeof lastError?.code === 'string' ? lastError.code : null,
      occurredAt: new Date(created * 1000),
      raw: payload,
    }
  }
}

export const stripeProvider: PaymentProvider = new StripePaymentProvider()
