import { json, mutation, noContent, readJson, requireAuthed, route } from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { deleteTrack, getTrackForViewer, updateTrack } from '@/server/services/track-service'
import { updateTrackSchema } from '../_schemas'

interface Params {
  slug: string
}

export const GET = route<Params>(async (_request, { params }) => {
  const { slug } = await params
  const viewer = await getCurrentUser()
  // Drafts, unlisted and archived tracks resolve only for their owner — the
  // service decides, so an unauthorised slug is a 404 rather than a leak.
  return json(await getTrackForViewer(viewer, { slug }))
})

export const PATCH = mutation<Params>(async (request, { params }) => {
  const { slug } = await params
  const actor = await requireAuthed()
  const input = await readJson(request, updateTrackSchema)

  const track = await getTrackForViewer(actor, { slug })
  return json(await updateTrack(actor, track.id, input))
})

export const DELETE = mutation<Params>(async (_request, { params }) => {
  const { slug } = await params
  const actor = await requireAuthed()

  const track = await getTrackForViewer(actor, { slug })
  await deleteTrack(actor, track.id)
  return noContent()
})
