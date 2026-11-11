import 'server-only'
import type { CopyrightReport, CopyrightStatus, Prisma, PrismaClient } from '@/generated/prisma'
import { hasStaffRole, type SessionUser } from '@/lib/auth'
import { randomToken } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, forbidden, notFound, validationFailed } from '@/lib/errors'
import { recordAudit } from './audit-service'
import { takeAction } from './moderation-service'
import { notify } from './notification-service'
import { NO_RECIPIENT_FACING_PAGE } from '@/lib/notification-links'

/**
 * Copyright reports (notice and counter-notice).
 *
 * LEGAL SCOPE — READ BEFORE EXTENDING THIS FILE.
 *
 * This module implements the *mechanics* of receiving a copyright complaint,
 * letting the uploader answer it, and recording what Roro decided. It is not,
 * and must not be presented as, a compliant DMCA or EU notice-and-action
 * procedure. A production process needs legal review and at minimum: a
 * designated agent and published contact route, statutory notice contents,
 * defined counter-notice and put-back windows, jurisdictional consent language,
 * repeat-infringer policy and penalty-of-perjury wording. None of that is
 * decided in code, and none of it should be invented by an engineer.
 *
 * Everything the reporter supplies — claimant identity, the reference to the
 * original work, and the good-faith statement — is stored as *their declaration*
 * and is never rendered, exported or aggregated as a finding by Roro. The
 * platform's own position is only ever the `status` and `resolutionNote` written
 * by staff.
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

export function generateCopyrightReportNumber(
  now: Date = new Date(),
  randomSource: (bytes: number) => string = randomToken,
): string {
  const raw = randomSource(24).replace(/[^a-zA-Z0-9]/g, '')
  const body = Array.from({ length: NUMBER_LENGTH }, (_, index) => {
    const code = raw.charCodeAt(index % raw.length) + index
    return NUMBER_ALPHABET[code % NUMBER_ALPHABET.length]
  }).join('')
  return `ROR-C-${now.getUTCFullYear()}-${body}`
}

function requireStaff(actor: SessionUser): void {
  if (!hasStaffRole(actor, 'MODERATOR', 'SUPPORT')) {
    throw forbidden('Copyright reports are handled by Roro staff.')
  }
}

const OPEN_STATUSES: readonly CopyrightStatus[] = ['SUBMITTED', 'UNDER_REVIEW', 'AWAITING_COUNTER']

// ---------------------------------------------------------------------------
// Notice
// ---------------------------------------------------------------------------

export interface SubmitCopyrightReportInput {
  trackId: string
  /** The claimant as the reporter states them. Roro does not verify identity. */
  claimantName: string
  claimantEmail: string
  originalWorkRef: string
  description: string
  /**
   * The reporter ticking "I have a good-faith belief…". Stored as their
   * assertion, with their user id and timestamp beside it. It is evidence of
   * what the reporter claimed, never evidence that the claim is true.
   */
  goodFaithStatement: boolean
}

export async function submitCopyrightReport(
  actor: SessionUser,
  input: SubmitCopyrightReportInput,
  client: DbClient = db,
): Promise<CopyrightReport> {
  if (!input.goodFaithStatement) {
    throw validationFailed({
      goodFaithStatement: ['Confirm your good-faith belief before submitting a report.'],
    })
  }
  for (const [field, value] of Object.entries({
    claimantName: input.claimantName,
    claimantEmail: input.claimantEmail,
    originalWorkRef: input.originalWorkRef,
    description: input.description,
  })) {
    if (value.trim() === '') throw validationFailed({ [field]: ['This is required.'] })
  }

  const track = await client.track.findFirst({
    where: { id: input.trackId, status: { not: 'TAKEN_DOWN' } },
    select: { id: true, producerId: true, title: true },
  })
  if (!track) throw notFound('Track not found.')
  if (track.producerId === actor.id) {
    throw badRequest('You cannot file a copyright report against your own upload.')
  }

  const existing = await client.copyrightReport.findFirst({
    where: { trackId: track.id, reporterId: actor.id, status: { in: [...OPEN_STATUSES] } },
    select: { id: true },
  })
  if (existing) throw conflict('You already have an open report about this track.')

  const report = await client.copyrightReport.create({
    data: {
      number: generateCopyrightReportNumber(),
      status: 'SUBMITTED',
      reporterId: actor.id,
      trackId: track.id,
      claimantName: input.claimantName.trim(),
      claimantEmail: input.claimantEmail.trim(),
      originalWorkRef: input.originalWorkRef.trim(),
      description: input.description.trim(),
      goodFaithStatement: true,
    },
  })

  await recordAudit(
    {
      actor,
      action: 'copyright.reported',
      subjectType: 'CopyrightReport',
      subjectId: report.id,
      // The reason is the reporter's own words, recorded verbatim.
      reason: report.description.slice(0, 500),
      after: { trackId: track.id, number: report.number },
    },
    client,
  )

  return report
}

