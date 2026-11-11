import { json, mutation, readJson, requireAuthed } from '@/lib/api'
import { optionalText, strictObject } from '@/lib/validation'
import { declineOffer } from '@/server/services/offer-service'

interface Params {
  id: string
}

const bodySchema = strictObject({
  reason: optionalText(500),
})

export const POST = mutation<Params>(async (request, { params }) => {
  const { id } = await params
  const { reason } = await readJson(request, bodySchema)
  const actor = await requireAuthed()
  return json(await declineOffer(actor, id, reason ?? undefined))
})
