import { created, json, mutation, queryFlag, readJson, readQuery, requireAuthed, route } from '@/lib/api'
import { cuid, strictObject, z } from '@/lib/validation'
import {
  getOrCreateDirectConversation,
  listConversations,
} from '@/server/services/conversation-service'

const querySchema = strictObject({
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  includeArchived: queryFlag.optional(),
})

const bodySchema = strictObject({
  recipientId: cuid,
})

export const GET = route(async (request) => {
  const query = readQuery(request, querySchema)
  const actor = await requireAuthed()
  return json(await listConversations(actor, query))
})

export const POST = mutation(async (request) => {
  const { recipientId } = await readJson(request, bodySchema)
  const actor = await requireAuthed()
  // Deduplicated server-side, and refused if either party blocked the other.
  return created(await getOrCreateDirectConversation(actor, recipientId))
})
