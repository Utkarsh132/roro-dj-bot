import { json, mutation, readJson, readQuery, requireAuthed } from '@/lib/api'
import { cuid, strictObject } from '@/lib/validation'
import { follow, unfollow } from '@/server/services/network-service'

const bodySchema = strictObject({ userId: cuid })
const querySchema = strictObject({ userId: cuid })

export const POST = mutation(async (request) => {
  const { userId } = await readJson(request, bodySchema)
  const actor = await requireAuthed()
  // The follower is always the session. Blocks and self-follows are refused in
  // the service, and the operation is idempotent.
  return json(await follow(actor, userId))
})

export const DELETE = mutation(async (request) => {
  // Read from the query string: a DELETE body is not reliably sent by clients.
  const { userId } = readQuery(request, querySchema)
  const actor = await requireAuthed()
  return json(await unfollow(actor, userId))
})
