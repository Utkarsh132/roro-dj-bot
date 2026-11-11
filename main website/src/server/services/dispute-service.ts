import 'server-only'
import type {
  Dispute,
  DisputeEvidence,
  DisputeMessage,
  DisputeStatus,
  Prisma,
  PrismaClient,
} from '@/generated/prisma'
import { hasStaffRole, isStaff, type SessionUser } from '@/lib/auth'
import { randomToken } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '@/lib/errors'
import { recordAudit } from './audit-service'
import { notify } from './notification-service'
import { refundPayment } from './payment-service'
import { NO_RECIPIENT_FACING_PAGE } from '@/lib/notification-links'

/**
 * Disputes.
 *
 * A dispute file contains two kinds of writing: what the parties say to each
 * other, and what staff say to each other about the parties. The second kind
 * decides outcomes and must never reach a party, so `isStaffOnly` is part of
 * every read predicate in this file rather than a filter applied after loading.
 * Filtering in JavaScript would mean the confidential rows had already been sent
 * to the application layer, one careless `include` away from a leak.
 */

// ---------------------------------------------------------------------------
// Plumbing
// ---------------------------------------------------------------------------

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const NUMBER_LENGTH = 8

export function generateDisputeNumber(
  now: Date = new Date(),
  randomSource: (bytes: number) => string = randomToken,
): string {
  const raw = randomSource(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: NUMBER_LENGTH }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `ROR-D-${now.getUTCFullYear()}-${body}`
}

// ---------------------------------------------------------------------------
// Access predicates
// ---------------------------------------------------------------------------

function isSupportStaff(actor: SessionUser): boolean {
  return hasStaffRole(actor, 'SUPPORT', 'MODERATOR')
}

/** Every way of being a party to a dispute, expressed as one relation filter. */
export function disputePartyWhere(actor: SessionUser): Prisma.DisputeWhereInput {
  return {
    OR: [
      { raisedById: actor.id },
      { order: { buyerId: actor.id } },
      { order: { items: { some: { sellerId: actor.id } } } },
      { project: { clientId: actor.id } },
      { project: { providerId: actor.id } },
    ],
  }
}

function disputeAccessWhere(actor: SessionUser): Prisma.DisputeWhereInput {
  return isSupportStaff(actor) ? {} : disputePartyWhere(actor)
}

async function loadDispute(
  client: DbClient,
  actor: SessionUser,
  disputeId: string,
): Promise<Dispute> {
  const dispute = await client.dispute.findFirst({
    where: { id: disputeId, ...disputeAccessWhere(actor) },
  })
  if (!dispute) throw notFound('Dispute not found.')
  return dispute
}

const OPEN_STATUSES: readonly DisputeStatus[] = ['OPEN', 'UNDER_REVIEW', 'AWAITING_RESPONSE']

function assertOpen(dispute: Dispute): void {
  if (!OPEN_STATUSES.includes(dispute.status)) {
    throw conflict('This dispute has been closed.', { status: dispute.status })
  }
}

// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------

export interface OpenDisputeInput {
  orderId?: string
  projectId?: string
  reason: string
  description: string
  desiredOutcome?: string | null
}

/**
 * Open a dispute against an order or a project.
 *
 * The subject moves to `DISPUTED` in the same transaction as the dispute row:
 * a dispute against an order that still looks completed would let a payout run
 * pay out money that is under challenge.
 */
