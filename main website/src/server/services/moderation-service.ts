import 'server-only'
import type {
  ModerationAction,
  ModerationActionType,
  ModerationReport,
  Prisma,
  ReportReason,
  ReportStatus,
  ReportSubject,
} from '@/generated/prisma'
import { isStaff, type SessionUser } from '@/lib/auth'
import { db, type DbClient } from '@/lib/db'
import { severityRank } from '@/lib/report-severity'
import { badRequest, forbidden, notFound, validationFailed } from '@/lib/errors'
import { enforceRateLimit } from '@/lib/rate-limit'
import { recordAudit } from './audit-service'
import { notify } from './notification-service'
import { indexEntity } from './search-service'
import { revokeSessions, withTransaction } from './auth-service'

/**
 * Reporting and moderation.
 *
 * Reporting is open to any signed-in user; everything after it is staff-only,
 * and the check lives here rather than in the route, because a moderation
 * endpoint that trusts its caller is one forgotten guard away from letting a
 * user suspend someone.
 *
 * Every action writes two rows: a `ModerationAction` (what was done to whom,
 * and why) and an `AuditLog` entry (who did it, with before/after state). The
 * reason is mandatory in both — an action nobody can explain later is
 * indistinguishable from an abuse of the tools.
 */

const MIN_REASON_LENGTH = 5
const MAX_REASON_LENGTH = 1_000
const DEFAULT_PAGE_SIZE = 25
const MAX_PAGE_SIZE = 100

function requireStaffActor(actor: SessionUser | null): SessionUser {
  if (!actor || !isStaff(actor)) throw forbidden('Moderation is restricted to Roro staff.')
  return actor
}

