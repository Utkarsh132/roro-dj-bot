import { json, mutation, readJson } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { cuid, strictObject, z } from '@/lib/validation'
import { setAvatar, setBanner } from '@/server/services/profile-service'

/**
 * Attach an already-uploaded image to the caller's own profile.
 *
 * Only an asset id crosses the boundary. The profile service checks that the
 * asset belongs to the actor, so a guessed or borrowed id cannot put someone
 * else's picture — or a private one — on a profile.
 */
const bodySchema = strictObject({
  slot: z.enum(['avatar', 'cover']),
  assetId: cuid,
})

export const POST = mutation(async (request) => {
  const actor = await requireUser()
  const { slot, assetId } = await readJson(request, bodySchema)

  await (slot === 'avatar' ? setAvatar(actor, assetId) : setBanner(actor, assetId))

  return json({ ok: true, slot })
})
