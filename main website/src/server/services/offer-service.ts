import 'server-only'
import type { CustomOffer, Message, Milestone, Project } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { db, Prisma, type DbClient } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '@/lib/errors'
import { randomToken } from '@/lib/crypto'
import { isCurrency, type Currency } from '@/lib/money'
import { enforceRateLimit } from '@/lib/rate-limit'
import { channels, publish } from '@/lib/realtime'
import { withTransaction } from './auth-service'
import { recordAudit } from './audit-service'
import {
  createMessageInTransaction,
  requireParticipation,
  type MessageWithAttachments,
} from './conversation-service'
import { notify } from './notification-service'
import { notificationLink } from '@/lib/notification-links'

/**
 * Custom offers — the point where a conversation becomes a contract.
 *
 * The sender of an offer is quoting for work, so on acceptance the sender
 * becomes the project's provider and the recipient becomes its client. A buyer
 * who wants to commission someone asks for an offer; they do not send one.
 *
 * Two invariants matter more than anything else here:
 *
 *   * **Acceptance is a single atomic claim.** The status transition is written
 *     as an `updateMany` whose `where` clause carries the recipient, the current
 *     status and the expiry. Only one caller can ever match it, so a double
 *     click, a replayed request or two devices racing produce exactly one
 *     project — the second attempt matches zero rows and fails cleanly.
 *   * **Everything acceptance implies happens in that same transaction.** The
 *     project, its members, its milestones, the conversation link, the system
 *     message and the audit entry either all exist or none do. A project with
 *     no milestones, or an accepted offer with no project, is not a state this
 *     service can produce.
 */

const MAX_TITLE_LENGTH = 140
const MAX_DESCRIPTION_LENGTH = 5_000
const MAX_DELIVERY_DAYS = 365
const MAX_REVISIONS = 20
const MAX_MILESTONES = 20
const MAX_EXPIRY_DAYS = 90
const MIN_PRICE_MINOR = 100

const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Human-quotable project reference. Ambiguous glyphs are left out on purpose. */
export function generateProjectNumber(
  now: Date = new Date(),
  randomSource: (bytes: number) => string = randomToken,
): string {
  const raw = randomSource(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: 8 }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `ROR-P-${now.getUTCFullYear()}-${body}`
}

// ---------------------------------------------------------------------------
// Milestone plan
// ---------------------------------------------------------------------------

export interface MilestonePlanItem {
  title: string
  description?: string | null
  amountMinor: number
  dueInDays?: number | null
}

/**
 * A plan must add up to the price it splits. Anything else means the buyer
 * agreed to one number and would be billed another, which is the single worst
 * bug this file could ship.
 */
export function validateMilestonePlan(
  plan: MilestonePlanItem[] | undefined | null,
  priceMinor: number,
): MilestonePlanItem[] {
  if (!plan || plan.length === 0) return []
  if (plan.length > MAX_MILESTONES) {
    throw badRequest(`An offer can have at most ${MAX_MILESTONES} milestones.`)
  }

  const items = plan.map((item, index) => {
    const title = item.title?.trim()
    if (!title) throw badRequest(`Milestone ${index + 1} needs a title.`)
    if (!Number.isSafeInteger(item.amountMinor) || item.amountMinor <= 0) {
      throw badRequest(`Milestone ${index + 1} needs a whole positive amount.`)
    }
    if (item.dueInDays != null && (!Number.isSafeInteger(item.dueInDays) || item.dueInDays < 0)) {
      throw badRequest(`Milestone ${index + 1} has an invalid due offset.`)
    }
    return {
      title: title.slice(0, MAX_TITLE_LENGTH),
      description: item.description?.trim().slice(0, MAX_DESCRIPTION_LENGTH) || null,
      amountMinor: item.amountMinor,
      dueInDays: item.dueInDays ?? null,
    }
  })

  const total = items.reduce((sum, item) => sum + item.amountMinor, 0)
  if (total !== priceMinor) {
    throw badRequest('The milestone amounts must add up to the offer price.')
  }
  return items
}

