import { mutation, noContent } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { deleteStory } from '@/server/services/story-service'

export const DELETE = mutation<{ id: string }>(async (_request, { params }) => {
  const actor = await requireUser()
  const { id } = await params
  await deleteStory(actor, id)
  return noContent()
})
