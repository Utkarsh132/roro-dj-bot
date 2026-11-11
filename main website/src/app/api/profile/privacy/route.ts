import { json, mutation, readJson } from '@/lib/api'
import { requireUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { updateProfile } from '@/server/services/profile-service'

/**
 * Switch the account between public and private.
 *
 * Private gates the social surface only — posts, stories, and the
 * follower-facing side of a profile. Beats and services stay visible to
 * everyone, because this is a marketplace before it is a social network and
 * hiding a seller's catalogue from buyers would defeat the point of listing it.
 *
 * Enforcement is not here. The visibility predicate in feed-service reads the
 * flag on every query, so flipping it covers everything already posted rather
 * than only what comes next — the flag is the state, this route just sets it.
 */
const bodySchema = strictObject({ isPrivate: z.boolean() })

export const POST = mutation(async (request) => {
  const user = await requireUser()
  const { isPrivate } = await readJson(request, bodySchema)
  await updateProfile(user, { isPrivate })
  return json({ isPrivate })
})
