/**
 * The project plan: the shared description of every engagement in the demo,
 * built once and consumed by both the commerce stage (which creates the order
 * that pays for it) and the project stage (which creates the work itself).
 *
 * Keeping the plan separate is what lets a project be backed by a real order:
 * the money and the work are two views of the same agreed engagement, not two
 * independently invented datasets that happen to sit next to each other.
 */

import { allocateByBps } from '../../src/lib/money'
import { rngFor } from '../../scripts/demo-media/palette'
import type { SeededOffer } from './collaboration'
import type { Db, SeededUser } from './context'

export type ProjectPlanStatus = 'COMPLETED' | 'ACTIVE'

export interface MilestonePlan {
  title: string
  description: string
  amountMinor: number
  status: 'FUNDED' | 'IN_PROGRESS' | 'SUBMITTED' | 'RELEASED'
}

export interface ProjectPlan {
  key: string
  title: string
  brief: string
  client: SeededUser
  provider: SeededUser
  providerRole:
    | 'PRODUCER'
    | 'MIX_ENGINEER'
    | 'MASTERING_ENGINEER'
    | 'CO_PRODUCER'
    | 'SONGWRITER'
  serviceId: string | null
  packageId: string | null
  offer: SeededOffer | null
  conversationId: string | null
  budgetMinor: number
  deliveryDays: number
  revisionsAllowed: number
  revisionsUsed: number
  genres: string[]
  status: ProjectPlanStatus
  /** Days before BASE_DATE that the order was placed and the work commissioned. */
  placedDaysAgo: number
  milestones: MilestonePlan[]
}

const BRIEF_SHAPES = [
  'Two songs from a bedroom demo taken to release quality. Keep the vocal front and centre; rebuild everything underneath it.',
  'A single that needs a proper low end and a chorus that opens up. The verses can stay sparse.',
  'Mix and master for an EP. The performances are done; the record needs cohesion across the four songs.',
  'A slower, warmer rework of an existing instrumental, with room left for a topline to be written later.',
  'Production on one track for a short film cue. Needs to sit under dialogue without disappearing.',
  'Full production on a lead single, including stems so a live version can be built afterwards.',
  'Vocal production and comping across three takes, then a mix that keeps the roughness of the original.',
  'A remix brief: same key, different tempo, and a rhythm section that works on a club system.',
]

const PROJECT_TITLES = [
  'Lead single production',
  'EP mix and master',
  'Two-track production package',
  'Vocal production and mix',
  'Instrumental rework',
  'Film cue production',
  'Club remix',
  'Topline and production',
  'Single mix and master',
  'Beat pack production',
]

const MILESTONE_SHAPES: { title: string; description: string }[] = [
  { title: 'Kick-off and arrangement', description: 'Reference gathered, arrangement agreed, rough production bounce.' },
  { title: 'Production pass', description: 'Full instrumentation and a reference mix for notes.' },
  { title: 'Revisions', description: 'Notes addressed and the agreed changes applied.' },
  { title: 'Final delivery', description: 'Final mix, stems and delivery pack handed over.' },
]

const PROVIDER_ROLES = ['PRODUCER', 'MIX_ENGINEER', 'MASTERING_ENGINEER', 'CO_PRODUCER'] as const

/** Twelve completed engagements plus three in flight. */
const COMPLETED_COUNT = 15

