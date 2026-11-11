import { json, mutation, readJson } from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import { cuid, strictObject, z } from '@/lib/validation'
import { addItem } from '@/server/services/cart-service'
import { ensureCartRef } from '../_cart'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { featureDisabled } from '@/lib/errors'

/**
 * What a buyer may name is *which* thing they want. There is no `priceMinor`,
 * `currency` or `sellerId` here — the service reads all three from the licence
 * option or service package it resolves.
 */
const bodySchema = strictObject({
  kind: z.enum(['TRACK_LICENCE', 'SERVICE_PACKAGE']),
  trackId: cuid.optional(),
  optionId: cuid.optional(),
  servicePackageId: cuid.optional(),
  quantity: z.number().int().min(1).max(20).optional(),
})

export const POST = mutation(async (request) => {
  // Gated server-side as well as in the UI. Hiding a button is not a control:
  // the endpoint is public, and anyone can post to it directly. While the
  // PAYMENTS flag is off this refuses, so no order can exist that the platform
  // is not able to settle.
  if (!(await isFeatureEnabled('PAYMENTS', await getCurrentUser()))) {
    throw featureDisabled('PAYMENTS')
  }

  const input = await readJson(request, bodySchema)
  const actor = await getCurrentUser()
  const ref = await ensureCartRef(actor)

  return json(await addItem(actor, { ...ref, ...input }))
})
