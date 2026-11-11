import 'server-only'
import type {
  PackageTier,
  Prisma,
  Service,
  ServiceImage,
  ServicePackage,
  ServiceStatus,
} from '@/generated/prisma'
import { canSell, isStaff, type SessionUser } from '@/lib/auth'
import { db, Prisma as PrismaNamespace, type DbClient } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '@/lib/errors'
import { slugify } from '@/lib/handles'
import { isCurrency, type Currency } from '@/lib/money'
import { withTransaction } from './auth-service'
import { indexEntity, removeFromIndex } from './search-service'

/**
 * Service listings — what a provider sells, and at what price.
 *
 * `Service.fromPriceMinor` is the number buyers browse and filter on, so it is
 * never written by a caller. It is recomputed from the cheapest active package
 * inside the same transaction that changes the packages, which is the only way
 * a listing cannot advertise a price it will not honour.
 *
 * Status is likewise never a field on an input shape: each transition is a named
 * function with its own preconditions, so "published" cannot be reached by
 * writing a value. Publishing asserts that there is something to buy.
 */

const SLUG_MAX = 70
const MAX_SLUG_ATTEMPTS = 30
const DEFAULT_PAGE_SIZE = 24
const MAX_PAGE_SIZE = 60
const MAX_TITLE_LENGTH = 140
const MAX_DESCRIPTION_LENGTH = 8_000
const MAX_PACKAGE_DELIVERABLES = 20
const MAX_IMAGES = 8
const MAX_DELIVERY_DAYS = 365
const MAX_REVISIONS = 20
const MIN_PRICE_MINOR = 100

const TIER_SETS: Record<'SINGLE' | 'TIERED', readonly PackageTier[]> = {
  SINGLE: ['SINGLE'],
  TIERED: ['BASIC', 'STANDARD', 'PREMIUM'],
}

export interface PageInput {
  cursor?: string
  limit?: number
}

export interface CursorPage<T> {
  items: T[]
  nextCursor: string | null
}