/** Read a stored plan back defensively — the column is `Json`, so it is untyped. */
export function parseMilestonePlan(value: unknown): MilestonePlanItem[] {
  if (!Array.isArray(value)) return []
  const items: MilestonePlanItem[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const title = typeof record.title === 'string' ? record.title : null
    const amountMinor = typeof record.amountMinor === 'number' ? record.amountMinor : null
    if (!title || amountMinor === null || !Number.isSafeInteger(amountMinor)) continue
    items.push({
      title,
      description: typeof record.description === 'string' ? record.description : null,
      amountMinor,
      dueInDays: typeof record.dueInDays === 'number' ? record.dueInDays : null,
    })
  }
  return items
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface CustomOfferInput {
  title: string
  description: string
  priceMinor: number
  currency: Currency
  deliveryDays: number
  revisions?: number
  serviceId?: string | null
  milestonePlan?: MilestonePlanItem[]
  licensingRequirements?: string | null
  expiresAt: Date
}

export interface OfferWithMessage {
  offer: CustomOffer
  message: MessageWithAttachments
}

interface NormalisedOffer {
  title: string
  description: string
  priceMinor: number
  currency: Currency
  deliveryDays: number
  revisions: number
  serviceId: string | null
  milestonePlan: MilestonePlanItem[]
  licensingRequirements: string | null
  expiresAt: Date
}

function normaliseOffer(input: CustomOfferInput, now: Date): NormalisedOffer {
  const title = input.title?.trim()
  if (!title) throw badRequest('An offer needs a title.')
  const description = input.description?.trim()
  if (!description) throw badRequest('An offer needs a description of the work.')

  if (!Number.isSafeInteger(input.priceMinor) || input.priceMinor < MIN_PRICE_MINOR) {
    throw badRequest('An offer needs a whole price in minor units.')
  }
  if (!isCurrency(input.currency)) throw badRequest('Unsupported currency.')

  if (
    !Number.isSafeInteger(input.deliveryDays) ||
    input.deliveryDays < 1 ||
    input.deliveryDays > MAX_DELIVERY_DAYS
  ) {
    throw badRequest(`Delivery time must be between 1 and ${MAX_DELIVERY_DAYS} days.`)
  }

  const revisions = input.revisions ?? 1
  if (!Number.isSafeInteger(revisions) || revisions < 0 || revisions > MAX_REVISIONS) {
    throw badRequest(`Revisions must be between 0 and ${MAX_REVISIONS}.`)
  }

  const expiresAt = input.expiresAt
  if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) {
    throw badRequest('An offer needs a valid expiry.')
  }
  if (expiresAt.getTime() <= now.getTime()) {
    throw badRequest('An offer must expire in the future.')
  }
  if (expiresAt.getTime() > now.getTime() + MAX_EXPIRY_DAYS * 86_400_000) {
    throw badRequest(`An offer cannot stay open for more than ${MAX_EXPIRY_DAYS} days.`)
  }

  return {
    title: title.slice(0, MAX_TITLE_LENGTH),
    description: description.slice(0, MAX_DESCRIPTION_LENGTH),
    priceMinor: input.priceMinor,
    currency: input.currency,
    deliveryDays: input.deliveryDays,
    revisions,
    serviceId: input.serviceId ?? null,
    milestonePlan: validateMilestonePlan(input.milestonePlan, input.priceMinor),
    licensingRequirements: input.licensingRequirements?.trim().slice(0, MAX_DESCRIPTION_LENGTH) || null,
    expiresAt,
  }
}

function planColumn(plan: MilestonePlanItem[]): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (plan.length === 0) return Prisma.DbNull
  return plan as unknown as Prisma.InputJsonValue
}

/**
 * The other party in a two-person thread. Offers are bilateral, so a group
 * thread would need an explicit recipient rather than a guessed one.
 */
function soleCounterparty(memberIds: string[], actorId: string): string {
  const others = memberIds.filter((id) => id !== actorId)
  if (others.length !== 1) {
    throw badRequest('An offer can only be sent in a one-to-one conversation.')
  }
  return others[0]!
}

export async function sendCustomOffer(
  actor: SessionUser,
  conversationId: string,
  input: CustomOfferInput,
  client: DbClient = db,
): Promise<OfferWithMessage> {
  await enforceRateLimit('offer:create', actor.id)

  const now = new Date()
  const normalised = normaliseOffer(input, now)
  const access = await requireParticipation(actor, conversationId, client)
  const recipientId = soleCounterparty(access.memberIds, actor.id)

  const created = await withTransaction(client, async (tx) => {
    const offer = await tx.customOffer.create({
      data: {
        conversationId: access.id,
        senderId: actor.id,
        recipientId,
        serviceId: normalised.serviceId,
        title: normalised.title,
        description: normalised.description,
        priceMinor: normalised.priceMinor,
        currency: normalised.currency,
        deliveryDays: normalised.deliveryDays,
        revisions: normalised.revisions,
        milestonePlan: planColumn(normalised.milestonePlan),
        licensingRequirements: normalised.licensingRequirements,
        status: 'SENT',
        expiresAt: normalised.expiresAt,
      },
    })

    const message = await createMessageInTransaction(tx, {
      conversationId: access.id,
      senderId: actor.id,
      kind: 'OFFER',
      body: normalised.title,
      offerId: offer.id,
    })

    return { offer, message }
  })

  await announceOffer(actor, created, recipientId, 'offer.received', client)
  return created
}

