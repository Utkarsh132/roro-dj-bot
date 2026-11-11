import { json, mutation, requireAuthed } from '@/lib/api'
import { acceptOffer } from '@/server/services/offer-service'

interface Params {
  id: string
}

/**
 * Accepting is a named transition, not a status write. The service checks that
 * the actor is the recipient, that the offer is still `SENT` and unexpired, and
 * creates the project and milestones in one transaction.
 */
export const POST = mutation<Params>(async (_request, { params }) => {
  const { id } = await params
  const actor = await requireAuthed()
  return json(await acceptOffer(actor, id))
})
