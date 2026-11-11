import { json, mutation, readJson } from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { removeItem, updateQuantity } from '@/server/services/cart-service'
import { cartRefFor } from '../../_cart'

interface Params {
  id: string
}

const patchSchema = strictObject({
  quantity: z.number().int().min(1).max(20),
})

export const PATCH = mutation<Params>(async (request, { params }) => {
  const { id } = await params
  const input = await readJson(request, patchSchema)
  const actor = await getCurrentUser()
  const ref = await cartRefFor(actor)

  // The item id is scoped to the resolved cart, so one basket's id cannot be
  // used to touch another's line.
  return json(await updateQuantity(actor, { ...ref, itemId: id, quantity: input.quantity }))
})

export const DELETE = mutation<Params>(async (_request, { params }) => {
  const { id } = await params
  const actor = await getCurrentUser()
  const ref = await cartRefFor(actor)

  return json(await removeItem(actor, { ...ref, itemId: id }))
})