export async function buildProjectPlans(
  db: Db,
  artists: SeededUser[],
  producers: SeededUser[],
  offers: SeededOffer[],
  serviceIdByHandle: Map<string, string>,
  conversationIdByOfferId: Map<string, string>,
): Promise<ProjectPlan[]> {
  // Packages carry the real price and delivery terms, so the plan quotes them
  // rather than inventing a budget the storefront does not offer.
  const packages = await db.servicePackage.findMany({
    where: { isActive: true },
    select: {
      id: true,
      tier: true,
      priceMinor: true,
      deliveryDays: true,
      revisions: true,
      serviceId: true,
      service: { select: { id: true, providerId: true, genres: true } },
    },
    orderBy: [{ serviceId: 'asc' }, { priceMinor: 'asc' }],
  })

  const packagesByProvider = new Map<string, typeof packages>()
  for (const pkg of packages) {
    const list = packagesByProvider.get(pkg.service.providerId) ?? []
    list.push(pkg)
    packagesByProvider.set(pkg.service.providerId, list)
  }

  const plans: ProjectPlan[] = []

  for (let index = 0; index < COMPLETED_COUNT; index += 1) {
    const provider = producers[index % producers.length]
    const client = artists[(index * 3 + 1) % artists.length]
    const providerPackages = packagesByProvider.get(provider.id) ?? []
    if (providerPackages.length === 0) continue

    const rng = rngFor(`plan:${index}:${provider.handle}`)
    const pkg = providerPackages[index % providerPackages.length]
    const milestoneCount = rng.int(2, 4)
    const amounts = allocateByBps(
      pkg.priceMinor,
      Array.from({ length: milestoneCount }, (_, position) => 100 + position * 20),
    )

    plans.push({
      key: `completed-${index}`,
      title: PROJECT_TITLES[index % PROJECT_TITLES.length],
      brief: BRIEF_SHAPES[index % BRIEF_SHAPES.length],
      client,
      provider,
      providerRole: PROVIDER_ROLES[index % PROVIDER_ROLES.length],
      serviceId: pkg.service.id,
      packageId: pkg.id,
      offer: null,
      conversationId: null,
      budgetMinor: pkg.priceMinor,
      deliveryDays: pkg.deliveryDays,
      revisionsAllowed: pkg.revisions,
      revisionsUsed: rng.int(0, pkg.revisions),
      genres: pkg.service.genres,
      status: 'COMPLETED',
      // Spread across the last ~90 days so the analytics window has content.
      placedDaysAgo: 86 - index * 5,
      milestones: amounts.map((amountMinor, position) => ({
        ...MILESTONE_SHAPES[position % MILESTONE_SHAPES.length],
        amountMinor,
        status: 'RELEASED' as const,
      })),
    })
  }

  // The two accepted offers become live projects — that is the whole point of
  // accepting an offer, and a demo where acceptance leads nowhere is misleading.
  const acceptedOffers = offers.filter((offer) => offer.status === 'ACCEPTED')
  const activeStatuses: MilestonePlan['status'][][] = [
    ['SUBMITTED', 'FUNDED'],
    ['SUBMITTED', 'IN_PROGRESS', 'FUNDED'],
  ]

  for (const [index, offer] of acceptedOffers.entries()) {
    const statuses = activeStatuses[index % activeStatuses.length]
    plans.push({
      key: `offer-${index}`,
      title: offer.title,
      brief: offer.description,
      client: offer.recipient,
      provider: offer.sender,
      providerRole: index === 0 ? 'PRODUCER' : 'MIX_ENGINEER',
      serviceId: serviceIdByHandle.get(offer.sender.handle) ?? null,
      packageId: null,
      offer,
      conversationId: conversationIdByOfferId.get(offer.id) ?? null,
      budgetMinor: offer.priceMinor,
      deliveryDays: offer.deliveryDays,
      revisionsAllowed: offer.revisions,
      revisionsUsed: index,
      genres: [],
      status: 'ACTIVE',
      placedDaysAgo: index === 0 ? 33 : 26,
      milestones: offer.milestonePlan.map((entry, position) => ({
        title: entry.title,
        description: entry.description,
        amountMinor: entry.amountMinor,
        status: statuses[position % statuses.length],
      })),
    })
  }

  // One live project that came straight off a storefront package rather than a
  // negotiated offer, so both acquisition paths are represented.
  const directProvider = producers[4 % producers.length]
  const directPackages = packagesByProvider.get(directProvider.id) ?? []
  if (directPackages.length > 0) {
    const pkg = directPackages[directPackages.length - 1]
    const amounts = allocateByBps(pkg.priceMinor, [100, 120])
    plans.push({
      key: 'direct-0',
      title: 'Single mix and master',
      brief: BRIEF_SHAPES[2],
      client: artists[5 % artists.length],
      provider: directProvider,
      providerRole: 'MIX_ENGINEER',
      serviceId: pkg.service.id,
      packageId: pkg.id,
      offer: null,
      conversationId: null,
      budgetMinor: pkg.priceMinor,
      deliveryDays: pkg.deliveryDays,
      revisionsAllowed: pkg.revisions,
      revisionsUsed: 0,
      genres: pkg.service.genres,
      status: 'ACTIVE',
      placedDaysAgo: 9,
      milestones: amounts.map((amountMinor, position) => ({
        ...MILESTONE_SHAPES[position % MILESTONE_SHAPES.length],
        amountMinor,
        status: position === 0 ? ('IN_PROGRESS' as const) : ('FUNDED' as const),
      })),
    })
  }

  return plans
}
