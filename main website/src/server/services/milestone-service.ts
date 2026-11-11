import 'server-only'
import type {
  Deliverable,
  Milestone,
  MilestoneStatus,
  Prisma,
  PrismaClient,
} from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, notFound, preconditionFailed } from '@/lib/errors'
import { isCurrency } from '@/lib/money'
import { issueSystemDownloadGrant, type IssuedDownloadGrant } from './asset-service'
import { notify } from './notification-service'
import { fundMilestone as startMilestoneFunding, type OrderPaymentResult } from './payment-service'
import { notificationLink } from '@/lib/notification-links'

/**
 * Milestones and deliverables.
 *
 * Money on a milestone is escrowed, never paid straight through: funding puts
 * it in hold, and only an explicit release moves it into the provider's
 * earnings. `payout-service` counts `RELEASED` milestones and nothing else, so
 * the status on this row is the authoritative answer to "has the provider been
 * paid for this?".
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

// ---------------------------------------------------------------------------
// The status machine
// ---------------------------------------------------------------------------

const TRANSITIONS: Record<MilestoneStatus, readonly MilestoneStatus[]> = {
  PLANNED: ['FUNDED', 'CANCELLED'],
  FUNDED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['SUBMITTED', 'CANCELLED'],
  SUBMITTED: ['APPROVED', 'REJECTED', 'IN_PROGRESS'],
  // Approval and release are usually the same instant, but a split exists so a
  // dispute can freeze the money after the work was accepted.
  APPROVED: ['RELEASED'],
  REJECTED: ['IN_PROGRESS', 'CANCELLED'],
  RELEASED: [],
  CANCELLED: [],
}

export function canTransitionMilestone(from: MilestoneStatus, to: MilestoneStatus): boolean {
  return TRANSITIONS[from].includes(to)
}

function assertTransition(from: MilestoneStatus, to: MilestoneStatus): void {
  if (!canTransitionMilestone(from, to)) {
    throw conflict(`A ${from.toLowerCase().replace('_', ' ')} milestone cannot move to ${to.toLowerCase().replace('_', ' ')}.`, {
      from,
      to,
    })
  }
}

// ---------------------------------------------------------------------------
// Access predicates
// ---------------------------------------------------------------------------

function memberProjectWhere(actor: SessionUser): Prisma.ProjectWhereInput {
  if (hasStaffRole(actor, 'SUPPORT', 'MODERATOR')) return {}
  return {
    OR: [
      { clientId: actor.id },
      { providerId: actor.id },
      { members: { some: { userId: actor.id } } },
    ],
  }
}

type Role = 'CLIENT' | 'PROVIDER' | 'MEMBER'

function milestoneWhere(actor: SessionUser, milestoneId: string, role: Role): Prisma.MilestoneWhereInput {
  const project: Prisma.ProjectWhereInput =
    role === 'CLIENT'
      ? { clientId: actor.id }
      : role === 'PROVIDER'
        ? { providerId: actor.id }
        : memberProjectWhere(actor)
  return { id: milestoneId, project }
}

type MilestoneWithProject = Prisma.MilestoneGetPayload<{
  include: { project: { select: { id: true; title: true; clientId: true; providerId: true; status: true } } }
}>

async function loadMilestone(
  client: DbClient,
  actor: SessionUser,
  milestoneId: string,
  role: Role,
): Promise<MilestoneWithProject> {
  const milestone = await client.milestone.findFirst({
    where: milestoneWhere(actor, milestoneId, role),
    include: {
      project: { select: { id: true, title: true, clientId: true, providerId: true, status: true } },
    },
  })
  if (!milestone) throw notFound('Milestone not found.')
  return milestone
}

/** Claim a status change conditionally, so two callers cannot both win. */
async function claimStatus(
  client: DbClient,
  milestone: Pick<Milestone, 'id' | 'status'>,
  to: MilestoneStatus,
  data: Prisma.MilestoneUpdateManyMutationInput = {},
): Promise<Milestone> {
  const claimed = await client.milestone.updateMany({
    where: { id: milestone.id, status: milestone.status },
    data: { ...data, status: to },
  })
  if (claimed.count === 0) {
    throw conflict('The milestone changed while you were working on it. Try again.')
  }
  const updated = await client.milestone.findUnique({ where: { id: milestone.id } })
  if (!updated) throw notFound('Milestone not found.')
  return updated
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

export interface MilestonePlanItem {
  title: string
  description?: string | null
  amountMinor: number
  dueAt?: Date | null
}

/**
 * Replace-free milestone creation: milestones are appended after the highest
 * existing position, so funding an early milestone can never be invalidated by
 * a later re-plan.
 */
export async function createMilestones(
  actor: SessionUser,
  input: { projectId: string; milestones: MilestonePlanItem[] },
  client: DbClient = db,
): Promise<Milestone[]> {
  if (input.milestones.length === 0) throw badRequest('Add at least one milestone.')

  return inTransaction(client, async (tx) => {
    // Either party may plan the work, but nobody else can.
    const project = await tx.project.findFirst({
      where: { id: input.projectId, OR: [{ clientId: actor.id }, { providerId: actor.id }] },
      select: { id: true, currency: true, status: true },
    })
    if (!project) throw notFound('Project not found.')
    if (!['REQUESTED', 'ACCEPTED', 'ACTIVE', 'IN_REVIEW'].includes(project.status)) {
      throw conflict('Milestones cannot be added to a closed project.')
    }
    if (!isCurrency(project.currency)) throw badRequest('Unsupported project currency.')

    for (const item of input.milestones) {
      if (!Number.isInteger(item.amountMinor) || item.amountMinor <= 0) {
        throw badRequest('Every milestone needs a positive amount.')
      }
    }

    const last = await tx.milestone.findFirst({
      where: { projectId: project.id },
      orderBy: { position: 'desc' },
      select: { position: true },
    })
    const base = (last?.position ?? 0) + 1

    await tx.milestone.createMany({
      data: input.milestones.map((item, index) => ({
        projectId: project.id,
        position: base + index,
        title: item.title,
        description: item.description ?? null,
        amountMinor: item.amountMinor,
        // Currency is inherited from the project so a milestone can never be
        // funded in a currency the contract was not priced in.
        currency: project.currency,
        dueAt: item.dueAt ?? null,
      })),
    })

    return tx.milestone.findMany({
      where: { projectId: project.id, position: { gte: base } },
      orderBy: { position: 'asc' },
    })
  })
}

// ---------------------------------------------------------------------------
// Funding and release
// ---------------------------------------------------------------------------

/**
 * Put the milestone amount into escrow.
 *
 * The charge itself belongs to `payment-service`, which writes the `Payment`
 * row and the milestone side effects in one transaction and deliberately keeps
 * the PSP round trip outside it — wrapping that call in a second transaction
 * here would hold row locks open across somebody else's outage. The milestone
 * only becomes `FUNDED` when the provider confirms by webhook.
 */
export async function fundMilestone(
  actor: SessionUser,
  input: { milestoneId: string },
  client: DbClient = db,
): Promise<OrderPaymentResult> {
  const milestone = await loadMilestone(client, actor, input.milestoneId, 'CLIENT')
  if (milestone.project.status === 'CANCELLED' || milestone.project.status === 'COMPLETED') {
    throw conflict('This project is closed.')
  }
  assertTransition(milestone.status, 'FUNDED')

  return startMilestoneFunding(actor, { milestoneId: milestone.id }, client)
}

export async function startMilestone(
  actor: SessionUser,
  input: { milestoneId: string },
  client: DbClient = db,
): Promise<Milestone> {
  const milestone = await loadMilestone(client, actor, input.milestoneId, 'PROVIDER')
  assertTransition(milestone.status, 'IN_PROGRESS')
  const updated = await claimStatus(client, milestone, 'IN_PROGRESS')

  await notify(milestone.project.clientId, {
    group: 'PROJECTS',
    type: 'milestone.started',
    title: `Work started on “${milestone.title}”`,
    linkUrl: notificationLink.project(milestone.projectId),
    actorId: actor.id,
  })
  return updated
}

/**
 * Move escrowed money to the provider's balance.
 *
 * Client-initiated, or staff as part of a dispute resolution. There is no
 * provider-initiated path: releasing your own escrow would make the hold
 * meaningless.
 */
export async function releaseMilestone(
  actor: SessionUser,
  input: { milestoneId: string },
  client: DbClient = db,
): Promise<Milestone> {
  const staff = hasStaffRole(actor, 'SUPPORT')
  const milestone = await loadMilestone(client, actor, input.milestoneId, staff ? 'MEMBER' : 'CLIENT')

  const now = new Date()
  if (milestone.status === 'FUNDED' || milestone.status === 'SUBMITTED') {
    // Releasing straight from held money implies acceptance of the work.
    const approved = await claimStatus(client, milestone, 'APPROVED', { approvedAt: now })
    return releaseApproved(client, approved, actor)
  }
  assertTransition(milestone.status, 'RELEASED')
  return releaseApproved(client, milestone, actor)
}

async function releaseApproved(
  client: DbClient,
  milestone: Milestone,
  actor: SessionUser,
): Promise<Milestone> {
  const released = await claimStatus(client, milestone, 'RELEASED', { releasedAt: new Date() })
  const project = await client.project.findUnique({
    where: { id: released.projectId },
    select: { providerId: true, title: true },
  })
  if (project) {
    await notify(project.providerId, {
      group: 'PAYMENTS',
      type: 'milestone.released',
      title: `Funds released for “${released.title}”`,
      linkUrl: notificationLink.project(released.projectId),
      actorId: actor.id,
    })
  }
  return released
}

// ---------------------------------------------------------------------------
// Deliverables
// ---------------------------------------------------------------------------

export interface SubmitDeliverableInput {
  milestoneId: string
  title: string
  notes?: string | null
  /** Assets the submitter owns. Ownership is checked, not assumed. */
  assetIds: string[]
  labels?: Record<string, string>
}

export type DeliverableWithFiles = Prisma.DeliverableGetPayload<{ include: { files: true } }>

/**
 * Provider submits work against a milestone.
 *
 * Versions are per milestone and monotonic, so a revision cycle leaves the
 * earlier submission intact — a dispute needs to see what was delivered first,
 * not only the last attempt.
 */
export async function submitDeliverable(
  actor: SessionUser,
  input: SubmitDeliverableInput,
  client: DbClient = db,
): Promise<DeliverableWithFiles> {
  if (input.assetIds.length === 0) throw badRequest('Attach at least one file.')

  const outcome = await inTransaction(client, async (tx) => {
    const milestone = await loadMilestone(tx, actor, input.milestoneId, 'PROVIDER')
    if (milestone.status !== 'IN_PROGRESS' && milestone.status !== 'REJECTED') {
      assertTransition(milestone.status, 'SUBMITTED')
    }

    const owned = await tx.asset.findMany({
      where: { id: { in: input.assetIds }, ownerId: actor.id, status: 'READY' },
      select: { id: true },
    })
    if (owned.length !== new Set(input.assetIds).size) {
      throw notFound('One or more of those files could not be found.')
    }

    const previous = await tx.deliverable.findFirst({
      where: { milestoneId: milestone.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    })

    const deliverable = await tx.deliverable.create({
      data: {
        projectId: milestone.projectId,
        milestoneId: milestone.id,
        submittedById: actor.id,
        title: input.title,
        notes: input.notes ?? null,
        status: 'SUBMITTED',
        version: (previous?.version ?? 0) + 1,
        files: {
          create: owned.map((asset) => ({
            assetId: asset.id,
            label: input.labels?.[asset.id] ?? null,
          })),
        },
      },
      include: { files: true },
    })

    if (milestone.status !== 'SUBMITTED') {
      await claimStatus(tx, milestone, 'SUBMITTED', { submittedAt: new Date() })
    }

    return { deliverable, clientId: milestone.project.clientId, projectId: milestone.projectId }
  })

  await notify(outcome.clientId, {
    group: 'PROJECTS',
    type: 'deliverable.submitted',
    title: `${actor.displayName} submitted “${outcome.deliverable.title}”`,
    linkUrl: notificationLink.project(outcome.projectId),
    actorId: actor.id,
  })

  return outcome.deliverable
}

async function loadDeliverableForClient(
  client: DbClient,
  actor: SessionUser,
  deliverableId: string,
): Promise<Prisma.DeliverableGetPayload<{ include: { milestone: true } }>> {
  const deliverable = await client.deliverable.findFirst({
    where: { id: deliverableId, project: { clientId: actor.id } },
    include: { milestone: true },
  })
  if (!deliverable) throw notFound('Deliverable not found.')
  return deliverable
}

export interface AcceptDeliverableResult {
  deliverable: Deliverable
  milestone: Milestone | null
}

/**
 * Client accepts the work.
 *
 * Acceptance and release are one transaction: a client who has accepted must
 * not be able to leave the provider unpaid because a second call failed.
 */
export async function acceptDeliverable(
  actor: SessionUser,
  input: { deliverableId: string; note?: string },
  client: DbClient = db,
): Promise<AcceptDeliverableResult> {
  const outcome = await inTransaction(client, async (tx) => {
    const deliverable = await loadDeliverableForClient(tx, actor, input.deliverableId)
    if (deliverable.status !== 'SUBMITTED') {
      throw conflict('This deliverable has already been reviewed.')
    }

    const now = new Date()
    const accepted = await tx.deliverable.update({
      where: { id: deliverable.id },
      data: { status: 'ACCEPTED', reviewNote: input.note ?? null },
    })

    let milestone: Milestone | null = null
    if (deliverable.milestone) {
      const current = deliverable.milestone
      if (current.status === 'SUBMITTED') {
        const approved = await claimStatus(tx, current, 'APPROVED', { approvedAt: now })
        milestone = await claimStatus(tx, approved, 'RELEASED', { releasedAt: now })
      } else {
        milestone = current
      }
    }

    // Once nothing is left outstanding the project itself is delivered; the
    // client still has to complete it, which is what generates the rights record.
    const outstanding = await tx.milestone.count({
      where: {
        projectId: deliverable.projectId,
        status: { in: ['PLANNED', 'FUNDED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED'] },
      },
    })
    if (outstanding === 0) {
      await tx.project.updateMany({
        where: { id: deliverable.projectId, status: { in: ['ACTIVE', 'IN_REVIEW'] } },
        data: { status: 'DELIVERED', deliveredAt: now },
      })
    }

    const project = await tx.project.findUnique({
      where: { id: deliverable.projectId },
      select: { providerId: true },
    })

    return { deliverable: accepted, milestone, providerId: project?.providerId ?? null }
  })

  if (outcome.providerId) {
    await notify(outcome.providerId, {
      group: 'PROJECTS',
      type: 'deliverable.accepted',
      title: `${actor.displayName} accepted “${outcome.deliverable.title}”`,
      linkUrl: notificationLink.project(outcome.deliverable.projectId),
      actorId: actor.id,
    })
  }

  return { deliverable: outcome.deliverable, milestone: outcome.milestone }
}

/**
 * Client sends the work back for another pass.
 *
 * The project's revision allowance is consumed here, by `project-service`'s
 * rule rather than a second copy of it, so the count cannot drift between the
 * two entry points.
 */
export async function requestDeliverableRevision(
  actor: SessionUser,
  input: { deliverableId: string; note: string },
  client: DbClient = db,
): Promise<Deliverable> {
  const outcome = await inTransaction(client, async (tx) => {
    const deliverable = await loadDeliverableForClient(tx, actor, input.deliverableId)
    if (deliverable.status !== 'SUBMITTED') {
      throw conflict('This deliverable has already been reviewed.')
    }

    const project = await tx.project.findFirst({
      where: { id: deliverable.projectId, clientId: actor.id },
      select: { id: true, providerId: true, revisionsAllowed: true, revisionsUsed: true },
    })
    if (!project) throw notFound('Project not found.')

    if (project.revisionsUsed >= project.revisionsAllowed) {
      throw preconditionFailed(
        `This project includes ${project.revisionsAllowed} revision${project.revisionsAllowed === 1 ? '' : 's'} and they have all been used. Agree extra revisions with the provider first.`,
        { revisionsAllowed: project.revisionsAllowed, revisionsUsed: project.revisionsUsed },
      )
    }

    const claimed = await tx.project.updateMany({
      where: {
        id: project.id,
        clientId: actor.id,
        revisionsUsed: { lt: project.revisionsAllowed },
      },
      data: { revisionsUsed: { increment: 1 } },
    })
    if (claimed.count === 0) {
      throw conflict('The project changed while the revision was being requested. Try again.')
    }

    const updated = await tx.deliverable.update({
      where: { id: deliverable.id },
      data: { status: 'REVISION_REQUESTED', reviewNote: input.note },
    })

    if (deliverable.milestone && deliverable.milestone.status === 'SUBMITTED') {
      await claimStatus(tx, deliverable.milestone, 'IN_PROGRESS')
    }

    return { deliverable: updated, providerId: project.providerId }
  })

  await notify(outcome.providerId, {
    group: 'PROJECTS',
    type: 'deliverable.revision_requested',
    title: `${actor.displayName} requested changes to “${outcome.deliverable.title}”`,
    body: input.note,
    linkUrl: notificationLink.project(outcome.deliverable.projectId),
    actorId: actor.id,
  })

  return outcome.deliverable
}

/** A rejection stops the milestone rather than asking for another pass. */
export async function rejectDeliverable(
  actor: SessionUser,
  input: { deliverableId: string; note: string },
  client: DbClient = db,
): Promise<Deliverable> {
  const outcome = await inTransaction(client, async (tx) => {
    const deliverable = await loadDeliverableForClient(tx, actor, input.deliverableId)
    if (deliverable.status !== 'SUBMITTED') {
      throw conflict('This deliverable has already been reviewed.')
    }

    const updated = await tx.deliverable.update({
      where: { id: deliverable.id },
      data: { status: 'REJECTED', reviewNote: input.note },
    })
    if (deliverable.milestone && deliverable.milestone.status === 'SUBMITTED') {
      await claimStatus(tx, deliverable.milestone, 'REJECTED')
    }
    const project = await tx.project.findUnique({
      where: { id: deliverable.projectId },
      select: { providerId: true },
    })
    return { deliverable: updated, providerId: project?.providerId ?? null }
  })

  if (outcome.providerId) {
    await notify(outcome.providerId, {
      group: 'PROJECTS',
      type: 'deliverable.rejected',
      title: `${actor.displayName} rejected “${outcome.deliverable.title}”`,
      body: input.note,
      linkUrl: notificationLink.project(outcome.deliverable.projectId),
      actorId: actor.id,
    })
  }

  return outcome.deliverable
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export type MilestoneWithDeliverables = Prisma.MilestoneGetPayload<{
  include: { deliverables: { include: { files: true } } }
}>

export async function listMilestones(
  actor: SessionUser,
  projectId: string,
  client: DbClient = db,
): Promise<MilestoneWithDeliverables[]> {
  const project = await client.project.findFirst({
    where: { id: projectId, ...memberProjectWhere(actor) },
    select: { id: true },
  })
  if (!project) throw notFound('Project not found.')

  return client.milestone.findMany({
    where: { projectId: project.id },
    orderBy: { position: 'asc' },
    include: { deliverables: { include: { files: true }, orderBy: { version: 'desc' } } },
  })
}

/**
 * Grant a project member a short-lived download of a deliverable file.
 *
 * The membership predicate below is the whole entitlement check; the grant is
 * then minted by `asset-service`. Deliverable assets belong to the provider, so
 * the client is never their owner and `issueDownloadGrant` would refuse — the
 * system variant exists for exactly this just-proven entitlement.
 */
export async function issueDeliverableFileDownload(
  actor: SessionUser,
  input: { deliverableFileId: string; ttlSeconds?: number },
  client: DbClient = db,
): Promise<IssuedDownloadGrant> {
  const file = await client.deliverableFile.findFirst({
    where: {
      id: input.deliverableFileId,
      deliverable: { project: memberProjectWhere(actor) },
    },
    select: { id: true, assetId: true, deliverable: { select: { projectId: true } } },
  })
  if (!file) throw notFound('File not found.')

  return issueSystemDownloadGrant(
    {
      assetId: file.assetId,
      userId: actor.id,
      projectId: file.deliverable.projectId,
      reason: `Deliverable file ${file.id}`,
      ttlSeconds: input.ttlSeconds,
    },
    client,
  )
}
