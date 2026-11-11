import 'server-only'
import { db } from './db'

/**
 * Resolve public asset URLs for rendering.
 *
 * Only PUBLIC, READY assets are resolvable here. Anything private — masters,
 * stems, deliverables, dispute evidence — must go through a DownloadGrant and
 * a signed URL instead, so this deliberately refuses to return a path for them.
 *
 * Demo media is served straight from `public/`, so a storage key of
 * `demo-media/artwork/x.webp` becomes `/demo-media/artwork/x.webp`. Object
 * storage keys resolve through the asset route instead.
 */

function toPublicPath(storageKey: string, assetId: string): string {
  return storageKey.startsWith('demo-media/') ? `/${storageKey}` : `/api/assets/${assetId}`
}

/** Batch-resolve asset ids to URLs. Unknown or private ids are simply absent. */
export async function resolveAssetUrls(
  assetIds: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const ids = [...new Set(assetIds.filter((id): id is string => Boolean(id)))]
  if (ids.length === 0) return new Map()

  const assets = await db.asset.findMany({
    where: { id: { in: ids }, visibility: 'PUBLIC', status: 'READY' },
    select: { id: true, storageKey: true },
  })

  return new Map(assets.map((asset) => [asset.id, toPublicPath(asset.storageKey, asset.id)]))
}

export async function resolveAssetUrl(assetId: string | null | undefined): Promise<string | null> {
  if (!assetId) return null
  return (await resolveAssetUrls([assetId])).get(assetId) ?? null
}
