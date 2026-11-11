import { mutation, noContent, requireAuthed } from '@/lib/api'
import { markRead } from '@/server/services/conversation-service'

interface Params {
  id: string
}

export const POST = mutation<Params>(async (_request, { params }) => {
  const { id } = await params
  const actor = await requireAuthed()
  // Marks the actor's own read cursor; participation is checked in the service.
  await markRead(actor, id)
  return noContent()
})
