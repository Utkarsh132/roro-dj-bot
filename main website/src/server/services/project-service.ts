import 'server-only'
import type {
  CollaboratorRole,
  Prisma,
  PrismaClient,
  Project,
  ProjectFile,
  ProjectMember,
  ProjectStatus,
} from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { randomToken } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, preconditionFailed } from '@/lib/errors'
import { isCurrency } from '@/lib/money'
import { issueSystemDownloadGrant, type IssuedDownloadGrant } from './asset-service'
import { notify } from './notification-service'
import { generateRightsRecord } from './rights-service'
import { notificationLink } from '@/lib/notification-links'

/**
 * Projects — the contractual side of a booking.
 *
 * Two rules shape every function here:
 *
 *   * **Access is a predicate, never a comparison.** Membership of a project is
 *     always part of the `where` clause, so a query cannot return a project the
 *     actor is not party to and there is no window in which a row is loaded
 *     before it is authorised.
 *   * **Status transitions are a closed machine.** `TRANSITIONS` below is the
 *     only description of what may follow what; an illegal move is refused with
 *     a `conflict`, never silently coerced.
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

// Crockford-style alphabet: project numbers get read aloud in support chats.
const NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const NUMBER_LENGTH = 8

export function generateProjectNumber(
  now: Date = new Date(),
  randomSource: (bytes: number) => string = randomToken,
): string {
  const raw = randomSource(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: NUMBER_LENGTH }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `ROR-P-${now.getUTCFullYear()}-${body}`
}

// ---------------------------------------------------------------------------
// The status machine
// ---------------------------------------------------------------------------

/**
 * There is no `DECLINED` project status: a request the provider turns down ends
 * as `CANCELLED`, which is also where an abandoned project lands. The reason is
 * carried by the notification and the audit trail, not by a second dead status.
 */
