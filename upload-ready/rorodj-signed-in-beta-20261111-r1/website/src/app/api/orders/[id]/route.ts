import { json, requireAuthed, route } from '@/lib/api'
import { getOrder } from '@/server/services/order-service'

interface Params {
  id: string
}

export const GET = route<Params>(async (_request, { params }) => {
  const { id } = await params
  const actor = await requireAuthed()
  // Authorisation is the service's: a party to the order, or staff.
  return json(await getOrder(actor, id))
})
