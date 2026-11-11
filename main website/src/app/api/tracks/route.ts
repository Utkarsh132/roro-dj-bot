import { created, json, mutation, readJson, readQuery, requireAuthed, route } from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { createTrack, listTracks } from '@/server/services/track-service'
import { createTrackSchema, listTracksSchema, toListTracksInput } from './_schemas'

export const GET = route(async (request) => {
  const query = readQuery(request, listTracksSchema)
  const viewer = await getCurrentUser()
  // Requesting a non-published status is allowed to ask; the service decides
  // whether this viewer may see it.
  return json(await listTracks(viewer, toListTracksInput(query)))
})

export const POST = mutation(async (request) => {
  const actor = await requireAuthed()
  const input = await readJson(request, createTrackSchema)
  // Ownership is the session's, not the body's. New tracks start as drafts.
  return created(await createTrack(actor, input))
})
