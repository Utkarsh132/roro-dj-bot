'use server'

import { revalidatePath } from 'next/cache'
import { requireUser } from '@/lib/auth'
import { toAppError } from '@/lib/errors'
import {
  createService,
  publishService,
  setPackages,
  type CreateServiceInput,
  type PackageInput,
} from '@/server/services/service-service'

/**
 * Creating a service listing.
 *
 * There is no HTTP route for services, so this is a server action. It calls the
 * same three service functions any other caller would: `createService` (which
 * refuses a non-seller and starts the listing as a DRAFT), `setPackages` (which
 * recomputes the advertised "from" price inside its own transaction) and
 * `publishService` (which refuses a listing with nothing priced).
 *
 * Nothing here accepts a status, a sellerId or a `fromPriceMinor` — all three
 * are derived server-side, and the form has no field for any of them.
 */

export interface CreateServiceResult {
  ok: boolean
  message: string
  slug?: string
  /** Which stage failed, so the form can point at the right section. */
  stage?: 'create' | 'packages' | 'publish'
  /** Set when the listing exists but is not yet live. */
  draftSlug?: string
}

export interface CreateServicePayload {
  service: CreateServiceInput
  /** Prices already converted to integer minor units by the form. */
  packages: PackageInput[]
}

export async function createServiceAction(
  payload: CreateServicePayload,
): Promise<CreateServiceResult> {
  const actor = await requireUser()

  let slug: string | undefined
  try {
    const service = await createService(actor, payload.service)
    slug = service.slug

    await setPackages(actor, service.id, payload.packages)
    await publishService(actor, service.id)

    revalidatePath('/services')
    return { ok: true, message: 'Your service is live.', slug: service.slug }
  } catch (error) {
    const message = toAppError(error).message
    // A listing that was created but could not be priced or published is not
    // thrown away; the producer is told it exists so they do not create a
    // duplicate by retrying.
    return {
      ok: false,
      message,
      stage: slug === undefined ? 'create' : 'packages',
      ...(slug ? { draftSlug: slug } : {}),
    }
  }
}
