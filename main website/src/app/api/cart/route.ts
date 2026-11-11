import { countryCodeSchema, json, mutation, noContent, readQuery, route } from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { clearCart, getCartWithTotals } from '@/server/services/cart-service'
import { EMPTY_CART_VIEW, cartRefFor } from './_cart'

const querySchema = strictObject({
  // Only a tax preview; the binding assessment happens at checkout.
  countryCode: countryCodeSchema.optional(),
  vatId: z.string().trim().max(32).optional(),
})

export const GET = route(async (request) => {
  const query = readQuery(request, querySchema)
  const actor = await getCurrentUser()
  const ref = await cartRefFor(actor)

  if (!actor && !ref.guestToken) return json(EMPTY_CART_VIEW)

  // Every line is repriced against the live tier on this read: a cart left open
  // for a week cannot lock in last week's price.
  return json(
    await getCartWithTotals(actor, {
      guestToken: ref.guestToken,
      countryCode: query.countryCode ?? null,
      vatId: query.vatId ?? null,
    }),
  )
})

export const DELETE = mutation(async () => {
  const actor = await getCurrentUser()
  const ref = await cartRefFor(actor)

  if (!actor && !ref.guestToken) return noContent()

  await clearCart(actor, ref)
  return noContent()
})
