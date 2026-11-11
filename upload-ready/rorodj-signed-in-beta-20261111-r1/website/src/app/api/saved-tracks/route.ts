import { json, mutation, readJson, readQuery, requireAuthed } from '@/lib/api'
import { cuid, strictObject } from '@/lib/validation'
import { saveTrack, unsaveTrack } from '@/server/services/collection-service'

const bodySchema = strictObject({ trackId: cuid })
const querySchema = strictObject({ trackId: cuid })

export const POST = mutation(async (request) => {
  const { trackId } = await readJson(request, bodySchema)
  const actor = await requireAuthed()
  return json(await saveTrack(actor, trackId))
})

export const DELETE = mutation(async (request) => {
  const { trackId } = readQuery(request, querySchema)
  const actor = await requireAuthed()
  return json(await unsaveTrack(actor, trackId))
})