// ---------------------------------------------------------------------------
// Counter-notice
// ---------------------------------------------------------------------------

/**
 * The uploader's answer. Like the notice, this is stored as the uploader's
 * declaration; it does not by itself restore anything.
 */
export async function submitCounterNotice(
  actor: SessionUser,
  input: { reportId: string; statement: string },
  client: DbClient = db,
): Promise<CopyrightReport> {
  const statement = input.statement.trim()
  if (statement === '') throw badRequest('Write your counter-notice first.')

  // Only the producer of the reported track may answer, enforced by predicate.
  const report = await client.copyrightReport.findFirst({
    where: { id: input.reportId, track: { producerId: actor.id } },
  })
  if (!report) throw notFound('Report not found.')
  if (!OPEN_STATUSES.includes(report.status)) {
    throw conflict('This report has been closed.')
  }
  if (report.counterNotice) throw conflict('You have already answered this report.')

  const updated = await client.copyrightReport.update({
    where: { id: report.id },
    data: { counterNotice: statement, status: 'UNDER_REVIEW' },
  })

  await recordAudit(
    {
      actor,
      action: 'copyright.counter_notice',
      subjectType: 'CopyrightReport',
      subjectId: report.id,
      reason: statement.slice(0, 500),
    },
    client,
  )

  return updated
}

// ---------------------------------------------------------------------------
// Staff handling
// ---------------------------------------------------------------------------

/** Move a report into review and, optionally, ask the uploader to answer. */
export async function reviewCopyrightReport(
  actor: SessionUser,
  input: { reportId: string; status: Extract<CopyrightStatus, 'UNDER_REVIEW' | 'AWAITING_COUNTER'>; note?: string },
  client: DbClient = db,
): Promise<CopyrightReport> {
  requireStaff(actor)

  const report = await client.copyrightReport.findUnique({
    where: { id: input.reportId },
    include: { track: { select: { id: true, producerId: true, title: true } } },
  })
  if (!report) throw notFound('Report not found.')
  if (!OPEN_STATUSES.includes(report.status)) throw conflict('This report has been closed.')

  const updated = await client.copyrightReport.update({
    where: { id: report.id },
    data: { status: input.status },
  })

  await recordAudit(
    {
      actor,
      action: 'copyright.reviewed',
      subjectType: 'CopyrightReport',
      subjectId: report.id,
      reason: input.note ?? null,
      before: { status: report.status },
      after: { status: updated.status },
    },
    client,
  )

  if (input.status === 'AWAITING_COUNTER' && report.track) {
    await notify(report.track.producerId, {
      group: 'PLATFORM',
      type: 'copyright.counter_requested',
      title: `A copyright claim was made about “${report.track.title}”`,
      body: 'You can submit a counter-notice.',
      linkUrl: NO_RECIPIENT_FACING_PAGE,
    })
  }

  return updated
}

export type CopyrightResolution = Extract<CopyrightStatus, 'UPHELD' | 'REJECTED' | 'WITHDRAWN'>