async function announceOffer(
  actor: SessionUser,
  created: OfferWithMessage,
  recipientId: string,
  type: 'offer.received' | 'offer.countered',
  client: DbClient,
): Promise<void> {
  await publish(channels.conversation(created.offer.conversationId), {
    type,
    id: created.offer.id,
    data: {
      offerId: created.offer.id,
      conversationId: created.offer.conversationId,
      messageId: created.message.id,
      status: created.offer.status,
      priceMinor: created.offer.priceMinor,
      currency: created.offer.currency,
    },
  })

  await notify(
    recipientId,
    {
      group: 'PROJECTS',
      type,
      title:
        type === 'offer.countered'
          ? `${actor.displayName} sent a counter offer`
          : `${actor.displayName} sent you an offer`,
      body: created.offer.title,
      linkUrl: notificationLink.conversation(created.offer.conversationId),
      actorId: actor.id,
      data: { offerId: created.offer.id },
    },
    client,
  )
}

// ---------------------------------------------------------------------------
// Responding
// ---------------------------------------------------------------------------

type ClaimRole = 'RECIPIENT' | 'SENDER'

/**
 * Move an offer out of `SENT` atomically, or explain why it could not move.
 *
 * The `updateMany` is the authorization *and* the concurrency control: the
 * where clause names the actor's role, the required current status and, for
 * acceptance, the expiry. The diagnostic read afterwards runs only on failure
 * and is itself scoped to offers the actor is party to, so a stranger probing
 * ids still gets a flat 404.
 */
async function claimOffer(
  tx: DbClient,
  actor: SessionUser,
  offerId: string,
  role: ClaimRole,
  next: 'ACCEPTED' | 'DECLINED' | 'COUNTERED' | 'WITHDRAWN',
  now: Date,
  options: { requireUnexpired?: boolean } = {},
): Promise<void> {
  const claimed = await tx.customOffer.updateMany({
    where: {
      id: offerId,
      ...(role === 'RECIPIENT' ? { recipientId: actor.id } : { senderId: actor.id }),
      status: 'SENT',
      ...(options.requireUnexpired ? { expiresAt: { gt: now } } : {}),
    },
    data: { status: next, respondedAt: now },
  })
  if (claimed.count === 1) return

  const offer = await tx.customOffer.findFirst({
    where: { id: offerId, OR: [{ recipientId: actor.id }, { senderId: actor.id }] },
    select: { status: true, expiresAt: true, senderId: true, recipientId: true },
  })
  if (!offer) throw notFound('Offer not found.')

  if (role === 'RECIPIENT' && offer.recipientId !== actor.id) {
    throw forbidden('You cannot respond to your own offer.')
  }
  if (role === 'SENDER' && offer.senderId !== actor.id) {
    throw forbidden('Only the sender can withdraw this offer.')
  }
  if (offer.status !== 'SENT') {
    throw conflict(`This offer was already ${offer.status.toLowerCase()}.`)
  }
  throw preconditionFailed('This offer has expired.')
}

export interface AcceptOfferResult {
  project: Project
  offer: CustomOffer
  milestones: Milestone[]
  message: Message
}

