import { json, mutation, requireAuthed } from '@/lib/api'
import { withdrawOffer } from '@/server/services/offer-service'

interface Params {
  id: string
}

/** Only the sender may withdraw, and only while the offer is still open. */
export const POST = mutation<Params>(async (_request, { params }) => {
  const { id } = await params
  const actor = await requireAuthed()
  return json(await withdrawOffer(actor, id))
})
