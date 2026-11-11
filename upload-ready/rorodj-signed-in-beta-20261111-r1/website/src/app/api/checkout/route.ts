import { countryCodeSchema, created, mutation, readJson, requireAuthed, withRateLimit } from '@/lib/api'
import { optionalText, strictObject, z } from '@/lib/validation'
import { createOrderFromCart } from '@/server/services/order-service'
import { createOrderPayment } from '@/server/services/payment-service'
import { settleSimulatedPayment } from '@/server/services/simulated-settlement'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { featureDisabled } from '@/lib/errors'
import { getCurrentUser } from '@/lib/auth'

/**
 * Turn the signed-in buyer's cart into an order.
 *
 * The body carries billing details and nothing else. Every price, the discount,
 * the tax and the platform fee are recomputed inside
 * `createOrderFromCart` from the live licence tiers — the cart's stored
 * `priceMinor` is treated as a hint to re-verify, and the client's idea of a
 * total is never read at all.
 */
const bodySchema = strictObject({
  billingName: optionalText(120),
  billingCountry: countryCodeSchema.nullable().optional(),
  vatId: z.string().trim().max(32).nullable().optional(),
})

export const POST = mutation(async (request) => {
  // Gated server-side as well as in the UI. Hiding a button is not a control:
  // the endpoint is public, and anyone can post to it directly. While the
  // PAYMENTS flag is off this refuses, so no order can exist that the platform
  // is not able to settle.
  if (!(await isFeatureEnabled('PAYMENTS', await getCurrentUser()))) {
    throw featureDisabled('PAYMENTS')
  }

  const actor = await requireAuthed()
  await withRateLimit('checkout:create', actor.id)

  const input = await readJson(request, bodySchema)

  const order = await createOrderFromCart(actor, input)

  // Placing an order is not paying for it. `createOrderFromCart` deliberately
  // writes status NEW and never touches the provider, so the intent has to be
  // opened separately — this call is what produces a providerRef at all.
  const { intent } = await createOrderPayment(actor, { orderId: order.order.id })

  // With a real provider the story ends here and its webhook finishes the job.
  // Under PAYMENT_PROVIDER=simulated nobody was ever going to send that
  // webhook, so orders sat at NEW forever: nothing in the buyer's library,
  // nothing in the seller's sales, and no error anywhere, because nothing had
  // failed — it was waiting for a message that could not arrive. This delivers
  // the callback the simulated provider owes, through the same verified route a
  // real one would use. Declines stay declined: the outcome is already encoded
  // in the ref.
  const settlement = await settleSimulatedPayment(intent.providerRef)

  return created({ ...order, settlement })
})
