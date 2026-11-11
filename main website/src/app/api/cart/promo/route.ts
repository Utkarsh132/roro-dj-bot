import { json, mutation, readJson } from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { applyPromoCode, removePromoCode } from '@/server/services/cart-service'
import { cartRefFor } from '../_cart'

/**
 * The client names a code, never a discount. Validity, window, redemption cap
 * and the amount it is worth are all decided server-side.
 */
const bodySchema = strictObject({
  code: z.string().trim().toUpperCase().min(2).max(40),
})

export const POST = mutation(async (request) => {
  const { code } = await readJson(request, bodySchema)
  const actor = await getCurrentUser()
  const ref = await cartRefFor(actor)

  return json(await applyPromoCode(actor, { ...ref, code }))
})

export const DELETE = mutation(async () => {
  const actor = await getCurrentUser()
  const ref = await cartRefFor(actor)

  return json(await removePromoCode(actor, ref))
})
