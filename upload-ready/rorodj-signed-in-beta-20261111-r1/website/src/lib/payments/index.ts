import { getEnv } from '@/lib/env'
import { badRequest } from '@/lib/errors'
import { simulatedProvider } from './simulated-provider'
import { stripeProvider } from './stripe-provider'
import type { PaymentProvider, PaymentProviderName } from './types'

/**
 * Payment provider registry.
 *
 * Services never import a concrete provider — they call `getPaymentProvider()`
 * and get whichever adapter `PAYMENT_PROVIDER` selects. `env.ts` already
 * refuses to boot production with `simulated`, so the safety of that switch is
 * enforced at configuration time rather than here.
 */

const PROVIDERS: Record<PaymentProviderName, PaymentProvider> = {
  simulated: simulatedProvider,
  stripe: stripeProvider,
}

export function getPaymentProvider(name?: PaymentProviderName): PaymentProvider {
  const key = name ?? (getEnv().payments.provider as PaymentProviderName)
  const provider = PROVIDERS[key]
  if (!provider) throw badRequest('Unknown payment provider.', { provider: key })
  return provider
}

/** The provider name stored on a `Payment` row, for reconciliation and support. */
export function currentProviderName(): PaymentProviderName {
  return getEnv().payments.provider as PaymentProviderName
}

export {
  buildSignatureHeader,
  computeWebhookSignature,
  parseSignatureHeader,
  verifySignedPayload,
  isProviderEventType,
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  PROVIDER_EVENT_TYPES,
  WEBHOOK_SIGNATURE_VERSION,
} from './types'

export type {
  CaptureInput,
  CreatePaymentIntentInput,
  PaymentIntentResult,
  PaymentProvider,
  PaymentProviderName,
  ProviderEventType,
  ProviderPaymentStatus,
  ProviderWebhookEvent,
  RefundInput,
  RefundResult,
  SignatureFailureReason,
  SignatureVerification,
  VerifyWebhookOptions,
} from './types'

export {
  buildSimulatedWebhook,
  buildSimulatedRef,
  decodeSimulatedRef,
  simulatedOutcomeFor,
  simulatedProvider,
  SIMULATED_PROVIDER_NAME,
} from './simulated-provider'
export type { SimulatedOutcome, SimulatedWebhookDelivery, SimulatedWebhookInput } from './simulated-provider'

export { stripeProvider, stripeCredentials, STRIPE_PROVIDER_NAME } from './stripe-provider'
