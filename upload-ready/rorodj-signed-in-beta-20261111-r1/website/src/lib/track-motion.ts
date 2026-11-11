import 'server-only'
import { db, type DbClient } from './db'
import { resolveAssetUrls } from './asset-url'

/**
 * Resolve animated covers for a set of tracks.
 *
 * Shared because five different pages build track cards, and each one having
 * its own copy of "select the motion asset, resolve its URL, work out whether
 * it is a video" is exactly how the notification links drifted into 404s.
 *
 * One query and one batch URL resolution for the whole page, not one per card.
 */

export interface TrackMotion {
  url: string
  kind: 'video' | 'animated-image'
}

export async function resolveTrackMotion(
  trackIds: string[],
  client: DbClient = db,
): Promise<Map<string, TrackMotion>> {
  const result = new Map<string, TrackMotion>()
  if (trackIds.length === 0) return result

  const rows = await client.track.findMany({
    where: { id: { in: trackIds }, motionAssetId: { not: null } },
    select: {
      id: true,
      motionAssetId: true,
      // The mime type decides which element renders it: an MP4 needs <video>,
      // an animated WebP is just an <img>. Reading it from the asset rather
      // than guessing from the URL means a change to storage key naming cannot
      // silently break playback.
      motionAsset: { select: { mimeType: true, status: true } },
    },
  })

  // A still-processing or failed asset has no usable object behind it yet, so
  // the card falls back to the static artwork rather than to a broken element.
  const ready = rows.filter((row) => row.motionAsset?.status === 'READY')
  const urls = await resolveAssetUrls(ready.map((row) => row.motionAssetId))

  for (const row of ready) {
    const url = row.motionAssetId ? urls.get(row.motionAssetId) : undefined
    if (!url) continue
    result.set(row.id, {
      url,
      kind: row.motionAsset?.mimeType.startsWith('video/') ? 'video' : 'animated-image',
    })
  }

  return result
}