export async function acceptOffer(
  actor: SessionUser,
  offerId: string,
  client: DbClient = db,
): Promise<AcceptOfferResult> {
  const now = new Date()

  const result = await withTransaction(client, async (tx) => {
    await claimOffer(tx, actor, offerId, 'RECIPIENT', 'ACCEPTED', now, { requireUnexpired: true })

    // Safe to read unscoped: the claim above already proved this actor is the
    // recipient and that no one else can be mid-acceptance of the same row.
    const offer = await tx.customOffer.findUniqueOrThrow({ where: { id: offerId } })

    const linked = await tx.project.findUnique({
      where: { conversationId: offer.conversationId },
      select: { id: true },
    })
    if (linked) throw conflict('This conversation is already linked to a project.')

    const plan = parseMilestonePlan(offer.milestonePlan)
    const dueAt = new Date(now.getTime() + offer.deliveryDays * 86_400_000)

    const project = await tx.project.create({
      data: {
        number: generateProjectNumber(now),
        title: offer.title,
        brief: offer.description,
        status: 'ACCEPTED',
        // The sender quoted for the work, so they are the provider.
        providerId: offer.senderId,
        clientId: offer.recipientId,
        serviceId: offer.serviceId,
        offerId: offer.id,
        conversationId: offer.conversationId,
        budgetMinor: offer.priceMinor,
        currency: offer.currency,
        deliveryDays: offer.deliveryDays,
        revisionsAllowed: offer.revisions,
        dueAt,
        acceptedAt: now,
        members: {
          create: [
            { userId: offer.senderId, role: 'PRODUCER', canUpload: true },
            // The client uploads references and briefs, so they keep upload
            // rights; delivery approval is a separate permission entirely.
            { userId: offer.recipientId, role: 'CLIENT', canUpload: true },
          ],
        },
      },
    })

    // A project always has at least one milestone, so funding and release have
    // something to point at even when the offer was quoted as a single job.
    const milestoneRows =
      plan.length > 0
        ? plan.map((item, index) => ({
            projectId: project.id,
            position: index + 1,
            title: item.title,
            description: item.description,
            amountMinor: item.amountMinor,
            currency: offer.currency,
            dueAt:
              item.dueInDays != null
                ? new Date(now.getTime() + item.dueInDays * 86_400_000)
                : dueAt,
          }))
        : [
            {
              projectId: project.id,
              position: 1,
              title: offer.title,
              description: null,
              amountMinor: offer.priceMinor,
              currency: offer.currency,
              dueAt,
            },
          ]

    await tx.milestone.createMany({ data: milestoneRows })
    const milestones = await tx.milestone.findMany({
      where: { projectId: project.id },
      orderBy: { position: 'asc' },
    })

    const message = await createMessageInTransaction(tx, {
      conversationId: offer.conversationId,
      senderId: actor.id,
      kind: 'SYSTEM',
      body: `Offer accepted — project ${project.number} created.`,
    })

    await notify(
      offer.senderId,
      {
        group: 'PROJECTS',
        type: 'offer.accepted',
        title: `${actor.displayName} accepted your offer`,
        body: offer.title,
        linkUrl: notificationLink.project(project.id),
        actorId: actor.id,
        data: { offerId: offer.id, projectId: project.id },
      },
      tx,
    )

    await recordAudit(
      {
        actor,
        action: 'offer.accepted',
        subjectType: 'CustomOffer',
        subjectId: offer.id,
        after: {
          projectId: project.id,
          projectNumber: project.number,
          priceMinor: offer.priceMinor,
          currency: offer.currency,
        },
      },
      tx,
    )

    return {
      project,
      offer: { ...offer, status: 'ACCEPTED' as const, respondedAt: now },
      milestones,
      message,
    }
  })

  await publish(channels.conversation(result.offer.conversationId), {
    type: 'offer.accepted',
    id: result.offer.id,
    data: {
      offerId: result.offer.id,
      projectId: result.project.id,
      projectNumber: result.project.number,
      conversationId: result.offer.conversationId,
    },
  })

  return result
}

export async function declineOffer(
  actor: SessionUser,
  offerId: string,
  reason?: string,
  client: DbClient = db,
): Promise<CustomOffer> {
  const now = new Date()

  const offer = await withTransaction(client, async (tx) => {
    // Expiry is not required here: declining a stale offer is the same outcome
    // the expiry job would reach, and refusing it would only confuse the user.
    await claimOffer(tx, actor, offerId, 'RECIPIENT', 'DECLINED', now)
    const declined = await tx.customOffer.findUniqueOrThrow({ where: { id: offerId } })

    await createMessageInTransaction(tx, {
      conversationId: declined.conversationId,
      senderId: actor.id,
      kind: 'SYSTEM',
      body: reason?.trim()
        ? `Offer declined: ${reason.trim().slice(0, 500)}`
        : 'Offer declined.',
    })

    await notify(
      declined.senderId,
      {
        group: 'PROJECTS',
        type: 'offer.declined',
        title: `${actor.displayName} declined your offer`,
        body: declined.title,
        linkUrl: notificationLink.conversation(declined.conversationId),
        actorId: actor.id,
        data: { offerId: declined.id },
      },
      tx,
    )

    return declined
  })

  await publish(channels.conversation(offer.conversationId), {
    type: 'offer.declined',
    id: offer.id,
    data: { offerId: offer.id, conversationId: offer.conversationId },
  })

  return offer
}

