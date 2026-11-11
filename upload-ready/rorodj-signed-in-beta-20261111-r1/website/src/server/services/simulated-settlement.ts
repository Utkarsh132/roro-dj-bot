import 'server-only'
import { getEnv } from '@/lib/env'
import { currentProviderName } from '@/lib/payments'
import { buildSimulatedWebhook, decodeSimulatedRef } from '@/lib/payments/simulated-provider'
import { processWebhookEvent, verifyAndRecordWebhook } from '@/lib/payments/webhook'

/**
 * Deliver the callback a real payment provider would have sent.
 *
 * ## The bug this fixes
 *
 * Checkout created an `Order` at status `NEW` and a `Payment` at
 * `REQUIRES_PAYMENT`, and then nothing else ever happened. Fulfilment — issuing
 * licences, crediting the seller, notifying both sides — hangs off
 * `onPaymentSucceeded`, which only runs once a verified `payment.succeeded`
 * webhook has moved the order to `PAID`. With a real provider that webhook
 * arrives. With `PAYMENT_PROVIDER=simulated` nobody was ever going to send one,
 * so every order sat at `NEW` forever: buyers saw nothing in their library,
 * sellers saw nothing in their sales, and no error was raised anywhere because
 * nothing had actually failed. It was simply waiting for a message that could
 * not come.
 *
 * ## Why it is done this way
 *
 * The tempting fix is to mark the order paid directly from checkout. That would
 * be wrong: it creates a second path to fulfilment that skips signature
 * verification, skips the idempotency and replay handling in
 * `verifyAndRecordWebhook`, and skips the `WebhookEvent` audit row. The
 * simulated provider would then be exercising code the real one never touches,
 * which is precisely backwards for a demo — the demo is the thing that proves
 * the real path works.
 *
 * So this builds a properly signed delivery and pushes it through exactly the
 * route the provider's own POST would take. The only difference from production
 * is who called it.
 *
 * The outcome is not chosen here. It is already encoded in the `providerRef`
 * that `createPaymentIntent` produced, so a declined card stays declined and the
 * failure path is exercised rather than papered over.
 */

export interface SimulatedSettlement {
  delivered: boolean
  /** Absent when nothing was delivered. */
  eventType?: 'payment.succeeded' | 'payment.failed'
  reason?: string
}

export async function settleSimulatedPayment(providerRef: string): Promise<SimulatedSettlement> {
  // Never in front of a real provider. If this somehow ran against Stripe it
  // would be forging settlement events.
  if (currentProviderName() !== 'simulated') {
    return { delivered: false, reason: 'provider is not simulated' }
  }
  if (!getEnv().payments.webhookSecret) {
    // buildSimulatedWebhook would throw; a checkout should not 500 because a
    // demo convenience is unconfigured.
    return { delivered: false, reason: 'no webhook secret configured' }
  }

  let decoded
  try {
    decoded = decodeSimulatedRef(providerRef)
  } catch {
    return { delivered: false, reason: 'unrecognised provider reference' }
  }

  // 'action' means the intent wants a redirect the buyer has not completed.
  // Settling it here would be inventing an authorisation that never happened.
  if (decoded.outcome === 'action') {
    return { delivered: false, reason: 'intent requires further action' }
  }

  const eventType = decoded.outcome === 'declined' ? 'payment.failed' : 'payment.succeeded'

  const delivery = buildSimulatedWebhook({
    type: eventType,
    providerRef,
    amountMinor: decoded.amountMinor,
    currency: decoded.currency,
    ...(eventType === 'payment.failed' ? { failureReason: 'Simulated card declined.' } : {}),
  })

  const recorded = await verifyAndRecordWebhook(delivery.body, delivery.signatureHeader)
  // A redelivery is a no-op, exactly as it would be from a real provider
  // retrying. The event id is derived from the ref and type, so calling this
  // twice for one payment settles it once.
  if (recorded.status === 'PROCESSED') {
    return { delivered: false, eventType, reason: 'already settled' }
  }

  await processWebhookEvent(recorded.webhookEventId)
  return { delivered: true, eventType }
}