const TRANSITIONS: Record<ProjectStatus, readonly ProjectStatus[]> = {
  REQUESTED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['IN_REVIEW', 'DELIVERED', 'CANCELLED', 'DISPUTED'],
  IN_REVIEW: ['ACTIVE', 'DELIVERED', 'COMPLETED', 'CANCELLED', 'DISPUTED'],
  DELIVERED: ['ACTIVE', 'COMPLETED', 'CANCELLED', 'DISPUTED'],
  // A dispute resolution puts the project back on one of the three end states.
  DISPUTED: ['ACTIVE', 'COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
}

export function canTransitionProject(from: ProjectStatus, to: ProjectStatus): boolean {
  return TRANSITIONS[from].includes(to)
}

function assertTransition(from: ProjectStatus, to: ProjectStatus): void {
  if (!canTransitionProject(from, to)) {
    throw conflict(`A ${from.toLowerCase().replace('_', ' ')} project cannot move to ${to.toLowerCase().replace('_', ' ')}.`, {
      from,
      to,
    })
  }
}

// ---------------------------------------------------------------------------
// Access predicates
// ---------------------------------------------------------------------------

/** Client, provider or an added collaborator. Used inside `where`, never after. */
export function projectMemberWhere(actor: SessionUser): Prisma.ProjectWhereInput {
  return {
    OR: [
      { clientId: actor.id },
      { providerId: actor.id },
      { members: { some: { userId: actor.id } } },
    ],
  }
}

/** Support and moderation staff may read a project to work a dispute or report. */
function canStaffRead(actor: SessionUser): boolean {
  return hasStaffRole(actor, 'SUPPORT', 'MODERATOR')
}

/** The readable set for this actor, with no id bound — composable as a relation filter. */
function projectAccessWhere(actor: SessionUser): Prisma.ProjectWhereInput {
  return canStaffRead(actor) ? {} : projectMemberWhere(actor)
}

function readableProjectWhere(actor: SessionUser, projectId: string): Prisma.ProjectWhereInput {
  return { id: projectId, ...projectAccessWhere(actor) }
}

/** Client or provider — the two parties who can change the shape of the project. */
function partyWhere(actor: SessionUser, projectId: string): Prisma.ProjectWhereInput {
  return { id: projectId, OR: [{ clientId: actor.id }, { providerId: actor.id }] }
}

async function loadForParty(
  client: DbClient,
  where: Prisma.ProjectWhereInput,
): Promise<Project> {
  const project = await client.project.findFirst({ where })
  if (!project) throw notFound('Project not found.')
  return project
}

// ---------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------

export interface CreateProjectInput {
  providerId: string
  title: string
  brief: string
  budgetMinor: number
  currency: string
  deliveryDays: number
  revisionsAllowed?: number
  genres?: string[]
  dueAt?: Date | null
  serviceId?: string | null
  packageId?: string | null
  offerId?: string | null
  conversationId?: string | null
  orderItemId?: string | null
  /** How the provider is credited on the finished work. */
  providerRole?: CollaboratorRole
}

/**
 * Open a project request against a provider. The actor is always the paying
 * client — a provider cannot conjure a booking against someone else's account.
 */
export async function createProjectFromBrief(
  actor: SessionUser,
  input: CreateProjectInput,
  client: DbClient = db,
): Promise<Project> {
  if (input.providerId === actor.id) {
    throw badRequest('You cannot book yourself.')
  }
  if (!isCurrency(input.currency)) {
    throw badRequest('Unsupported currency.')
  }
  if (!Number.isInteger(input.budgetMinor) || input.budgetMinor <= 0) {
    throw badRequest('A project needs a budget.')
  }
  if (!Number.isInteger(input.deliveryDays) || input.deliveryDays <= 0) {
    throw badRequest('A project needs a delivery time.')
  }
  const revisionsAllowed = input.revisionsAllowed ?? 1
  if (!Number.isInteger(revisionsAllowed) || revisionsAllowed < 0) {
    throw badRequest('Revisions must be a whole number.')
  }

  const provider = await client.user.findFirst({
    where: { id: input.providerId, status: 'ACTIVE', role: { in: ['PRODUCER', 'BOTH'] } },
    select: { id: true },
  })
  if (!provider) throw notFound('That provider is not available.')

  const project = await inTransaction(client, async (tx) => {
    const created = await tx.project.create({
      data: {
        number: generateProjectNumber(),
        title: input.title,
        brief: input.brief,
        status: 'REQUESTED',
        clientId: actor.id,
        providerId: input.providerId,
        serviceId: input.serviceId ?? null,
        packageId: input.packageId ?? null,
        offerId: input.offerId ?? null,
        orderItemId: input.orderItemId ?? null,
        conversationId: input.conversationId ?? null,
        budgetMinor: input.budgetMinor,
        currency: input.currency,
        deliveryDays: input.deliveryDays,
        revisionsAllowed,
        genres: input.genres ?? [],
        dueAt: input.dueAt ?? null,
      },
    })

    // Both parties are members from the start, so file access and credits work
    // off one predicate rather than three special cases.
    await tx.projectMember.createMany({
      data: [
        { projectId: created.id, userId: actor.id, role: 'CLIENT', canUpload: true },
        {
          projectId: created.id,
          userId: input.providerId,
          role: input.providerRole ?? 'PRODUCER',
          canUpload: true,
        },
      ],
      skipDuplicates: true,
    })

    return created
  })

  await notify(project.providerId, {
    group: 'PROJECTS',
    type: 'project.requested',
    title: `${actor.displayName} sent you a project request`,
    body: project.title,
    linkUrl: notificationLink.project(project.id),
    actorId: actor.id,
  })

  return project
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

async function providerTransition(
  actor: SessionUser,
  projectId: string,
  to: ProjectStatus,
  data: Prisma.ProjectUpdateInput,
  client: DbClient,
): Promise<Project> {
  const project = await loadForParty(client, { id: projectId, providerId: actor.id })
  assertTransition(project.status, to)

  const claimed = await client.project.updateMany({
    where: { id: project.id, providerId: actor.id, status: project.status },
    data: { ...(data as Prisma.ProjectUpdateManyMutationInput), status: to },
  })
  if (claimed.count === 0) throw conflict('The project changed while you were working on it. Try again.')

  const updated = await client.project.findUnique({ where: { id: project.id } })
  if (!updated) throw notFound('Project not found.')
  return updated
}

export async function acceptProject(
  actor: SessionUser,
  projectId: string,
  client: DbClient = db,
): Promise<Project> {
  const project = await providerTransition(actor, projectId, 'ACCEPTED', { acceptedAt: new Date() }, client)
  await notify(project.clientId, {
    group: 'PROJECTS',
    type: 'project.accepted',
    title: `${actor.displayName} accepted your project`,
    body: project.title,
    linkUrl: notificationLink.project(project.id),
    actorId: actor.id,
  })
  return project
}

export async function declineProject(
  actor: SessionUser,
  input: { projectId: string; reason?: string },
  client: DbClient = db,
): Promise<Project> {
  const project = await providerTransition(
    actor,
    input.projectId,
    'CANCELLED',
    { cancelledAt: new Date() },
    client,
  )
  await notify(project.clientId, {
    group: 'PROJECTS',
    type: 'project.declined',
    title: `${actor.displayName} declined your project request`,
    body: input.reason ?? project.title,
    linkUrl: notificationLink.project(project.id),
    actorId: actor.id,
  })
  return project
}

export async function startProject(
  actor: SessionUser,
  projectId: string,
  client: DbClient = db,
): Promise<Project> {
  const project = await providerTransition(actor, projectId, 'ACTIVE', { startedAt: new Date() }, client)
  await notify(project.clientId, {
    group: 'PROJECTS',
    type: 'project.started',
    title: `Work has started on ${project.title}`,
    linkUrl: notificationLink.project(project.id),
    actorId: actor.id,
  })
  return project
}

export async function submitForReview(
  actor: SessionUser,
  input: { projectId: string; note?: string },
  client: DbClient = db,
): Promise<Project> {
  const project = await providerTransition(actor, input.projectId, 'IN_REVIEW', {}, client)
  await notify(project.clientId, {
    group: 'PROJECTS',
    type: 'project.submitted',
    title: `${actor.displayName} submitted work for review`,
    body: input.note ?? project.title,
    linkUrl: notificationLink.project(project.id),
    actorId: actor.id,
  })
  return project
}

/**
 * Client-side rejection of a submission.
 *
 * The allowance is enforced twice on purpose: once in JavaScript so the caller
 * gets a message that explains the refusal, and once as a conditional
 * `updateMany` so two simultaneous requests cannot both consume the last
 * revision.
 */
export async function requestRevision(
  actor: SessionUser,
  input: { projectId: string; note: string },
  client: DbClient = db,
): Promise<Project> {
  const project = await loadForParty(client, { id: input.projectId, clientId: actor.id })
  assertTransition(project.status, 'ACTIVE')

  if (project.revisionsUsed >= project.revisionsAllowed) {
    throw preconditionFailed(
      `This project includes ${project.revisionsAllowed} revision${project.revisionsAllowed === 1 ? '' : 's'} and they have all been used. Agree extra revisions with the provider first.`,
      { revisionsAllowed: project.revisionsAllowed, revisionsUsed: project.revisionsUsed },
    )
  }

  const claimed = await client.project.updateMany({
    where: {
      id: project.id,
      clientId: actor.id,
      status: project.status,
      revisionsUsed: { lt: project.revisionsAllowed },
    },
    data: { status: 'ACTIVE', revisionsUsed: { increment: 1 } },
  })
  if (claimed.count === 0) {
    throw conflict('The project changed while the revision was being requested. Try again.')
  }

  const updated = await client.project.findUnique({ where: { id: project.id } })
  if (!updated) throw notFound('Project not found.')

  await notify(updated.providerId, {
    group: 'PROJECTS',
    type: 'project.revision_requested',
    title: `${actor.displayName} requested a revision`,
    body: input.note,
    linkUrl: notificationLink.project(updated.id),
    actorId: actor.id,
  })
  return updated
}

export interface CompleteProjectResult {
  project: Project
  /** Milestones whose escrowed funds were released by this call. */
  releasedMilestoneIds: string[]
}

/**
 * Close the project out.
 *
 * Everything that makes completion irreversible happens in one transaction: the
 * remaining escrow is released, the rights record is generated, and the status
 * moves. A rights record for a project that failed to complete, or a completed
 * project with money still held, are both worse than the call failing.
 */
export async function completeProject(
  actor: SessionUser,
  input: { projectId: string },
  client: DbClient = db,
): Promise<CompleteProjectResult> {
  const outcome = await inTransaction(client, async (tx) => {
    const project = await loadForParty(tx, { id: input.projectId, clientId: actor.id })
    assertTransition(project.status, 'COMPLETED')

    const now = new Date()

    const releasable = await tx.milestone.findMany({
      where: { projectId: project.id, status: { in: ['FUNDED', 'APPROVED'] } },
      select: { id: true },
    })
    if (releasable.length > 0) {
      await tx.milestone.updateMany({
        where: { projectId: project.id, status: { in: ['FUNDED', 'APPROVED'] } },
        data: { status: 'RELEASED', releasedAt: now, approvedAt: now },
      })
    }
    // Unfunded work that was never started must not sit "planned" forever on a
    // closed project; it is cancelled rather than released, since no money moved.
    await tx.milestone.updateMany({
      where: { projectId: project.id, status: 'PLANNED' },
      data: { status: 'CANCELLED' },
    })

    const claimed = await tx.project.updateMany({
      where: { id: project.id, clientId: actor.id, status: project.status },
      data: { status: 'COMPLETED', completedAt: now, deliveredAt: project.deliveredAt ?? now },
    })
    if (claimed.count === 0) throw conflict('The project changed while it was being completed. Try again.')

    // The immutable record of who agreed what — generated from the project as it
    // stands at this instant, inside the same transaction.
    await generateRightsRecord('PROJECT_COMPLETION', { projectId: project.id }, tx)

    const updated = await tx.project.findUnique({ where: { id: project.id } })
    if (!updated) throw notFound('Project not found.')
    return { project: updated, releasedMilestoneIds: releasable.map((row) => row.id) }
  })

  await notify(outcome.project.providerId, {
    group: 'PAYMENTS',
    type: 'project.completed',
    title: `${actor.displayName} completed ${outcome.project.title}`,
    body:
      outcome.releasedMilestoneIds.length > 0
        ? 'The remaining escrowed funds have been released to your balance.'
        : undefined,
    linkUrl: notificationLink.project(outcome.project.id),
    actorId: actor.id,
  })
  await notify(outcome.project.clientId, {
    group: 'PROJECTS',
    type: 'project.review_prompt',
    title: `How did ${outcome.project.title} go?`,
    body: 'Leave a review to help other clients.',
    // No dedicated review page exists; the project page is where the review
    // is actually left, so the prompt goes there.
    linkUrl: notificationLink.project(outcome.project.id),
  })

  return outcome
}

export async function cancelProject(
  actor: SessionUser,
  input: { projectId: string; reason: string },
  client: DbClient = db,
): Promise<Project> {
  const where = canStaffRead(actor)
    ? { id: input.projectId }
    : partyWhere(actor, input.projectId)

  const project = await inTransaction(client, async (tx) => {
    const found = await loadForParty(tx, where)
    assertTransition(found.status, 'CANCELLED')

    // Cancelling must never strand escrowed money. Held or released funds are a
    // refund decision, which belongs to a dispute, not to a one-click cancel.
    const settled = await tx.milestone.count({
      where: { projectId: found.id, status: { in: ['FUNDED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'RELEASED'] } },
    })
    if (settled > 0) {
      throw preconditionFailed(
        'This project has funded milestones. Resolve them or open a dispute before cancelling.',
      )
    }

    const claimed = await tx.project.updateMany({
      where: { id: found.id, status: found.status },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    })
    if (claimed.count === 0) throw conflict('The project changed while it was being cancelled. Try again.')

    await tx.milestone.updateMany({
      where: { projectId: found.id, status: 'PLANNED' },
      data: { status: 'CANCELLED' },
    })

    const updated = await tx.project.findUnique({ where: { id: found.id } })
    if (!updated) throw notFound('Project not found.')
    return updated
  })

  const otherPartyId = project.clientId === actor.id ? project.providerId : project.clientId
  await notify(otherPartyId, {
    group: 'PROJECTS',
    type: 'project.cancelled',
    title: `${project.title} was cancelled`,
    body: input.reason,
    linkUrl: notificationLink.project(project.id),
    actorId: actor.id,
  })

  return project
}

// ---------------------------------------------------------------------------
// Membership
// ---------------------------------------------------------------------------

export interface AddMemberInput {
  projectId: string
  userId: string
  role: CollaboratorRole
  canUpload?: boolean
}

export async function addMember(
  actor: SessionUser,
  input: AddMemberInput,
  client: DbClient = db,
): Promise<ProjectMember> {
  const project = await loadForParty(client, partyWhere(actor, input.projectId))
  if (project.status === 'COMPLETED' || project.status === 'CANCELLED') {
    throw conflict('This project is closed.')
  }

  const user = await client.user.findFirst({
    where: { id: input.userId, status: { in: ['ACTIVE', 'PENDING_VERIFICATION'] } },
    select: { id: true },
  })
  if (!user) throw notFound('That account is not available.')

  const existing = await client.projectMember.findFirst({
    where: { projectId: project.id, userId: input.userId },
    select: { id: true },
  })
  if (existing) throw conflict('That person is already on this project.')

  const member = await client.projectMember.create({
    data: {
      projectId: project.id,
      userId: input.userId,
      role: input.role,
      canUpload: input.canUpload ?? true,
    },
  })

  await notify(input.userId, {
    group: 'PROJECTS',
    type: 'project.member_added',
    title: `${actor.displayName} added you to ${project.title}`,
    linkUrl: notificationLink.project(project.id),
    actorId: actor.id,
  })

  return member
}

export async function removeMember(
  actor: SessionUser,
  input: { projectId: string; userId: string },
  client: DbClient = db,
): Promise<void> {
  const project = await loadForParty(client, partyWhere(actor, input.projectId))

  // The two principals are the contract. Removing either would leave a project
  // with no client or no provider, so it is refused rather than special-cased.
  if (input.userId === project.clientId || input.userId === project.providerId) {
    throw forbidden('The client and the provider cannot be removed from their own project.')
  }

  const removed = await client.projectMember.deleteMany({
    where: { projectId: project.id, userId: input.userId },
  })
  if (removed.count === 0) throw notFound('That person is not on this project.')
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export type ProjectSide = 'CLIENT' | 'PROVIDER' | 'ANY'

export interface ListProjectsInput {
  side?: ProjectSide
  status?: ProjectStatus | ProjectStatus[]
  limit?: number
  cursor?: string
}

export interface ProjectPage {
  items: Project[]
  nextCursor: string | null
}

const MAX_PAGE = 50

export async function listProjects(
  actor: SessionUser,
  input: ListProjectsInput = {},
  client: DbClient = db,
): Promise<ProjectPage> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), MAX_PAGE)

  const side: Prisma.ProjectWhereInput =
    input.side === 'CLIENT'
      ? { clientId: actor.id }
      : input.side === 'PROVIDER'
        ? { providerId: actor.id }
        : projectMemberWhere(actor)

  const status = input.status
    ? { status: Array.isArray(input.status) ? { in: input.status } : input.status }
    : {}

  const items = await client.project.findMany({
    where: { ...side, ...status },
    orderBy: { createdAt: 'desc' },
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const nextCursor = items.length > limit ? (items[limit - 1]?.id ?? null) : null
  return { items: items.slice(0, limit), nextCursor }
}

export type ProjectDetail = Prisma.ProjectGetPayload<{
  include: {
    members: { include: { user: { select: { id: true; handle: true; displayName: true } } } }
    milestones: true
  }
}>

export async function getProject(
  actor: SessionUser,
  projectId: string,
  client: DbClient = db,
): Promise<ProjectDetail> {
  const project = await client.project.findFirst({
    where: readableProjectWhere(actor, projectId),
    include: {
      members: { include: { user: { select: { id: true, handle: true, displayName: true } } } },
      milestones: { orderBy: { position: 'asc' } },
    },
  })
  // 404 rather than 403: confirming the project exists would tell a stranger
  // that these two people are working together.
  if (!project) throw notFound('Project not found.')
  return project
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export interface UploadProjectFileInput {
  projectId: string
  assetId: string
  label?: string | null
}

export async function uploadProjectFile(
  actor: SessionUser,
  input: UploadProjectFileInput,
  client: DbClient = db,
): Promise<ProjectFile> {
  const project = await client.project.findFirst({
    where: {
      id: input.projectId,
      OR: [
        { clientId: actor.id },
        { providerId: actor.id },
        { members: { some: { userId: actor.id, canUpload: true } } },
      ],
    },
    select: { id: true, status: true },
  })
  if (!project) throw notFound('Project not found.')
  if (project.status === 'CANCELLED') throw conflict('This project is closed.')

  // You can only attach a file you own — attaching by id would otherwise let a
  // member pull an arbitrary asset into a room other members can download from.
  const asset = await client.asset.findFirst({
    where: { id: input.assetId, ownerId: actor.id },
    select: { id: true, status: true },
  })
  if (!asset) throw notFound('File not found.')
  if (asset.status !== 'READY') throw preconditionFailed('That file is still being processed.')

  return client.projectFile.create({
    data: {
      projectId: project.id,
      assetId: asset.id,
      uploadedById: actor.id,
      label: input.label ?? null,
    },
  })
}

export type ProjectFileView = Prisma.ProjectFileGetPayload<{
  include: {
    asset: {
      select: {
        id: true
        originalName: true
        mimeType: true
        byteSize: true
        durationSeconds: true
        status: true
      }
    }
  }
}>

/** Metadata only — never a URL. Downloads go through `issueProjectFileDownload`. */
export async function listProjectFiles(
  actor: SessionUser,
  projectId: string,
  client: DbClient = db,
): Promise<ProjectFileView[]> {
  const project = await client.project.findFirst({
    where: readableProjectWhere(actor, projectId),
    select: { id: true },
  })
  if (!project) throw notFound('Project not found.')

  return client.projectFile.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: 'desc' },
    include: {
      asset: {
        select: {
          id: true,
          originalName: true,
          mimeType: true,
          byteSize: true,
          durationSeconds: true,
          status: true,
        },
      },
    },
  })
}

/**
 * Hand a project member a short-lived grant for a project file.
 *
 * The entitlement is established by the predicate below and nowhere else, then
 * `issueSystemDownloadGrant` mints the grant. A member is usually not the owner
 * of the asset, so `issueDownloadGrant` would correctly refuse — the system
 * variant exists precisely for an entitlement a service has just proven.
 */
export async function issueProjectFileDownload(
  actor: SessionUser,
  input: { projectFileId: string; ttlSeconds?: number },
  client: DbClient = db,
): Promise<IssuedDownloadGrant> {
  const file = await client.projectFile.findFirst({
    where: { id: input.projectFileId, project: projectAccessWhere(actor) },
    select: { id: true, assetId: true, projectId: true },
  })
  if (!file) throw notFound('File not found.')

  return issueSystemDownloadGrant(
    {
      assetId: file.assetId,
      userId: actor.id,
      projectId: file.projectId,
      reason: `Project file ${file.id}`,
      ttlSeconds: input.ttlSeconds,
    },
    client,
  )
}
