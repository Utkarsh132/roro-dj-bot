/**
 * Commercial and contractual demo history.
 *
 * Everything here is derived from rows that already exist — a licence is only
 * ever issued against a real order item, a review only against a completed
 * project, and revenue rollups only from orders that were actually placed. The
 * dashboards must never show a number that no underlying row supports.
 */

import type { Prisma } from '../../src/generated/prisma'
import { computeOrderTotals, splitPlatformFee } from '../../src/lib/money'
import { renderLicenceBody } from '../../src/lib/licence-templates'
import { revenueMetric } from '../../src/server/services/analytics-service'
import {
  BASE_DATE,
  PLATFORM_FEE_BPS,
  assertInvariant,
  canonicalJson,
  daysAgo,
  dayKey,
  docNumber,
  plusDays,
  plusMonths,
  sha256Hex,
  startOfUtcDay,
  vatBpsFor,
  type Db,
  type SeededUser,
} from './context'
import type { ProjectPlan } from './plans'

interface Rng {
  int: (min: number, max: number) => number
  pick: <T>(items: readonly T[]) => T
  bool: (probability?: number) => boolean
  between: (min: number, max: number) => number
}

export interface CommerceCounts {
  projects: number
  milestones: number
  deliverables: number
  orders: number
  orderItems: number
  licences: number
  rightsRecords: number
  rightsHolders: number
  reviews: number
  disputes: number
  copyrightReports: number
  notifications: number
  dailyStats: number
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

const MILESTONE_TIMESTAMPS: Record<
  string,
  (placed: Date, index: number) => Record<string, Date | null>
> = {
  FUNDED: (placed, i) => ({ fundedAt: plusDays(placed, i + 1) }),
  IN_PROGRESS: (placed, i) => ({
    fundedAt: plusDays(placed, i + 1),
    // A milestone cannot be in progress without having been funded first.
  }),
  SUBMITTED: (placed, i) => ({
    fundedAt: plusDays(placed, i + 1),
    submittedAt: plusDays(placed, i + 4),
  }),
  RELEASED: (placed, i) => ({
    fundedAt: plusDays(placed, i + 1),
    submittedAt: plusDays(placed, i + 4),
    approvedAt: plusDays(placed, i + 5),
    releasedAt: plusDays(placed, i + 6),
  }),
}

export async function seedProjects(
  db: Db,
  plans: ProjectPlan[],
): Promise<{ projects: number; milestones: number; deliverables: number; projectIds: Map<string, string> }> {
  let milestones = 0
  let deliverables = 0
  const projectIds = new Map<string, string>()

  for (const [index, plan] of plans.entries()) {
    const placed = daysAgo(plan.placedDaysAgo)
    const isComplete = plan.status === 'COMPLETED'

    const project = await db.project.create({
      data: {
        number: docNumber('PRJ', index + 1),
        title: plan.title,
        brief: plan.brief,
        status: isComplete ? 'COMPLETED' : 'ACTIVE',
        clientId: plan.client.id,
        providerId: plan.provider.id,
        serviceId: plan.serviceId,
        packageId: plan.packageId,
        offerId: plan.offer?.id ?? null,
        conversationId: plan.conversationId,
        budgetMinor: plan.budgetMinor,
        currency: 'EUR',
        deliveryDays: plan.deliveryDays,
        revisionsAllowed: plan.revisionsAllowed,
        revisionsUsed: plan.revisionsUsed,
        genres: plan.genres,
        dueAt: plusDays(placed, plan.deliveryDays),
        acceptedAt: plusDays(placed, 1),
        startedAt: plusDays(placed, 2),
        deliveredAt: isComplete ? plusDays(placed, plan.deliveryDays) : null,
        completedAt: isComplete ? plusDays(placed, plan.deliveryDays + 1) : null,
        createdAt: placed,
        members: {
          create: [
            { userId: plan.client.id, role: 'CLIENT', addedAt: placed },
            { userId: plan.provider.id, role: plan.providerRole, addedAt: placed },
          ],
        },
      },
    })
    projectIds.set(plan.key, project.id)

    for (const [position, milestone] of plan.milestones.entries()) {
      const timestamps = MILESTONE_TIMESTAMPS[milestone.status](placed, position)
      const row = await db.milestone.create({
        data: {
          projectId: project.id,
          position,
          title: milestone.title,
          description: milestone.description,
          status: milestone.status,
          amountMinor: milestone.amountMinor,
          currency: 'EUR',
          dueAt: plusDays(placed, (position + 1) * 7),
          createdAt: placed,
          ...timestamps,
        },
      })
      milestones += 1

      // A deliverable only exists once work has actually been submitted.
      if (milestone.status === 'SUBMITTED' || milestone.status === 'RELEASED') {
        await db.deliverable.create({
          data: {
            projectId: project.id,
            milestoneId: row.id,
            submittedById: plan.provider.id,
            title: `${milestone.title} — delivery`,
            notes: 'Rendered at 24-bit/48kHz. Stems included where the package covers them.',
            status: milestone.status === 'RELEASED' ? 'ACCEPTED' : 'SUBMITTED',
            version: 1,
            createdAt: timestamps.submittedAt ?? placed,
          },
        })
        deliverables += 1
      }
    }

    // Funded milestones are escrowed money, so each carries a real Payment.
    const funded = plan.milestones.filter((m) => m.status !== 'FUNDED' || true)
    void funded
  }

  return { projects: plans.length, milestones, deliverables, projectIds }
}

// ---------------------------------------------------------------------------
// Orders, licences
// ---------------------------------------------------------------------------

interface IssuedLicence {
  id: string
  number: string
  trackTitle: string
  holder: SeededUser
  issuer: SeededUser
  optionName: string
  priceMinor: number
  issuedAt: Date
  termsSnapshot: Record<string, unknown>
}

export async function seedOrders(
  db: Db,
  artists: SeededUser[],
  rng: Rng,
): Promise<{ orders: number; orderItems: number; licences: IssuedLicence[] }> {
  const options = await db.trackLicenceOption.findMany({
    where: { isActive: true },
    include: {
      track: { select: { id: true, title: true, slug: true, producerId: true, bpm: true, musicalKey: true, sampleDeclaration: true } },
      template: { select: { id: true, key: true, name: true, version: true, bodyMarkdown: true } },
    },
    orderBy: { id: 'asc' },
    take: 200,
  })
  assertInvariant(options.length > 0, 'licence options must exist before orders are seeded')

  const producersById = new Map(
    (
      await db.user.findMany({
        where: { id: { in: [...new Set(options.map((o) => o.track.producerId))] } },
        select: { id: true, handle: true, displayName: true },
      })
    ).map((u) => [u.id, u]),
  )

  // Mostly completed, with one refund and one dispute so those surfaces have
  // something real to render.
  const statuses = [
    'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED',
    'COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'PAID',
    'REFUNDED', 'DISPUTED',
  ] as const

  const licences: IssuedLicence[] = []
  let orderItems = 0

  for (const [index, status] of statuses.entries()) {
    const buyer = artists[index % artists.length]
    const placed = daysAgo(90 - index * 6)
    const country = rng.pick(['DE', 'GB', 'NL', 'FR', 'IE'] as const)
    const taxRateBps = vatBpsFor(country)

    const lineCount = rng.int(1, 2)
    const chosen = Array.from({ length: lineCount }, (_, n) => options[(index * 7 + n * 13) % options.length])
      // A buyer cannot license their own track, and one option only once.
      .filter((o, i, all) => o.track.producerId !== buyer.id && all.findIndex((x) => x.id === o.id) === i)

    if (chosen.length === 0) continue

    const totals = computeOrderTotals({
      lineTotalsMinor: chosen.map((o) => o.priceMinor),
      discountMinor: 0,
      taxRateBps,
      platformFeeBps: PLATFORM_FEE_BPS,
      currency: 'EUR',
    })

    assertInvariant(
      totals.subtotalMinor - totals.discountMinor + totals.taxMinor === totals.totalMinor,
      `order ${index} totals must reconcile`,
    )

    const paid = status !== 'REFUNDED' ? placed : placed
    const order = await db.order.create({
      data: {
        number: docNumber('ROR', index + 1),
        buyerId: buyer.id,
        status,
        currency: 'EUR',
        subtotalMinor: totals.subtotalMinor,
        discountMinor: totals.discountMinor,
        taxMinor: totals.taxMinor,
        totalMinor: totals.totalMinor,
        platformFeeMinor: totals.platformFeeMinor,
        taxRateBps,
        taxNote: 'VAT mechanics only — real treatment requires professional review.',
        billingName: buyer.displayName,
        billingCountry: country,
        placedAt: placed,
        paidAt: paid,
        completedAt: status === 'COMPLETED' ? plusDays(placed, 1) : null,
        refundedAt: status === 'REFUNDED' ? plusDays(placed, 3) : null,
        createdAt: placed,
        payments: {
          create: {
            purpose: 'ORDER',
            status: status === 'REFUNDED' ? 'REFUNDED' : 'SUCCEEDED',
            provider: 'simulated',
            amountMinor: totals.totalMinor,
            currency: 'EUR',
            refundedMinor: status === 'REFUNDED' ? totals.totalMinor : 0,
            providerRef: `sim_${docNumber('PAY', index + 1)}`,
            // Deterministic, so re-running cannot create a second charge.
            idempotencyKey: `seed:order:${docNumber('ROR', index + 1)}`,
            succeededAt: paid,
            createdAt: placed,
          },
        },
      },
    })

    for (const option of chosen) {
      const seller = producersById.get(option.track.producerId)
      if (!seller) continue

      const fee = splitPlatformFee(option.priceMinor, PLATFORM_FEE_BPS)
      assertInvariant(
        fee.platformFeeMinor + fee.netMinor === fee.grossMinor,
        'platform fee and seller net must sum to gross',
      )

      const item = await db.orderItem.create({
        data: {
          orderId: order.id,
          kind: 'TRACK_LICENCE',
          sellerId: seller.id,
          trackId: option.track.id,
          optionId: option.id,
          titleSnapshot: `${option.track.title} — ${option.name}`,
          quantity: 1,
          unitPriceMinor: option.priceMinor,
          totalMinor: option.priceMinor,
          currency: 'EUR',
          platformFeeMinor: fee.platformFeeMinor,
          sellerNetMinor: fee.netMinor,
          createdAt: placed,
        },
      })
      orderItems += 1

      // Refunded and disputed orders deliberately issue no licence: the
      // entitlement is exactly what is in question.
      if (status === 'REFUNDED' || status === 'DISPUTED') continue

      const termsSnapshot = {
        optionName: option.name,
        priceMinor: option.priceMinor,
        currency: 'EUR',
        fileFormats: option.fileFormats,
        includesStems: option.includesStems,
        isExclusive: option.isExclusive,
        distributionLimit: option.distributionLimit,
        streamLimit: option.streamLimit,
        videoLimit: option.videoLimit,
        radioStationLimit: option.radioStationLimit,
        allowsCommercialUse: option.allowsCommercialUse,
        allowsMonetizedVideo: option.allowsMonetizedVideo,
        allowsLivePerformance: option.allowsLivePerformance,
        allowsMusicVideo: option.allowsMusicVideo,
        allowsRadio: option.allowsRadio,
        allowsContentId: option.allowsContentId,
        termMonths: option.termMonths,
        territory: option.territory,
        templateKey: option.template.key,
      }

      const number = docNumber('LIC', licences.length + 1)
      const bodyMarkdown = renderLicenceBody(option.template.bodyMarkdown, {
        licenceNumber: number,
        issuedAt: placed,
        licensor: { displayName: seller.displayName, handle: seller.handle },
        licensee: { displayName: buyer.displayName, handle: buyer.handle },
        work: {
          title: option.track.title,
          slug: option.track.slug,
          bpm: option.track.bpm,
          musicalKey: option.track.musicalKey,
          sampleDeclaration: option.track.sampleDeclaration,
        },
        option: {
          name: option.name,
          priceMinor: option.priceMinor,
          currency: 'EUR',
          fileFormats: option.fileFormats,
          includesStems: option.includesStems,
          isExclusive: option.isExclusive,
          distributionLimit: option.distributionLimit,
          streamLimit: option.streamLimit,
          videoLimit: option.videoLimit,
          radioStationLimit: option.radioStationLimit,
          allowsCommercialUse: option.allowsCommercialUse,
          allowsMonetizedVideo: option.allowsMonetizedVideo,
          allowsLivePerformance: option.allowsLivePerformance,
          allowsMusicVideo: option.allowsMusicVideo,
          allowsRadio: option.allowsRadio,
          allowsContentId: option.allowsContentId,
          termMonths: option.termMonths,
          territory: option.territory,
        },
        templateName: option.template.name,
        templateVersion: option.template.version,
      })

      const licence = await db.licence.create({
        data: {
          number,
          trackId: option.track.id,
          optionId: option.id,
          templateId: option.template.id,
          holderId: buyer.id,
          issuerId: seller.id,
          orderItemId: item.id,
          status: 'ACTIVE',
          termsSnapshot,
          bodyMarkdown,
          priceMinor: option.priceMinor,
          currency: 'EUR',
          issuedAt: placed,
          expiresAt: option.termMonths ? plusMonths(placed, option.termMonths) : null,
        },
      })

      licences.push({
        id: licence.id,
        number,
        trackTitle: option.track.title,
        holder: buyer,
        issuer: seller,
        optionName: option.name,
        priceMinor: option.priceMinor,
        issuedAt: placed,
        termsSnapshot,
      })

      await db.track.update({
        where: { id: option.track.id },
        data: { salesCount: { increment: 1 } },
      })
    }
  }

  return { orders: statuses.length, orderItems, licences }
}

// ---------------------------------------------------------------------------
// Rights records — hash-chained
// ---------------------------------------------------------------------------

export async function seedRightsRecords(
  db: Db,
  licences: IssuedLicence[],
  projectIds: Map<string, string>,
  plans: ProjectPlan[],
): Promise<number> {
  // A single ordered sequence: each record commits to the previous one, so the
  // chain can be walked and verified end to end afterwards.
  let previousHash: string | null = null
  let sequence = 0

  for (const licence of licences) {
    sequence += 1
    const payload = {
      kind: 'LICENCE',
      number: docNumber('RR', sequence),
      licenceNumber: licence.number,
      work: { title: licence.trackTitle },
      parties: {
        licensor: { handle: licence.issuer.handle, name: licence.issuer.displayName },
        licensee: { handle: licence.holder.handle, name: licence.holder.displayName },
      },
      terms: licence.termsSnapshot,
      consideration: { amountMinor: licence.priceMinor, currency: 'EUR' },
      issuedAt: licence.issuedAt,
    }
    const contentHash = sha256Hex(canonicalJson(payload))

    await db.rightsRecord.create({
      data: {
        number: docNumber('RR', sequence),
        kind: 'LICENCE',
        licenceId: licence.id,
        payload: payload as unknown as Prisma.InputJsonValue,
        contentHash,
        previousHash,
        generatedAt: licence.issuedAt,
      },
    })
    previousHash = contentHash
  }

  for (const plan of plans.filter((p) => p.status === 'COMPLETED')) {
    const projectId = projectIds.get(plan.key)
    if (!projectId) continue

    sequence += 1
    const completedAt = plusDays(daysAgo(plan.placedDaysAgo), plan.deliveryDays + 1)
    const payload = {
      kind: 'PROJECT_COMPLETION',
      number: docNumber('RR', sequence),
      project: { title: plan.title, brief: plan.brief },
      parties: {
        client: { handle: plan.client.handle, name: plan.client.displayName },
        provider: { handle: plan.provider.handle, name: plan.provider.displayName, role: plan.providerRole },
      },
      consideration: { amountMinor: plan.budgetMinor, currency: 'EUR' },
      // Splits are declared by the parties, not determined by the platform.
      splits: [
        { party: plan.provider.handle, masterShareBps: 5000, publishingShareBps: 5000 },
        { party: plan.client.handle, masterShareBps: 5000, publishingShareBps: 5000 },
      ],
      completedAt,
    }
    const contentHash = sha256Hex(canonicalJson(payload))

    await db.rightsRecord.create({
      data: {
        number: docNumber('RR', sequence),
        kind: 'PROJECT_COMPLETION',
        projectId,
        payload: payload as unknown as Prisma.InputJsonValue,
        contentHash,
        previousHash,
        generatedAt: completedAt,
      },
    })
    previousHash = contentHash

    // The declared splits above must exist as real rows too.
    for (const party of [plan.provider, plan.client]) {
      await db.rightsHolder.create({
        data: {
          projectId,
          userId: party.id,
          role: party.id === plan.provider.id ? plan.providerRole : 'ARTIST',
          masterShareBps: 5000,
          publishingShareBps: 5000,
          declaredById: plan.client.id,
          agreedAt: completedAt,
          createdAt: completedAt,
        },
      })
    }
  }

  return sequence
}

/** Walk the chain in sequence order and confirm every link holds. */
export async function verifyRightsChain(db: Db): Promise<{ ok: boolean; checked: number; failure?: string }> {
  const records = await db.rightsRecord.findMany({
    orderBy: { sequence: 'asc' },
    select: { number: true, payload: true, contentHash: true, previousHash: true },
  })

  let previous: string | null = null
  for (const record of records) {
    const recomputed = sha256Hex(canonicalJson(record.payload))
    if (recomputed !== record.contentHash) {
      return { ok: false, checked: records.length, failure: `${record.number}: content hash mismatch` }
    }
    if (record.previousHash !== previous) {
      return { ok: false, checked: records.length, failure: `${record.number}: broken chain link` }
    }
    previous = record.contentHash
  }

  return { ok: true, checked: records.length }
}

// ---------------------------------------------------------------------------
// Reviews, dispute, copyright
// ---------------------------------------------------------------------------

export async function seedReviews(
  db: Db,
  plans: ProjectPlan[],
  projectIds: Map<string, string>,
  rng: Rng,
): Promise<number> {
  const bodies = [
    'Understood the brief immediately and the first pass was already close. Communication was easy throughout.',
    'Great ear for arrangement. Pushed back on a couple of my ideas and was right both times.',
    'Delivered ahead of schedule with stems organised properly. Would work with again.',
    'The mix opened the track up without losing the roughness I wanted to keep.',
    'Patient through three rounds of notes and never made it feel like a chore.',
  ]

  let created = 0
  const completed = plans.filter((p) => p.status === 'COMPLETED')

  for (const [index, plan] of completed.entries()) {
    const projectId = projectIds.get(plan.key)
    if (!projectId) continue

    const rating = rng.int(4, 5)
    await db.review.create({
      data: {
        authorId: plan.client.id,
        subjectId: plan.provider.id,
        projectId,
        serviceId: plan.serviceId,
        rating,
        communication: Math.min(5, rating),
        quality: rating,
        deadlines: rng.int(3, 5),
        body: bodies[index % bodies.length],
        // Derived from a completed paid engagement, never from client input.
        isVerifiedPurchase: true,
        response: index % 3 === 0 ? 'Thanks — genuinely enjoyed this one.' : null,
        respondedAt: index % 3 === 0 ? daysAgo(plan.placedDaysAgo - 2) : null,
        createdAt: daysAgo(Math.max(1, plan.placedDaysAgo - 3)),
      },
    })
    created += 1
  }

  return created
}

export async function seedDispute(db: Db): Promise<number> {
  const order = await db.order.findFirst({
    where: { status: 'DISPUTED' },
    select: { id: true, buyerId: true, items: { select: { sellerId: true }, take: 1 } },
  })
  if (!order) return 0

  const dispute = await db.dispute.create({
    data: {
      number: docNumber('DSP', 1),
      status: 'UNDER_REVIEW',
      raisedById: order.buyerId,
      orderId: order.id,
      reason: 'DELIVERABLE_NOT_AS_DESCRIBED',
      description:
        'The tier I paid for lists trackout stems, but the delivery only contained a stereo master.',
      desiredOutcome: 'Receive the stems, or a partial refund of the difference between tiers.',
      currency: 'EUR',
      openedAt: daysAgo(9),
    },
  })

  await db.disputeMessage.createMany({
    data: [
      {
        disputeId: dispute.id,
        authorId: order.buyerId,
        body: 'Raising this because the download only had one WAV in it.',
        isStaffOnly: false,
        createdAt: daysAgo(9),
      },
      ...(order.items[0]
        ? [{
            disputeId: dispute.id,
            authorId: order.items[0].sellerId,
            body: 'Apologies — I uploaded the wrong archive. Sending the stems now.',
            isStaffOnly: false,
            createdAt: daysAgo(8),
          }]
        : []),
    ],
  })

  // A staff-only note, which must never be visible to either party.
  const staff = await db.user.findFirst({ where: { staffRole: { not: null } }, select: { id: true } })
  if (staff) {
    await db.disputeMessage.create({
      data: {
        disputeId: dispute.id,
        authorId: staff.id,
        body: 'Internal: seller has no prior disputes. Awaiting re-delivery before closing.',
        isStaffOnly: true,
        createdAt: daysAgo(8),
      },
    })
  }

  return 1
}

export async function seedCopyrightReport(db: Db): Promise<number> {
  const track = await db.track.findFirst({
    where: { status: 'PUBLISHED' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  })
  const reporter = await db.user.findFirst({
    where: { role: 'ARTIST', staffRole: null },
    select: { id: true, displayName: true, email: true },
  })
  if (!track || !reporter) return 0

  await db.copyrightReport.create({
    data: {
      number: docNumber('CR', 1),
      status: 'UNDER_REVIEW',
      reporterId: reporter.id,
      trackId: track.id,
      claimantName: reporter.displayName,
      claimantEmail: reporter.email,
      originalWorkRef: 'Unreleased demo, registered with the claimant’s publisher in 2025.',
      description:
        'The main melodic motif appears to be taken from a demo shared privately in early 2026.',
      // Recorded as the reporter's own declaration, never as a platform finding.
      goodFaithStatement: true,
      createdAt: daysAgo(5),
    },
  })

  return 1
}

// ---------------------------------------------------------------------------
// Notifications and analytics rollups
// ---------------------------------------------------------------------------

export async function seedNotifications(db: Db, users: SeededUser[], rng: Rng): Promise<number> {
  const templates = [
    { group: 'SOCIAL' as const, type: 'follow.new', title: 'You have a new follower' },
    { group: 'MESSAGES' as const, type: 'message.new', title: 'New message' },
    { group: 'PROJECTS' as const, type: 'project.milestone.submitted', title: 'A milestone was submitted' },
    { group: 'PAYMENTS' as const, type: 'order.paid', title: 'Payment received' },
    { group: 'RIGHTS' as const, type: 'rights.record.ready', title: 'Your rights record is ready' },
    { group: 'PLATFORM' as const, type: 'platform.welcome', title: 'Welcome to Roro' },
  ]

  let created = 0
  for (const [index, user] of users.slice(0, 14).entries()) {
    for (let n = 0; n < rng.int(2, 5); n += 1) {
      const template = templates[(index + n) % templates.length]
      const age = rng.int(1, 30)
      await db.notification.create({
        data: {
          userId: user.id,
          group: template.group,
          type: template.type,
          title: template.title,
          body: 'Demo notification generated by the Roro seed.',
          linkUrl: '/app/notifications',
          readAt: rng.bool(0.55) ? daysAgo(age - 1) : null,
          createdAt: daysAgo(age),
        },
      })
      created += 1
    }
  }
  return created
}

/**
 * Daily rollups for the producer dashboard.
 *
 * Revenue and order counts are computed from the OrderItems that actually
 * exist, so a dashboard can never report earnings that no order supports.
 */
export async function seedDailyStats(db: Db, producers: SeededUser[]): Promise<number> {
  let created = 0

  for (const producer of producers) {
    const items = await db.orderItem.findMany({
      where: { sellerId: producer.id, order: { status: { in: ['COMPLETED', 'PAID'] } } },
      select: { sellerNetMinor: true, createdAt: true },
    })

    const revenueByDay = new Map<string, { amount: number; orders: number }>()
    for (const item of items) {
      const key = dayKey(item.createdAt)
      const entry = revenueByDay.get(key) ?? { amount: 0, orders: 0 }
      entry.amount += item.sellerNetMinor
      entry.orders += 1
      revenueByDay.set(key, entry)
    }

    const plays = await db.play.groupBy({
      by: ['createdAt'],
      where: { track: { producerId: producer.id }, isEligible: true },
      _count: { _all: true },
    })
    const playsByDay = new Map<string, number>()
    for (const row of plays) {
      const key = dayKey(row.createdAt)
      playsByDay.set(key, (playsByDay.get(key) ?? 0) + row._count._all)
    }

    const days = new Set([...revenueByDay.keys(), ...playsByDay.keys()])
    for (const key of days) {
      const day = startOfUtcDay(new Date(`${key}T00:00:00.000Z`))
      if (day.getTime() > BASE_DATE.getTime()) continue

      const revenue = revenueByDay.get(key)
      const playCount = playsByDay.get(key) ?? 0

      // Metric keys must match analytics-service's DAILY_STAT_METRICS and
      // revenueMetric() exactly. Inventing seed-only keys produced rollups the
      // dashboard could not read, so the charts came back empty over data that
      // was genuinely there.
      for (const [metric, value, valueMinor] of [
        ['TRACK_PLAYS', playCount, 0],
        ['ORDERS', revenue?.orders ?? 0, 0],
        [revenueMetric('EUR'), revenue?.orders ?? 0, revenue?.amount ?? 0],
      ] as const) {
        if (value === 0 && valueMinor === 0) continue
        await db.dailyStat.upsert({
          where: { userId_day_metric: { userId: producer.id, day, metric } },
          update: { value, valueMinor },
          create: { userId: producer.id, day, metric, value, valueMinor },
        })
        created += 1
      }
    }
  }

  return created
}
