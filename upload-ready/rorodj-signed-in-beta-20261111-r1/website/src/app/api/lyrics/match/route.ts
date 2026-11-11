import { json, mutation, readJson } from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { strictObject, z } from '@/lib/validation'
import { MAX_LYRIC_LENGTH, MIN_LYRIC_LENGTH } from '@/lib/lyrics'
import { matchLyrics } from '@/server/services/lyrics-service'
import { resolveAssetUrls } from '@/lib/asset-url'

/**
 * Analyse pasted lyrics and return matching beats and producers.
 *
 * A POST rather than a GET because lyrics are unreleased work: putting them in
 * a query string would write them into server logs, browser history and any
 * proxy in between. They are analysed for this request and never stored.
 */
const bodySchema = strictObject({
  lyrics: z.string().min(MIN_LYRIC_LENGTH).max(MAX_LYRIC_LENGTH),
})

export const POST = mutation(async (request) => {
  const actor = await getCurrentUser()
  const { lyrics } = await readJson(request, bodySchema)
  const result = await matchLyrics(actor, lyrics)

  // Asset ids are resolved here so the client never has to ask a second time.
  const urls = await resolveAssetUrls([
    ...result.beats.flatMap((beat) => [beat.artworkAssetId, beat.previewAssetId]),
    ...result.producers.map((producer) => producer.avatarAssetId),
  ])

  return json({
    analysis: result.analysis,
    limitations: result.limitations,
    beats: result.beats.map((beat) => ({
      ...beat,
      artworkUrl: beat.artworkAssetId ? (urls.get(beat.artworkAssetId) ?? null) : null,
      previewUrl: beat.previewAssetId ? (urls.get(beat.previewAssetId) ?? null) : null,
    })),
    producers: result.producers.map((producer) => ({
      ...producer,
      avatarUrl: producer.avatarAssetId ? (urls.get(producer.avatarAssetId) ?? null) : null,
    })),
  })
})