export async function openDispute(
  actor: SessionUser,
  input: OpenDisputeInput,
  client: DbClient = db,
): Promise<Dispute> {
  if (Boolean(input.orderId) === Boolean(input.projectId)) {
    throw badRequest('A dispute is about either an order or a project.')
  }

  const outcome = await inTransaction(client, async (tx) => {
    let currency = 'EUR'
    let counterpartyIds: string[] = []

    if (input.orderId) {
      // Buyer or one of the sellers on the order — nobody else can even see it.
      const order = await tx.order.findFirst({
        where: {
          id: input.orderId,
          OR: [{ buyerId: actor.id }, { items: { some: { sellerId: actor.id } } }],
        },
        select: { id: true, buyerId: true, currency: true, status: true, items: { select: { sellerId: true } } },
      })
      if (!order) throw notFound('Order not found.')
      if (order.status === 'NEW' || order.status === 'AWAITING_PAYMENT') {
        throw preconditionFailed('There is nothing to dispute on an unpaid order.')
      }
      currency = order.currency
      counterpartyIds = [order.buyerId, ...order.items.map((item) => item.sellerId)].filter(
        (id) => id !== actor.id,
      )

      await tx.order.updateMany({
        where: { id: order.id, status: { notIn: ['DISPUTED', 'REFUNDED', 'CANCELLED'] } },
        data: { status: 'DISPUTED' },
      })
    } else {
      const project = await tx.project.findFirst({
        where: {
          id: input.projectId,
          OR: [{ clientId: actor.id }, { providerId: actor.id }],
        },
        select: { id: true, clientId: true, providerId: true, currency: true, status: true },
      })
      if (!project) throw notFound('Project not found.')
      if (project.status === 'CANCELLED') {
        throw preconditionFailed('This project was cancelled before any work was owed.')
      }
      currency = project.currency
      counterpartyIds = [project.clientId, project.providerId].filter((id) => id !== actor.id)

      await tx.project.updateMany({
        where: { id: project.id, status: { notIn: ['DISPUTED', 'CANCELLED'] } },
        data: { status: 'DISPUTED' },
      })
    }

    const dispute = await tx.dispute.create({
      data: {
        number: generateDisputeNumber(),
        status: 'OPEN',
        raisedById: actor.id,
        orderId: input.orderId ?? null,
        projectId: input.projectId ?? null,
        reason: input.reason,
        description: input.description,
        desiredOutcome: input.desiredOutcome ?? null,
        currency,
      },
    })

    return { dispute, counterpartyIds }
  })

  for (const userId of new Set(outcome.counterpartyIds)) {
    await notify(userId, {
      group: 'SUPPORT',
      type: 'dispute.opened',
      title: `${actor.displayName} opened a dispute`,
      body: outcome.dispute.reason,
      linkUrl: NO_RECIPIENT_FACING_PAGE,
      actorId: actor.id,
    })
  }

  return outcome.dispute
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export interface AddDisputeMessageInput {
  disputeId: string
  body: string
  /** Internal staff note. Only staff may set it, and only staff can ever read it. */
  isStaffOnly?: boolean
}

export async function addDisputeMessage(
  actor: SessionUser,
  input: AddDisputeMessageInput,
  client: DbClient = db,
): Promise<DisputeMessage> {
  const body = input.body.trim()
  if (body === '') throw badRequest('Write a message first.')

  const dispute = await loadDispute(client, actor, input.disputeId)
  assertOpen(dispute)

  const staffOnly = input.isStaffOnly === true
  if (staffOnly && !isStaff(actor)) {
    // A party who could write a staff-only note would be writing into a channel
    // they cannot read, which is a confusing way to lose a message at best.
    throw forbidden('Only Roro staff can leave internal notes.')
  }

  const message = await client.disputeMessage.create({
    data: { disputeId: dispute.id, authorId: actor.id, body, isStaffOnly: staffOnly },
  })

  if (!staffOnly) {
    const recipients = await partyIdsFor(client, dispute)
    for (const userId of recipients.filter((id) => id !== actor.id)) {
      await notify(userId, {
        group: 'SUPPORT',
        type: 'dispute.message',
        title: `New message on dispute ${dispute.number}`,
        linkUrl: NO_RECIPIENT_FACING_PAGE,
        actorId: actor.id,
      })
    }
  }

  return message
}

export type DisputeMessageView = Prisma.DisputeMessageGetPayload<{
  include: { author: { select: { id: true; handle: true; displayName: true } } }
}>

/**
 * Read the message thread.
 *
 * `isStaffOnly: false` is part of the `where` for non-staff callers. Do not
 * "simplify" this into a post-query filter — the point is that the confidential
 * rows are never selected in the first place.
 */
export async function listDisputeMessages(
  actor: SessionUser,
  input: { disputeId: string; limit?: number; cursor?: string },
  client: DbClient = db,
): Promise<DisputeMessageView[]> {
  const dispute = await loadDispute(client, actor, input.disputeId)
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 200)

  return client.disputeMessage.findMany({
    where: {
      disputeId: dispute.id,
      ...(isStaff(actor) ? {} : { isStaffOnly: false }),
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    include: { author: { select: { id: true, handle: true, displayName: true } } },
  })
}

async function partyIdsFor(client: DbClient, dispute: Dispute): Promise<string[]> {
  const ids = new Set<string>([dispute.raisedById])
  if (dispute.orderId) {
    const order = await client.order.findUnique({
      where: { id: dispute.orderId },
      select: { buyerId: true, items: { select: { sellerId: true } } },
    })
    if (order) {
      ids.add(order.buyerId)
      for (const item of order.items) ids.add(item.sellerId)
    }
  }
  if (dispute.projectId) {
    const project = await client.project.findUnique({
      where: { id: dispute.projectId },
      select: { clientId: true, providerId: true },
    })
    if (project) {
      ids.add(project.clientId)
      ids.add(project.providerId)
    }
  }
  return [...ids]
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

export async function submitEvidence(
  actor: SessionUser,
  input: { disputeId: string; assetId?: string | null; note?: string | null },
  client: DbClient = db,
): Promise<DisputeEvidence> {
  if (!input.assetId && !input.note?.trim()) {
    throw badRequest('Attach a file or write a note.')
  }

  const dispute = await loadDispute(client, actor, input.disputeId)
  assertOpen(dispute)

  let assetId: string | null = null
  if (input.assetId) {
    // Evidence is uploaded, never referenced: you can only file a file you own.
    const asset = await client.asset.findFirst({
      where: { id: input.assetId, ownerId: actor.id },
      select: { id: true },
    })
    if (!asset) throw notFound('File not found.')
    assetId = asset.id
  }

  return client.disputeEvidence.create({
    data: {
      disputeId: dispute.id,
      submittedById: actor.id,
      assetId,
      note: input.note?.trim() || null,
    },
  })
}

// ---------------------------------------------------------------------------
// Staff handling
// ---------------------------------------------------------------------------

export async function assignDispute(
  actor: SessionUser,
  input: { disputeId: string; assigneeId: string | null },
  client: DbClient = db,
): Promise<Dispute> {
  if (!isSupportStaff(actor)) throw forbidden('Disputes are handled by Roro support.')

  const dispute = await client.dispute.findUnique({ where: { id: input.disputeId } })
  if (!dispute) throw notFound('Dispute not found.')
  assertOpen(dispute)

  if (input.assigneeId) {
    const assignee = await client.user.findFirst({
      where: { id: input.assigneeId, staffRole: { not: null } },
      select: { id: true },
    })
    if (!assignee) throw badRequest('A dispute can only be assigned to a staff account.')
  }

  const updated = await client.dispute.update({
    where: { id: dispute.id },
    data: {
      assignedToId: input.assigneeId,
      status: dispute.status === 'OPEN' ? 'UNDER_REVIEW' : dispute.status,
    },
  })

  await recordAudit(
    {
      actor,
      action: 'dispute.assigned',
      subjectType: 'Dispute',
      subjectId: dispute.id,
      before: { assignedToId: dispute.assignedToId },
      after: { assignedToId: updated.assignedToId },
    },
    client,
  )

  return updated
}

export type ResolutionOutcome = Extract<
  DisputeStatus,
  'RESOLVED_BUYER' | 'RESOLVED_SELLER' | 'RESOLVED_SPLIT'
>

export interface ResolveDisputeInput {
  disputeId: string
  outcome: ResolutionOutcome
  /** Written for the parties: what was decided and why. */
  resolution: string
  refund?: {
    paymentId: string
    amountMinor: number
  }
}

/**
 * Close a dispute with a decision.
 *
 * Staff only, and the refund goes through `payment-service`, which is the one
 * place that knows how much of a payment is still refundable. The dispute row,
 * the subject's status and the audit entry are written in one transaction so a
 * dispute can never be recorded as resolved-for-buyer with no trace of why.
 *
 * The refund is executed after that transaction commits and its own reservation
 * is transactional inside `refundPayment`; a PSP round trip must not be held
 * inside our transaction, so the refund is reserved-then-sent there rather than
 * nested here.
 */
export async function resolveDispute(
  actor: SessionUser,
  input: ResolveDisputeInput,
  client: DbClient = db,
): Promise<Dispute> {
  if (!hasStaffRole(actor, 'SUPPORT')) {
    throw forbidden('Disputes are resolved by Roro support.')
  }
  const resolution = input.resolution.trim()
  if (resolution.length < 3) throw badRequest('Record the decision and its reason.')

  const dispute = await client.dispute.findUnique({ where: { id: input.disputeId } })
  if (!dispute) throw notFound('Dispute not found.')
  assertOpen(dispute)

  if (input.refund) {
    if (!Number.isInteger(input.refund.amountMinor) || input.refund.amountMinor <= 0) {
      throw badRequest('A refund needs a positive amount.')
    }
    if (input.outcome === 'RESOLVED_SELLER') {
      throw badRequest('A decision in the seller’s favour does not carry a refund.')
    }
    await refundPayment(
      actor,
      {
        paymentId: input.refund.paymentId,
        amountMinor: input.refund.amountMinor,
        reason: `Dispute ${dispute.number}`,
      },
      client,
    )
  }

  const resolved = await inTransaction(client, async (tx) => {
    const claimed = await tx.dispute.updateMany({
      where: { id: dispute.id, status: dispute.status },
      data: {
        status: input.outcome,
        resolution,
        resolvedAt: new Date(),
        refundMinor: input.refund?.amountMinor ?? null,
      },
    })
    if (claimed.count === 0) {
      throw conflict('The dispute changed while it was being resolved. Try again.')
    }

    // The subject comes off DISPUTED so payouts and reviews can proceed again.
    if (dispute.orderId) {
      await tx.order.updateMany({
        where: { id: dispute.orderId, status: 'DISPUTED' },
        data: { status: input.outcome === 'RESOLVED_BUYER' && input.refund ? 'REFUNDED' : 'COMPLETED' },
      })
    }
    if (dispute.projectId) {
      await tx.project.updateMany({
        where: { id: dispute.projectId, status: 'DISPUTED' },
        data:
          input.outcome === 'RESOLVED_BUYER'
            ? { status: 'CANCELLED', cancelledAt: new Date() }
            : { status: 'ACTIVE' },
      })
    }

    await recordAudit(
      {
        actor,
        action: 'dispute.resolved',
        subjectType: 'Dispute',
        subjectId: dispute.id,
        reason: resolution,
        before: { status: dispute.status },
        after: { status: input.outcome, refundMinor: input.refund?.amountMinor ?? null },
      },
      tx,
    )

    const updated = await tx.dispute.findUnique({ where: { id: dispute.id } })
    if (!updated) throw notFound('Dispute not found.')
    return updated
  })

  for (const userId of await partyIdsFor(client, resolved)) {
    await notify(userId, {
      group: 'SUPPORT',
      type: 'dispute.resolved',
      title: `Dispute ${resolved.number} has been resolved`,
      body: resolution,
      linkUrl: NO_RECIPIENT_FACING_PAGE,
    })
  }

  return resolved
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ListDisputesInput {
  status?: DisputeStatus | DisputeStatus[]
  /** Staff only: narrow to one handler's queue. */
  assignedToId?: string
  limit?: number
  cursor?: string
}

export interface DisputePage {
  items: Dispute[]
  nextCursor: string | null
}

export async function listDisputes(
  actor: SessionUser,
  input: ListDisputesInput = {},
  client: DbClient = db,
): Promise<DisputePage> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50)
  const staff = isSupportStaff(actor)

  const where: Prisma.DisputeWhereInput = {
    ...disputeAccessWhere(actor),
    ...(input.status
      ? { status: Array.isArray(input.status) ? { in: input.status } : input.status }
      : {}),
    ...(staff && input.assignedToId ? { assignedToId: input.assignedToId } : {}),
  }

  const items = await client.dispute.findMany({
    where,
    orderBy: { openedAt: 'desc' },
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const nextCursor = items.length > limit ? (items[limit - 1]?.id ?? null) : null
  return { items: items.slice(0, limit), nextCursor }
}

export async function getDispute(
  actor: SessionUser,
  disputeId: string,
  client: DbClient = db,
): Promise<Dispute> {
  return loadDispute(client, actor, disputeId)
}
