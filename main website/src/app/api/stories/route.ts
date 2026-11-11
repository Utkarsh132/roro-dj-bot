import { created, json, mutation, readJson, route } from '@/lib/api'
import { getCurrentUser, requireUser } from '@/lib/auth'
import { optionalText, strictObject, z } from '@/lib/validation'
import { STORY_BACKGROUNDS, createStory, getStoryRails } from '@/server/services/story-service'

const bodySchema = strictObject({
  caption: optionalText(280),
  assetId: z.string().max(64).optional(),
  trackId: z.string().max(64).optional(),
  background: z.enum(STORY_BACKGROUNDS).optional(),
})

export const GET = route(async () => {
  const actor = await getCurrentUser()
  return json({ rails: await getStoryRails(actor) })
})

export const POST = mutation(async (request) => {
  const actor = await requireUser()
  const input = await readJson(request, bodySchema)
  const story = await createStory(actor, input)
  return created({ story })
})
