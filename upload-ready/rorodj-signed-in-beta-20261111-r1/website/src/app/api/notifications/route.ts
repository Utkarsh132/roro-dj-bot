import { json, queryFlag, readQuery, requireAuthed, route } from '@/lib/api'
import { strictObject, z } from '@/lib/validation'
import { getUnreadCounts, listNotifications } from '@/server/services/notification-service'
import { NOTIFICATION_GROUPS } from './_schemas'

const querySchema = strictObject({
  group: z.enum(NOTIFICATION_GROUPS).optional(),
  unreadOnly: queryFlag.optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  counts: queryFlag.optional(),
})

export const GET = route(async (request) => {
  const query = readQuery(request, querySchema)
  const actor = await requireAuthed()

  const page = await listNotifications(actor, {
    group: query.group,
    unreadOnly: query.unreadOnly,
    cursor: query.cursor,
    limit: query.limit,
  })

  if (!query.counts) return json(page)
  return json({ ...page, unread: await getUnreadCounts(actor) })
})