function pageSize(limit: number | undefined): number {
  return Math.min(Math.max(limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
}

// ---------------------------------------------------------------------------
// Slugs
// ---------------------------------------------------------------------------

export async function generateUniqueServiceSlug(
  title: string,
  client: DbClient = db,
  excludeServiceId?: string,
): Promise<string> {
  const base = slugify(title, SLUG_MAX) || 'service'

  for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
    const candidate =
      attempt === 0
        ? base
        : attempt < 20
          ? `${base.slice(0, SLUG_MAX - 4)}-${attempt + 1}`
          : `${base.slice(0, SLUG_MAX - 7)}-${Math.random().toString(36).slice(2, 8)}`

    const existing = await client.service.findUnique({
      where: { slug: candidate },
      select: { id: true },
    })
    if (!existing || existing.id === excludeServiceId) return candidate
  }

  throw conflict('Could not derive a unique link for this title. Try a different title.')
}

// ---------------------------------------------------------------------------
// Ownership
// ---------------------------------------------------------------------------

interface OwnedService {
  id: string
  status: ServiceStatus
  title: string
  slug: string
}

/**
 * Load a service the actor provides. Ownership lives in the `where` clause, so
 * another provider's id returns nothing rather than a row we then reject.
 */
async function requireOwnService(
  actor: SessionUser,
  serviceId: string,
  client: DbClient,
): Promise<OwnedService> {
  const service = await client.service.findFirst({
    where: { id: serviceId, providerId: actor.id, deletedAt: null },
    select: { id: true, status: true, title: true, slug: true },
  })
  if (!service) throw notFound('Service not found.')
  return service
}

// ---------------------------------------------------------------------------
// Create and edit
// ---------------------------------------------------------------------------

export interface CreateServiceInput {
  title: string
  category: string
  description: string
  genres?: string[]
  tags?: string[]
  deliveryDays?: number
  currency?: Currency
}

export type UpdateServiceInput = Partial<CreateServiceInput>

function cleanList(values: string[] | undefined, max: number): string[] | undefined {
  if (!values) return undefined
  const cleaned = [...new Set(values.map((value) => value.trim()).filter(Boolean))]
  return cleaned.slice(0, max)
}

function validateCore(input: UpdateServiceInput): void {
  if (input.title !== undefined && !input.title.trim()) {
    throw badRequest('A service needs a title.')
  }
  if (input.category !== undefined && !input.category.trim()) {
    throw badRequest('A service needs a category.')
  }
  if (input.description !== undefined && !input.description.trim()) {
    throw badRequest('A service needs a description.')
  }
  if (
    input.deliveryDays !== undefined &&
    (!Number.isSafeInteger(input.deliveryDays) ||
      input.deliveryDays < 1 ||
      input.deliveryDays > MAX_DELIVERY_DAYS)
  ) {
    throw badRequest(`Delivery time must be between 1 and ${MAX_DELIVERY_DAYS} days.`)
  }
  if (input.currency !== undefined && !isCurrency(input.currency)) {
    throw badRequest('Unsupported currency.')
  }
}

export async function createService(
  actor: SessionUser,
  input: CreateServiceInput,
  client: DbClient = db,
): Promise<Service> {
  if (!canSell(actor)) throw forbidden('Your account cannot sell services yet.')
  validateCore(input)

  const title = input.title.trim().slice(0, MAX_TITLE_LENGTH)
  const slug = await generateUniqueServiceSlug(title, client)

  return client.service.create({
    data: {
      providerId: actor.id,
      slug,
      title,
      category: input.category.trim(),
      description: input.description.trim().slice(0, MAX_DESCRIPTION_LENGTH),
      genres: cleanList(input.genres, 10) ?? [],
      tags: cleanList(input.tags, 20) ?? [],
      deliveryDays: input.deliveryDays ?? 7,
      currency: input.currency ?? 'EUR',
      status: 'DRAFT',
    },
  })
}

export async function updateService(
  actor: SessionUser,
  serviceId: string,
  input: UpdateServiceInput,
  client: DbClient = db,
): Promise<Service> {
  const existing = await requireOwnService(actor, serviceId, client)
  validateCore(input)

  const title = input.title?.trim().slice(0, MAX_TITLE_LENGTH)

  const updated = await withTransaction(client, async (tx) => {
    const service = await tx.service.update({
      where: { id: existing.id },
      data: {
        ...(title ? { title } : {}),
        ...(input.category !== undefined ? { category: input.category.trim() } : {}),
        ...(input.description !== undefined
          ? { description: input.description.trim().slice(0, MAX_DESCRIPTION_LENGTH) }
          : {}),
        ...(input.genres !== undefined ? { genres: cleanList(input.genres, 10) } : {}),
        ...(input.tags !== undefined ? { tags: cleanList(input.tags, 20) } : {}),
        ...(input.deliveryDays !== undefined ? { deliveryDays: input.deliveryDays } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
      },
    })
    await indexEntity('SERVICE', service.id, tx)
    return service
  })

  return updated
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export async function publishService(
  actor: SessionUser,
  serviceId: string,
  client: DbClient = db,
): Promise<Service> {
  const existing = await requireOwnService(actor, serviceId, client)
  if (existing.status === 'ARCHIVED') {
    throw preconditionFailed('An archived service cannot be published.')
  }

  // A listing with nothing buyable is a broken promise on a marketplace, so the
  // write is refused rather than published and repaired later.
  const sellable = await client.servicePackage.count({
    where: { serviceId: existing.id, isActive: true, priceMinor: { gte: MIN_PRICE_MINOR } },
  })
  if (sellable === 0) {
    throw preconditionFailed('Add at least one priced package before publishing.')
  }

  return withTransaction(client, async (tx) => {
    const service = await tx.service.update({
      where: { id: existing.id },
      data: { status: 'ACTIVE' },
    })
    await indexEntity('SERVICE', service.id, tx)
    return service
  })
}

export async function pauseService(
  actor: SessionUser,
  serviceId: string,
  client: DbClient = db,
): Promise<Service> {
  const existing = await requireOwnService(actor, serviceId, client)
  if (existing.status !== 'ACTIVE') {
    throw preconditionFailed('Only an active service can be paused.')
  }

  return withTransaction(client, async (tx) => {
    const service = await tx.service.update({
      where: { id: existing.id },
      data: { status: 'PAUSED' },
    })
    // A paused listing must stop being a search hit immediately; leaving it
    // indexed would send buyers to something that cannot be ordered.
    await removeFromIndex(service.id, tx)
    return service
  })
}

export async function archiveService(
  actor: SessionUser,
  serviceId: string,
  client: DbClient = db,
): Promise<Service> {
  const existing = await requireOwnService(actor, serviceId, client)

  return withTransaction(client, async (tx) => {
    const service = await tx.service.update({
      where: { id: existing.id },
      data: { status: 'ARCHIVED', deletedAt: new Date() },
    })
    await tx.servicePackage.updateMany({
      where: { serviceId: service.id },
      data: { isActive: false },
    })
    await removeFromIndex(service.id, tx)
    return service
  })
}

// ---------------------------------------------------------------------------
// Packages
// ---------------------------------------------------------------------------

export interface PackageInput {
  tier: PackageTier
  name: string
  description?: string
  priceMinor: number
  currency?: Currency
  deliveryDays: number
  revisions?: number
  includesStems?: boolean
  deliverables?: string[]
  extras?: Record<string, unknown> | null
  isActive?: boolean
}

function validatePackages(packages: PackageInput[]): PackageInput[] {
  if (packages.length === 0) throw badRequest('A service needs at least one package.')

  const tiers = packages.map((entry) => entry.tier)
  if (new Set(tiers).size !== tiers.length) {
    throw badRequest('Each package tier can only appear once.')
  }

  const usesSingle = tiers.includes('SINGLE')
  // The two shapes are mutually exclusive: a buyer either compares tiers or
  // configures one package. Mixing them makes the pricing table unreadable.
  if (usesSingle && tiers.length > 1) {
    throw badRequest('A single configurable package cannot be combined with tiers.')
  }
  const allowed = usesSingle ? TIER_SETS.SINGLE : TIER_SETS.TIERED
  for (const tier of tiers) {
    if (!allowed.includes(tier)) throw badRequest(`Unsupported package tier ${tier}.`)
  }

  const currencies = new Set(packages.map((entry) => entry.currency ?? 'EUR'))
  if (currencies.size > 1) {
    throw badRequest('All packages on a service must use the same currency.')
  }

  return packages.map((entry, index) => {
    const name = entry.name?.trim()
    if (!name) throw badRequest(`Package ${index + 1} needs a name.`)
    if (!Number.isSafeInteger(entry.priceMinor) || entry.priceMinor < MIN_PRICE_MINOR) {
      throw badRequest(`Package ${index + 1} needs a whole price in minor units.`)
    }
    if (entry.currency !== undefined && !isCurrency(entry.currency)) {
      throw badRequest('Unsupported currency.')
    }
    if (
      !Number.isSafeInteger(entry.deliveryDays) ||
      entry.deliveryDays < 1 ||
      entry.deliveryDays > MAX_DELIVERY_DAYS
    ) {
      throw badRequest(`Package ${index + 1} needs a delivery time in days.`)
    }
    const revisions = entry.revisions ?? 1
    if (!Number.isSafeInteger(revisions) || revisions < 0 || revisions > MAX_REVISIONS) {
      throw badRequest(`Package ${index + 1} has an invalid revision count.`)
    }

    return {
      tier: entry.tier,
      name: name.slice(0, MAX_TITLE_LENGTH),
      description: entry.description?.trim().slice(0, MAX_DESCRIPTION_LENGTH) ?? '',
      priceMinor: entry.priceMinor,
      currency: entry.currency ?? 'EUR',
      deliveryDays: entry.deliveryDays,
      revisions,
      includesStems: entry.includesStems ?? false,
      deliverables: cleanList(entry.deliverables, MAX_PACKAGE_DELIVERABLES) ?? [],
      extras: entry.extras ?? null,
      isActive: entry.isActive ?? true,
    }
  })
}

export interface SetPackagesResult {
  service: Service
  packages: ServicePackage[]
}

export async function setPackages(
  actor: SessionUser,
  serviceId: string,
  packages: PackageInput[],
  client: DbClient = db,
): Promise<SetPackagesResult> {
  const existing = await requireOwnService(actor, serviceId, client)
  const validated = validatePackages(packages)
  const currency = validated[0]!.currency ?? 'EUR'

  return withTransaction(client, async (tx) => {
    const keptTiers = validated.map((entry) => entry.tier)
    await tx.servicePackage.deleteMany({
      where: { serviceId: existing.id, tier: { notIn: keptTiers } },
    })

    for (const entry of validated) {
      const data = {
        name: entry.name,
        description: entry.description ?? '',
        priceMinor: entry.priceMinor,
        currency: entry.currency ?? 'EUR',
        deliveryDays: entry.deliveryDays,
        revisions: entry.revisions ?? 1,
        includesStems: entry.includesStems ?? false,
        deliverables: entry.deliverables ?? [],
        extras:
          entry.extras == null
            ? PrismaNamespace.DbNull
            : (entry.extras as Prisma.InputJsonValue),
        isActive: entry.isActive ?? true,
      }
      await tx.servicePackage.upsert({
        where: { serviceId_tier: { serviceId: existing.id, tier: entry.tier } },
        create: { serviceId: existing.id, tier: entry.tier, ...data },
        update: data,
      })
    }

    // The advertised "from" price is derived, never supplied, and it is derived
    // in the same transaction that moved the prices it summarises.
    const cheapest = await tx.servicePackage.aggregate({
      where: { serviceId: existing.id, isActive: true },
      _min: { priceMinor: true },
    })

    const service = await tx.service.update({
      where: { id: existing.id },
      data: { fromPriceMinor: cheapest._min.priceMinor ?? 0, currency },
    })
    await indexEntity('SERVICE', service.id, tx)

    const rows = await tx.servicePackage.findMany({
      where: { serviceId: service.id },
      orderBy: { priceMinor: 'asc' },
    })
    return { service, packages: rows }
  })
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

export async function setServiceImages(
  actor: SessionUser,
  serviceId: string,
  assetIds: string[],
  client: DbClient = db,
): Promise<ServiceImage[]> {
  const existing = await requireOwnService(actor, serviceId, client)

  const unique = [...new Set(assetIds)]
  if (unique.length > MAX_IMAGES) {
    throw badRequest(`A service can show at most ${MAX_IMAGES} images.`)
  }

  if (unique.length > 0) {
    const owned = await client.asset.findMany({
      where: { id: { in: unique }, ownerId: actor.id, status: 'READY' },
      select: { id: true },
    })
    if (owned.length !== unique.length) {
      throw notFound('One or more images were not found.')
    }
  }

  return withTransaction(client, async (tx) => {
    await tx.serviceImage.deleteMany({ where: { serviceId: existing.id } })
    if (unique.length > 0) {
      await tx.serviceImage.createMany({
        data: unique.map((assetId, position) => ({
          serviceId: existing.id,
          assetId,
          position,
        })),
      })
    }
    return tx.serviceImage.findMany({
      where: { serviceId: existing.id },
      orderBy: { position: 'asc' },
    })
  })
}

// ---------------------------------------------------------------------------
// Browsing
// ---------------------------------------------------------------------------

export const SERVICE_SORTS = ['recent', 'price_asc', 'price_desc', 'popular'] as const
export type ServiceSort = (typeof SERVICE_SORTS)[number]

export interface ListServicesFilters extends PageInput {
  category?: string
  genres?: string[]
  minPriceMinor?: number
  maxPriceMinor?: number
  maxDeliveryDays?: number
  providerId?: string
  sort?: ServiceSort
}

export type ServiceListItem = Service & {
  provider: { id: string; handle: string; displayName: string }
  packages: ServicePackage[]
  images: ServiceImage[]
}

function sortOrder(sort: ServiceSort | undefined): Prisma.ServiceOrderByWithRelationInput[] {
  switch (sort) {
    case 'price_asc':
      return [{ fromPriceMinor: 'asc' }, { id: 'desc' }]
    case 'price_desc':
      return [{ fromPriceMinor: 'desc' }, { id: 'desc' }]
    case 'popular':
      return [{ orderCount: 'desc' }, { id: 'desc' }]
    default:
      return [{ createdAt: 'desc' }, { id: 'desc' }]
  }
}

export async function listServices(
  filters: ListServicesFilters = {},
  client: DbClient = db,
): Promise<CursorPage<ServiceListItem>> {
  const take = pageSize(filters.limit)

  const price: Prisma.IntFilter = {}
  if (filters.minPriceMinor !== undefined) price.gte = filters.minPriceMinor
  if (filters.maxPriceMinor !== undefined) price.lte = filters.maxPriceMinor

  const rows = await client.service.findMany({
    where: {
      status: 'ACTIVE',
      deletedAt: null,
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.genres?.length ? { genres: { hasSome: filters.genres } } : {}),
      ...(Object.keys(price).length > 0 ? { fromPriceMinor: price } : {}),
      ...(filters.maxDeliveryDays !== undefined
        ? { deliveryDays: { lte: filters.maxDeliveryDays } }
        : {}),
      ...(filters.providerId ? { providerId: filters.providerId } : {}),
    },
    orderBy: sortOrder(filters.sort),
    take: take + 1,
    ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
    include: {
      provider: { select: { id: true, handle: true, displayName: true } },
      packages: { where: { isActive: true }, orderBy: { priceMinor: 'asc' } },
      images: { orderBy: { position: 'asc' } },
    },
  })

  const page = rows.slice(0, take)
  return {
    items: page,
    nextCursor: rows.length > take ? (page.at(-1)?.id ?? null) : null,
  }
}

/**
 * A draft or paused listing is visible to the provider who owns it and to staff,
 * and to nobody else. The rule is one `OR` in the predicate rather than a read
 * followed by a check, so an unpublished listing cannot leak through a slug.
 */
export async function getService(
  actor: SessionUser | null,
  idOrSlug: string,
  client: DbClient = db,
): Promise<ServiceListItem> {
  const visibility: Prisma.ServiceWhereInput[] = [{ status: 'ACTIVE', deletedAt: null }]
  if (actor) visibility.push({ providerId: actor.id })
  if (actor && isStaff(actor)) visibility.push({})

  const service = await client.service.findFirst({
    where: {
      OR: [{ id: idOrSlug }, { slug: idOrSlug }],
      AND: [{ OR: visibility }],
    },
    include: {
      provider: { select: { id: true, handle: true, displayName: true } },
      packages: { where: { isActive: true }, orderBy: { priceMinor: 'asc' } },
      images: { orderBy: { position: 'asc' } },
    },
  })
  if (!service) throw notFound('Service not found.')
  return service
}

// ---------------------------------------------------------------------------
// Counters
// ---------------------------------------------------------------------------

/**
 * View and enquiry counts are shown to providers as their own numbers, so the
 * provider's own visits are excluded in the predicate. A dashboard that counts
 * its owner refreshing the page is a lie told with real data.
 */
export async function recordServiceView(
  actor: SessionUser | null,
  serviceId: string,
  client: DbClient = db,
): Promise<void> {
  await client.service.updateMany({
    where: {
      id: serviceId,
      status: 'ACTIVE',
      deletedAt: null,
      ...(actor ? { providerId: { not: actor.id } } : {}),
    },
    data: { viewCount: { increment: 1 } },
  })
}

export interface EnquiryResult {
  serviceId: string
  providerId: string
}

export async function recordEnquiry(
  actor: SessionUser,
  serviceId: string,
  client: DbClient = db,
): Promise<EnquiryResult> {
  const service = await client.service.findFirst({
    where: { id: serviceId, status: 'ACTIVE', deletedAt: null },
    select: { id: true, providerId: true },
  })
  if (!service) throw notFound('Service not found.')
  if (service.providerId === actor.id) {
    throw badRequest('You cannot enquire about your own service.')
  }

  await client.service.update({
    where: { id: service.id },
    data: { enquiryCount: { increment: 1 } },
  })

  return { serviceId: service.id, providerId: service.providerId }
}
