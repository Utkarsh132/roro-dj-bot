import { json, mutation, requireAuthed } from '@/lib/api'
import { getTrackForViewer, publishTrack } from '@/server/services/track-service'

interface Params {
  slug: string
}

/**
 * Publishing is its own endpoint rather than `PATCH { status }`, so the
 * preconditions (a processed preview, at least one active licence tier) are
 * asserted by the one function that owns the transition.
 */
export const POST = mutation<Params>(async (_request, { params }) => {
  const { slug } = await params
  const actor = await requireAuthed()

  const track = await getTrackForViewer(actor, { slug })
  return json(await publishTrack(actor, track.id))
})
