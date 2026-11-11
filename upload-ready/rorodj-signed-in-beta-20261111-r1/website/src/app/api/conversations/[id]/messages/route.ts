import { created, json, mutation, readJson, readQuery, requireAuthed, route, withRateLimit } from '@/lib/api'
import { cuid, optionalText, strictObject, z } from '@/lib/validation'
import { listMessages, sendMessage } from '@/server/services/conversation-service'

interface Params {
  id: string
}

const querySchema = strictObject({
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
})

/**
 * `kind` is restricted to what a person can actually author. `SYSTEM` is the
 * platform's own voice and `OFFER` is written by the offer service when an
 * offer is sent — accepting either here would let a client forge a message that
 * the UI renders as coming from Roro, or an offer with no offer behind it.
 */
const bodySchema = strictObject({
  kind: z.enum(['TEXT', 'ATTACHMENT']).optional(),
  body: optionalText(5_000),
  assetIds: z.array(cuid).max(10).optional(),
})

export const GET = route<Params>(async (request, { params }) => {
  const { id } = await params
  const query = readQuery(request, querySchema)
  const actor = await requireAuthed()
  // Participation is asserted inside the service.
  return json(await listMessages(actor, id, query))
})

export const POST = mutation<Params>(async (request, { params }) => {
  const { id } = await params
  const actor = await requireAuthed()
  await withRateLimit('message:send', actor.id)

  const input = await readJson(request, bodySchema)
  return created(await sendMessage(actor, id, input))
})