export interface ResolveCopyrightReportInput {
  reportId: string
  outcome: CopyrightResolution
  /** Roro's own note. This — and only this — is a platform statement. */
  resolutionNote: string
  /** Take the track down when the claim is upheld. Defaults to true for UPHELD. */
  takeDown?: boolean
}

/**
 * Record Roro's decision.
 *
 * Upholding a claim removes someone's work, so it writes a `ModerationAction`
 * and an audit entry through `moderation-service` rather than flipping the
 * track status here — the moderation history is where takedowns are answerable.
 */
export async function resolveCopyrightReport(
  actor: SessionUser,
  input: ResolveCopyrightReportInput,
  client: DbClient = db,
): Promise<CopyrightReport> {
  requireStaff(actor)
  const note = input.resolutionNote.trim()
  if (note.length < 3) throw validationFailed({ resolutionNote: ['Record the decision and its reason.'] })

  const report = await client.copyrightReport.findUnique({
    where: { id: input.reportId },
    include: { track: { select: { id: true, producerId: true, title: true } } },
  })
  if (!report) throw notFound('Report not found.')
  if (!OPEN_STATUSES.includes(report.status)) throw conflict('This report has been closed.')

  const takeDown = input.outcome === 'UPHELD' && (input.takeDown ?? true)
  if (takeDown && !report.trackId) {
    throw badRequest('This report is not attached to a track, so nothing can be taken down.')
  }

  const resolved = await inTransaction(client, async (tx) => {
    const claimed = await tx.copyrightReport.updateMany({
      where: { id: report.id, status: report.status },
      data: { status: input.outcome, resolutionNote: note, resolvedAt: new Date() },
    })
    if (claimed.count === 0) throw conflict('The report changed while it was being resolved. Try again.')

    if (takeDown && report.trackId) {
      await takeAction(
        actor,
        {
          action: 'TRACK_TAKEN_DOWN',
          subject: 'TRACK',
          subjectId: report.trackId,
          reason: `Copyright report ${report.number}: ${note}`,
        },
        tx,
      )
    }

    await recordAudit(
      {
        actor,
        action: 'copyright.resolved',
        subjectType: 'CopyrightReport',
        subjectId: report.id,
        reason: note,
        before: { status: report.status },
        after: { status: input.outcome, takenDown: takeDown },
      },
      tx,
    )

    const updated = await tx.copyrightReport.findUnique({ where: { id: report.id } })
    if (!updated) throw notFound('Report not found.')
    return updated
  })

  await notify(report.reporterId, {
    group: 'PLATFORM',
    type: 'copyright.resolved',
    title: `Your copyright report ${report.number} has been decided`,
    body: note,
    linkUrl: NO_RECIPIENT_FACING_PAGE,
  })
  if (report.track) {
    await notify(report.track.producerId, {
      group: 'PLATFORM',
      type: 'copyright.resolved',
      title: `A copyright claim about “${report.track.title}” has been decided`,
      body: note,
      linkUrl: NO_RECIPIENT_FACING_PAGE,
    })
  }

  return resolved
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ListCopyrightReportsInput {
  status?: CopyrightStatus | CopyrightStatus[]
  limit?: number
  cursor?: string
}

/** Reporters see their own reports; staff see the queue. */
export async function listCopyrightReports(
  actor: SessionUser,
  input: ListCopyrightReportsInput = {},
  client: DbClient = db,
): Promise<{ items: CopyrightReport[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 50)
  const staff = hasStaffRole(actor, 'MODERATOR', 'SUPPORT')

  const scope: Prisma.CopyrightReportWhereInput = staff
    ? {}
    : { OR: [{ reporterId: actor.id }, { track: { producerId: actor.id } }] }

  const items = await client.copyrightReport.findMany({
    where: {
      ...scope,
      ...(input.status
        ? { status: Array.isArray(input.status) ? { in: input.status } : input.status }
        : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })

  const nextCursor = items.length > limit ? (items[limit - 1]?.id ?? null) : null
  return { items: items.slice(0, limit), nextCursor }
}