export interface CounterOfferResult extends OfferWithMessage {
  originalOfferId: string
}

/**
 * Counter by replacing, not editing. The original is marked `COUNTERED` and a
 * new offer is created in the same transaction, so the thread keeps the full
 * negotiation history and neither side can rewrite terms the other has seen.
 */
export async function counterOffer(
  actor: SessionUser,
  offerId: string,
  input: CustomOfferInput,
  client: DbClient = db,
): Promise<CounterOfferResult> {
  await enforceRateLimit('offer:create', actor.id)

  const now = new Date()
  const normalised = normaliseOffer(input, now)

  const created = await withTransaction(client, async (tx) => {
    await claimOffer(tx, actor, offerId, 'RECIPIENT', 'COUNTERED', now)
    const original = await tx.customOffer.findUniqueOrThrow({ where: { id: offerId } })

    const offer = await tx.customOffer.create({
      data: {
        conversationId: original.conversationId,
        senderId: actor.id,
        recipientId: original.senderId,
        serviceId: normalised.serviceId ?? original.serviceId,
        title: normalised.title,
        description: normalised.description,
        priceMinor: normalised.priceMinor,
        currency: normalised.currency,
        deliveryDays: normalised.deliveryDays,
        revisions: normalised.revisions,
        milestonePlan: planColumn(normalised.milestonePlan),
        licensingRequirements: normalised.licensingRequirements,
        status: 'SENT',
        expiresAt: normalised.expiresAt,
      },
    })

    await tx.customOffer.update({
      where: { id: original.id },
      data: { counterOfferId: offer.id },
    })

    const message = await createMessageInTransaction(tx, {
      conversationId: original.conversationId,
      senderId: actor.id,
      kind: 'OFFER',
      body: normalised.title,
      offerId: offer.id,
    })

    return { offer, message, originalOfferId: original.id, recipientId: original.senderId }
  })

  await announceOffer(actor, created, created.recipientId, 'offer.countered', client)
  return {
    offer: created.offer,
    message: created.message,
    originalOfferId: created.originalOfferId,
  }
}

export async function withdrawOffer(
  actor: SessionUser,
  offerId: string,
  client: DbClient = db,
): Promise<CustomOffer> {
  const now = new Date()

  const offer = await withTransaction(client, async (tx) => {
    await claimOffer(tx, actor, offerId, 'SENDER', 'WITHDRAWN', now)
    const withdrawn = await tx.customOffer.findUniqueOrThrow({ where: { id: offerId } })

    await createMessageInTransaction(tx, {
      conversationId: withdrawn.conversationId,
      senderId: actor.id,
      kind: 'SYSTEM',
      body: 'Offer withdrawn.',
    })

    await notify(
      withdrawn.recipientId,
      {
        group: 'PROJECTS',
        type: 'offer.withdrawn',
        title: `${actor.displayName} withdrew an offer`,
        body: withdrawn.title,
        linkUrl: notificationLink.conversation(withdrawn.conversationId),
        actorId: actor.id,
        data: { offerId: withdrawn.id },
      },
      tx,
    )

    return withdrawn
  })

  await publish(channels.conversation(offer.conversationId), {
    type: 'offer.withdrawn',
    id: offer.id,
    data: { offerId: offer.id, conversationId: offer.conversationId },
  })

  return offer
}

// ---------------------------------------------------------------------------
// Reading and maintenance
// ---------------------------------------------------------------------------

export async function getOffer(
  actor: SessionUser,
  offerId: string,
  client: DbClient = db,
): Promise<CustomOffer> {
  const offer = await client.customOffer.findFirst({
    where: { id: offerId, conversation: { members: { some: { userId: actor.id } } } },
  })
  if (!offer) throw notFound('Offer not found.')
  return offer
}

export async function listOffersForConversation(
  actor: SessionUser,
  conversationId: string,
  client: DbClient = db,
): Promise<CustomOffer[]> {
  await requireParticipation(actor, conversationId, client)
  return client.customOffer.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
  })
}

/**
 * Job entry point. Expiry is applied lazily by `acceptOffer`'s predicate too, so
 * this job only keeps the stored status honest for lists and dashboards — it is
 * never what stops a late acceptance.
 */
export async function expireOffers(now: Date = new Date(), client: DbClient = db): Promise<number> {
  const result = await client.customOffer.updateMany({
    where: { status: 'SENT', expiresAt: { lte: now } },
    data: { status: 'EXPIRED' },
  })
  return result.count
}
