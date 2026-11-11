import 'server-only'
import { db } from '@/lib/db'

/**
 * The cheapest active licence tier per track, as ids only.
 *
 * A beat card's "add to cart" needs something to add, and the tier it should add
 * is the entry tier. Resolving it here keeps the price out of the browser
 * entirely: the card sends the id back, and the cart service reads the price,
 * currency and seller from the same row. One batched query per grid, never one
 * per card.
 */
export async function cheapestLicenceOptionIds(
  trackIds: string[],
): Promise<Map<string, string>> {
  if (trackIds.length === 0) return new Map()

  const options = await db.trackLicenceOption.findMany({
    where: { trackId: { in: trackIds }, isActive: true },
    // Descending, so the last row written into the map for a track is its
    // cheapest one.
    orderBy: { priceMinor: 'desc' },
    select: { id: true, trackId: true },
  })

  return new Map(options.map((option) => [option.trackId, option.id]))
}