function requireReason(reason: string | null | undefined): string {
  const trimmed = reason?.trim() ?? ''
  if (trimmed.length < MIN_REASON_LENGTH) {
    throw validationFailed({ reason: ['Record why this action was taken.'] })
  }
  return trimmed.slice(0, MAX_REASON_LENGTH)
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

export interface ReportContentInput {
  subject: ReportSubject
  subjectId: string
  reason: ReportReason
  details?: string | null
}

/**
 * File a report.
 *
 * The reported subject is confirmed to exist, so the queue is not filled with
 * reports about ids that never existed — but the existence check deliberately
 * says nothing back to the reporter beyond "that is not something you can
 * report".
 */
export async function reportContent(
  actor: SessionUser,
  input: ReportContentInput,
  client: DbClient = db,
): Promise<ModerationReport> {
  await enforceRateLimit('report:create', actor.id)

  const exists = await subjectExists(input.subject, input.subjectId, client)
  if (!exists) throw notFound('That content is not available to report.')

  const duplicate = await client.moderationReport.findFirst({
    where: {
      reporterId: actor.id,
      subject: input.subject,
      subjectId: input.subjectId,
      status: { in: ['OPEN', 'REVIEWING'] },
    },
    select: { id: true },
  })
  if (duplicate) {
    // Re-reporting the same thing does not make the queue move faster; the
    // existing report is returned so the UI can show it as already filed.
    const existing = await client.moderationReport.findUnique({ where: { id: duplicate.id } })
    if (existing) return existing
  }

  return client.moderationReport.create({
    data: {
      reporterId: actor.id,
      subject: input.subject,
      subjectId: input.subjectId,
      reason: input.reason,
      details: input.details?.trim().slice(0, 2_000) || null,
    },
  })
}

async function subjectExists(
  subject: ReportSubject,
  subjectId: string,
  client: DbClient,
): Promise<boolean> {
  switch (subject) {
    case 'USER':
      return (await client.user.count({ where: { id: subjectId, deletedAt: null } })) > 0
    case 'TRACK':
      return (await client.track.count({ where: { id: subjectId, deletedAt: null } })) > 0
    case 'POST':
      return (await client.post.count({ where: { id: subjectId, deletedAt: null } })) > 0
    case 'COMMENT':
      return (await client.comment.count({ where: { id: subjectId, deletedAt: null } })) > 0
    case 'MESSAGE':
      return (await client.message.count({ where: { id: subjectId } })) > 0
    case 'SERVICE':
      return (await client.service.count({ where: { id: subjectId, deletedAt: null } })) > 0
  }
}

/** The account a report or action is ultimately about, for notice and history. */
async function resolveTargetUserId(
  subject: ReportSubject,
  subjectId: string,
  client: DbClient,
): Promise<string | null> {
  switch (subject) {
    case 'USER':
      return subjectId
    case 'TRACK': {
      const row = await client.track.findUnique({ where: { id: subjectId }, select: { producerId: true } })
      return row?.producerId ?? null
    }
    case 'POST': {
      const row = await client.post.findUnique({ where: { id: subjectId }, select: { authorId: true } })
      return row?.authorId ?? null
    }
    case 'COMMENT': {
      const row = await client.comment.findUnique({ where: { id: subjectId }, select: { authorId: true } })
      return row?.authorId ?? null
    }
    case 'MESSAGE': {
      const row = await client.message.findUnique({ where: { id: subjectId }, select: { senderId: true } })
      return row?.senderId ?? null
    }
    case 'SERVICE': {
      const row = await client.service.findUnique({ where: { id: subjectId }, select: { providerId: true } })
      return row?.providerId ?? null
    }
  }
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

export interface ListReportsFilter {
  status?: ReportStatus
  subject?: ReportSubject
  reason?: ReportReason
  cursor?: string
  limit?: number
}

export interface ReportPage {
  items: ModerationReport[]
  nextCursor: string | null
}

export async function listReports(
  actor: SessionUser | null,
  filter: ListReportsFilter = {},
  client: DbClient = db,
): Promise<ReportPage> {
  requireStaffActor(actor)

  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)

  // Severity first, then age.
  //
  // Ordering purely by arrival is a fair rule for complaints and a negligent
  // one for harm: a child-safety report filed on a busy afternoon would sit
  // behind forty spam reports, and "we were working through them in order" is
  // not an answer anyone accepts afterwards.
  //
  // The rank is computed in code rather than stored, so re-classifying a reason
  // takes effect on the existing queue immediately instead of only on reports
  // filed after a backfill. The queue is small enough that over-fetching a page
  // and sorting it costs nothing; if it ever is not, this becomes a stored
  // column and an index.
  const rows = await client.moderationReport.findMany({
    where: {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.subject ? { subject: filter.subject } : {}),
      ...(filter.reason ? { reason: filter.reason } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: (limit + 1) * 4,
    ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
  })

  const ordered = [...rows].sort((a, b) => {
    const bySeverity = severityRank(a.reason) - severityRank(b.reason)
    if (bySeverity !== 0) return bySeverity
    return a.createdAt.getTime() - b.createdAt.getTime()
  })

  const hasMore = ordered.length > limit
  const page = hasMore ? ordered.slice(0, limit) : ordered
  return { items: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null }
}

export async function getReport(
  actor: SessionUser | null,
  reportId: string,
  client: DbClient = db,
): Promise<ModerationReport & { actions: ModerationAction[] }> {
  requireStaffActor(actor)
  const report = await client.moderationReport.findUnique({
    where: { id: reportId },
    include: { actions: { orderBy: { createdAt: 'desc' } } },
  })
  if (!report) throw notFound('That report does not exist.')
  return report
}

/** Statuses a report may move to, and from where. */
const REPORT_TRANSITIONS: Record<ReportStatus, readonly ReportStatus[]> = {
  OPEN: ['REVIEWING', 'ACTIONED', 'DISMISSED'],
  REVIEWING: ['ACTIONED', 'DISMISSED', 'OPEN'],
  ACTIONED: [],
  DISMISSED: ['REVIEWING'],
}

export function canTransitionReport(from: ReportStatus, to: ReportStatus): boolean {
  return REPORT_TRANSITIONS[from].includes(to)
}

export interface ReviewReportInput {
  status: ReportStatus
  reason: string
}

/**
 * Move a report through the queue. Closing one — actioned or dismissed —
 * requires a reason, so "why was nothing done" has an answer.
 */
export async function reviewReport(
  actor: SessionUser | null,
  reportId: string,
  input: ReviewReportInput,
  client: DbClient = db,
): Promise<ModerationReport> {
  const staff = requireStaffActor(actor)
  const reason = requireReason(input.reason)

  const report = await client.moderationReport.findUnique({ where: { id: reportId } })
  if (!report) throw notFound('That report does not exist.')
  if (report.status === input.status) return report
  if (!canTransitionReport(report.status, input.status)) {
    throw badRequest(`A ${report.status.toLowerCase()} report cannot become ${input.status.toLowerCase()}.`)
  }

  const updated = await client.moderationReport.update({
    where: { id: report.id },
    data: { status: input.status },
  })

  await recordAudit(
    {
      actor: staff,
      action: `moderation.report.${input.status.toLowerCase()}`,
      subjectType: 'ModerationReport',
      subjectId: report.id,
      reason,
      before: { status: report.status },
      after: { status: updated.status },
    },
    client,
  )

  return updated
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** Which subjects each action is meaningful for. */
const ACTION_SUBJECTS: Record<ModerationActionType, readonly ReportSubject[]> = {
  CONTENT_RESTRICTED: ['POST', 'COMMENT'],
  CONTENT_RESTORED: ['POST', 'COMMENT'],
  ACCOUNT_SUSPENDED: ['USER'],
  ACCOUNT_RESTORED: ['USER'],
  ACCOUNT_RESTRICTED: ['USER'],
  TRACK_TAKEN_DOWN: ['TRACK'],
  TRACK_REINSTATED: ['TRACK'],
  WARNING_ISSUED: ['USER', 'TRACK', 'POST', 'COMMENT', 'MESSAGE', 'SERVICE'],
  NOTE_ADDED: ['USER', 'TRACK', 'POST', 'COMMENT', 'MESSAGE', 'SERVICE'],
}

export interface TakeActionInput {
  action: ModerationActionType
  subject: ReportSubject
  subjectId: string
  /** Mandatory. Recorded on the action and on the audit entry. */
  reason: string
  reportId?: string
  /** For a temporary restriction. */
  expiresAt?: Date | null
}

export interface TakeActionResult {
  action: ModerationAction
  /** Sessions ended by this action, when it suspended an account. */
  sessionsRevoked: number
}

/**
 * Apply a moderation decision.
 *
 * The state change, the `ModerationAction` row and the audit entry are written
 * in one transaction: a suspension that is not in the moderation history, or a
 * history entry for a suspension that did not happen, are both worse than the
 * action failing outright.
 */
export async function takeAction(
  actor: SessionUser | null,
  input: TakeActionInput,
  client: DbClient = db,
): Promise<TakeActionResult> {
  const staff = requireStaffActor(actor)
  const reason = requireReason(input.reason)

  if (!ACTION_SUBJECTS[input.action].includes(input.subject)) {
    throw badRequest(`${input.action} cannot be applied to a ${input.subject.toLowerCase()}.`)
  }
  if (input.reportId) {
    const report = await client.moderationReport.findUnique({
      where: { id: input.reportId },
      select: { id: true },
    })
    if (!report) throw notFound('That report does not exist.')
  }

  const targetUserId = await resolveTargetUserId(input.subject, input.subjectId, client)
  if (input.subject === 'USER' && !targetUserId) throw notFound('That account does not exist.')

  const outcome = await withTransaction(client, async (tx) => {
    const before = await snapshotSubject(input.subject, input.subjectId, tx)
    if (!before) throw notFound('That content is no longer available.')

    let sessionsRevoked = 0

    switch (input.action) {
      case 'CONTENT_RESTRICTED':
      case 'CONTENT_RESTORED': {
        const isHidden = input.action === 'CONTENT_RESTRICTED'
        if (input.subject === 'POST') {
          await tx.post.update({ where: { id: input.subjectId }, data: { isHidden } })
        } else {
          await tx.comment.update({ where: { id: input.subjectId }, data: { isHidden } })
        }
        break
      }
      case 'ACCOUNT_SUSPENDED': {
        await tx.user.update({
          where: { id: input.subjectId },
          data: { status: 'SUSPENDED', statusReason: reason, suspendedAt: new Date() },
        })
        // A suspension that leaves live sessions behind is not a suspension.
        sessionsRevoked = await revokeSessions(input.subjectId, {}, tx)
        break
      }
      case 'ACCOUNT_RESTRICTED': {
        await tx.user.update({
          where: { id: input.subjectId },
          data: { status: 'RESTRICTED', statusReason: reason },
        })
        break
      }
      case 'ACCOUNT_RESTORED': {
        await tx.user.update({
          where: { id: input.subjectId },
          data: { status: 'ACTIVE', statusReason: null, suspendedAt: null },
        })
        break
      }
      case 'TRACK_TAKEN_DOWN': {
        await tx.track.update({ where: { id: input.subjectId }, data: { status: 'TAKEN_DOWN' } })
        break
      }
      case 'TRACK_REINSTATED': {
        await tx.track.update({
          where: { id: input.subjectId },
          data: { status: 'PUBLISHED', publishedAt: new Date() },
        })
        break
      }
      case 'WARNING_ISSUED':
      case 'NOTE_ADDED':
        // Both are records rather than state changes: a warning is delivered as
        // a notification below, and a note exists only to be read later.
        break
    }

    const action = await tx.moderationAction.create({
      data: {
        reportId: input.reportId ?? null,
        actorId: staff.id,
        action: input.action,
        subject: input.subject,
        subjectId: input.subjectId,
        targetUserId,
        reason,
        expiresAt: input.expiresAt ?? null,
      },
    })

    const after = await snapshotSubject(input.subject, input.subjectId, tx)
    await recordAudit(
      {
        actor: staff,
        action: `moderation.${input.action.toLowerCase()}`,
        subjectType: input.subject,
        subjectId: input.subjectId,
        reason,
        before,
        after,
      },
      tx,
    )

    return { action, sessionsRevoked }
  })

  if (input.subject === 'TRACK') await indexEntity('BEAT', input.subjectId, client)
  if (input.subject === 'USER') await indexEntity('PERSON', input.subjectId, client)

  // Everyone is told what happened to their own content. A quiet takedown
  // teaches nothing and reads as a bug to the person it happened to.
  if (targetUserId) {
    const notice = ACTION_NOTICES[input.action]
    if (notice) {
      await notify(targetUserId, {
        group: 'SUPPORT',
        type: `moderation.${input.action.toLowerCase()}`,
        title: notice,
        body: reason,
        linkUrl: '/settings/account',
      })
    }
  }

  return outcome
}

/** User-facing notice per action. Null means the action is internal only. */
const ACTION_NOTICES: Record<ModerationActionType, string | null> = {
  CONTENT_RESTRICTED: 'One of your posts was hidden',
  CONTENT_RESTORED: 'One of your posts was restored',
  ACCOUNT_SUSPENDED: 'Your account has been suspended',
  ACCOUNT_RESTORED: 'Your account has been restored',
  ACCOUNT_RESTRICTED: 'Your account has been restricted',
  TRACK_TAKEN_DOWN: 'One of your tracks was taken down',
  TRACK_REINSTATED: 'One of your tracks was reinstated',
  WARNING_ISSUED: 'You have received a warning from Roro',
  NOTE_ADDED: null,
}

/** Small, comparable before/after snapshots — the audit diff has to be readable. */
async function snapshotSubject(
  subject: ReportSubject,
  subjectId: string,
  client: DbClient,
): Promise<Prisma.JsonObject | null> {
  switch (subject) {
    case 'USER': {
      const row = await client.user.findUnique({
        where: { id: subjectId },
        select: { status: true, statusReason: true, suspendedAt: true },
      })
      return row
        ? {
            status: row.status,
            statusReason: row.statusReason,
            suspendedAt: row.suspendedAt?.toISOString() ?? null,
          }
        : null
    }
    case 'TRACK': {
      const row = await client.track.findUnique({
        where: { id: subjectId },
        select: { status: true, deletedAt: true },
      })
      return row ? { status: row.status, deletedAt: row.deletedAt?.toISOString() ?? null } : null
    }
    case 'POST': {
      const row = await client.post.findUnique({
        where: { id: subjectId },
        select: { isHidden: true, deletedAt: true },
      })
      return row ? { isHidden: row.isHidden, deletedAt: row.deletedAt?.toISOString() ?? null } : null
    }
    case 'COMMENT': {
      const row = await client.comment.findUnique({
        where: { id: subjectId },
        select: { isHidden: true, deletedAt: true },
      })
      return row ? { isHidden: row.isHidden, deletedAt: row.deletedAt?.toISOString() ?? null } : null
    }
    case 'MESSAGE': {
      const row = await client.message.findUnique({ where: { id: subjectId }, select: { id: true } })
      return row ? { id: row.id } : null
    }
    case 'SERVICE': {
      const row = await client.service.findUnique({
        where: { id: subjectId },
        select: { status: true, deletedAt: true },
      })
      return row ? { status: row.status, deletedAt: row.deletedAt?.toISOString() ?? null } : null
    }
  }
}

/** Moderation history for one subject. Staff only: it names the moderators. */
export async function listActions(
  actor: SessionUser | null,
  subject: ReportSubject,
  subjectId: string,
  client: DbClient = db,
): Promise<ModerationAction[]> {
  requireStaffActor(actor)
  return client.moderationAction.findMany({
    where: { subject, subjectId },
    orderBy: { createdAt: 'desc' },
    take: MAX_PAGE_SIZE,
  })
}
