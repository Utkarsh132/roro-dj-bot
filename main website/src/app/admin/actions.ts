'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireStaff } from '@/lib/auth'
import { db } from '@/lib/db'
import { toAppError } from '@/lib/errors'
import { reviewReport, takeAction } from '@/server/services/moderation-service'
import { withAudit } from '@/server/services/audit-service'
import { assignDispute, resolveDispute, type ResolutionOutcome } from '@/server/services/dispute-service'
import {
  DEFAULT_FEATURE_FLAGS,
  invalidateFeatureFlagCache,
  isFeatureFlagKey,
} from '@/lib/feature-flags'
import { BADGE_CRITERIA, grantVerifiedBadge, revokeVerifiedBadge } from '@/lib/badges'
import {
  COPYRIGHT_TRANSITIONS,
  isCopyrightResolution,
} from '@/components/admin/copyright-workflow'
import type {
  BadgeKind,
  CopyrightStatus,
  ModerationActionType,
  ReportStatus,
  ReportSubject,
} from '@/generated/prisma'

/**
 * Staff mutations.
 *
 * Every one of them re-checks staff membership with `requireStaff()` — the form
 * that was rendered is not evidence of anything — and every one of them demands
 * a written reason, which the service records on the moderation action and on
 * the audit entry. There is no path here that changes state silently.
 */

const MIN_REASON = 3

function requireReason(value: FormDataEntryValue | null): string {
  const reason = String(value ?? '').trim()
  if (reason.length < MIN_REASON) {
    throw new Error('A reason is required, and it must say something useful.')
  }
  return reason
}

async function run(path: string, work: () => Promise<string>): Promise<never> {
  let notice: string
  try {
    notice = `ok:${await work()}`
  } catch (error) {
    notice = `err:${toAppError(error).message}`
  }
  revalidatePath(path)
  redirect(`${path}?notice=${encodeURIComponent(notice)}`)
}

export async function reviewReportAction(formData: FormData): Promise<void> {
  const reportId = String(formData.get('reportId') ?? '')
  await run(`/admin/reports/${reportId}`, async () => {
    const staff = await requireStaff()
    const reason = requireReason(formData.get('reason'))
    const status = String(formData.get('status') ?? '') as ReportStatus
    const updated = await reviewReport(staff, reportId, { status, reason })
    return `Report moved to ${updated.status.toLowerCase()}. The reason is on the audit trail.`
  })
}

export async function takeModerationAction(formData: FormData): Promise<void> {
  const returnTo = String(formData.get('returnTo') ?? '/admin')
  await run(returnTo, async () => {
    const staff = await requireStaff()
    const reason = requireReason(formData.get('reason'))
    const action = String(formData.get('action') ?? '') as ModerationActionType
    const subject = String(formData.get('subject') ?? '') as ReportSubject
    const subjectId = String(formData.get('subjectId') ?? '')
    const reportId = String(formData.get('reportId') ?? '')

    const result = await takeAction(staff, {
      action,
      subject,
      subjectId,
      reason,
      ...(reportId ? { reportId } : {}),
    })

    const revoked = result.sessionsRevoked > 0 ? ` ${result.sessionsRevoked} session(s) ended.` : ''
    return `${action.toLowerCase().replace(/_/g, ' ')} recorded.${revoked}`
  })
}

export async function assignDisputeAction(formData: FormData): Promise<void> {
  const disputeId = String(formData.get('disputeId') ?? '')
  await run(`/admin/disputes/${disputeId}`, async () => {
    const staff = await requireStaff()
    // Assignment is a routing change, not a decision, but it is still recorded
    // against the actor by the service.
    const unassign = String(formData.get('unassign') ?? '') === 'true'
    await assignDispute(staff, { disputeId, assigneeId: unassign ? null : staff.id })
    return unassign ? 'Dispute returned to the unassigned queue.' : 'Dispute assigned to you.'
  })
}

export async function resolveDisputeAction(formData: FormData): Promise<void> {
  const disputeId = String(formData.get('disputeId') ?? '')
  await run(`/admin/disputes/${disputeId}`, async () => {
    const staff = await requireStaff()
    const resolution = requireReason(formData.get('resolution'))
    const outcome = String(formData.get('outcome') ?? '') as ResolutionOutcome
    const dispute = await resolveDispute(staff, { disputeId, outcome, resolution })
    return `Dispute closed as ${dispute.status.toLowerCase().replace(/_/g, ' ')}.`
  })
}

// ---------------------------------------------------------------------------
// Feature flags
// ---------------------------------------------------------------------------

/**
 * Change one flag.
 *
 * Restricted to ADMIN rather than any staff account: a flag is a release
 * control for the whole platform, and the blast radius of turning one on is
 * larger than any single moderation decision. The key is validated against the
 * compiled-in list, so a forged form cannot invent a flag row, and the enabled
 * state is read from the checkbox rather than trusted as a role or status.
 */
export async function setFeatureFlagAction(formData: FormData): Promise<void> {
  await run('/admin/flags', async () => {
    const staff = await requireStaff('ADMIN')
    const reason = requireReason(formData.get('reason'))

    const key = String(formData.get('key') ?? '')
    if (!isFeatureFlagKey(key)) throw new Error('That is not a known feature flag.')

    const isEnabled = String(formData.get('isEnabled') ?? '') === 'true'
    const rolloutPercent = Number.parseInt(String(formData.get('rolloutPercent') ?? ''), 10)
    if (!Number.isInteger(rolloutPercent) || rolloutPercent < 0 || rolloutPercent > 100) {
      throw new Error('Rollout must be a whole number between 0 and 100.')
    }

    // A flag with no row yet is off; creating it needs a description, and the
    // compiled-in definition is the only trustworthy source for that.
    const definition = DEFAULT_FEATURE_FLAGS.find((flag) => flag.key === key)

    await withAudit({
      actor: staff,
      action: 'feature_flag.updated',
      subjectType: 'FeatureFlag',
      subjectId: key,
      reason,
      snapshot: (client) =>
        client.featureFlag.findUnique({
          where: { key },
          select: { key: true, isEnabled: true, rolloutPercent: true },
        }),
      mutate: (client) =>
        client.featureFlag.upsert({
          where: { key },
          create: {
            key,
            description: definition?.description ?? 'Created from the admin flag editor.',
            isEnabled,
            rolloutPercent,
          },
          update: { isEnabled, rolloutPercent },
        }),
    })

    // The read path caches the whole table for a few seconds; drop it so the
    // next request sees the change rather than the value staff just replaced.
    invalidateFeatureFlagCache()

    return `${key} is now ${isEnabled ? 'on' : 'off'} at ${rolloutPercent}% rollout.`
  })
}

// ---------------------------------------------------------------------------
// Copyright cases
// ---------------------------------------------------------------------------

/**
 * Move a copyright case, and optionally take the track down with it.
 *
 * The track id is read from the report row, never from the form: a takedown is
 * the most destructive thing on this screen, and the client must not get to
 * name its target. The takedown itself goes through `takeAction`, so it lands
 * in the moderation history alongside every other removal rather than becoming
 * a second, invisible way to remove content.
 */
export async function reviewCopyrightAction(formData: FormData): Promise<void> {
  const reportId = String(formData.get('reportId') ?? '')
  await run(`/admin/copyright/${reportId}`, async () => {
    const staff = await requireStaff()
    const reason = requireReason(formData.get('reason'))
    const status = String(formData.get('status') ?? '') as CopyrightStatus

    const report = await db.copyrightReport.findUnique({
      where: { id: reportId },
      select: { id: true, status: true, trackId: true, number: true },
    })
    if (!report) throw new Error('That copyright case does not exist.')

    const allowed = COPYRIGHT_TRANSITIONS[report.status]
    if (!allowed || !allowed.includes(status)) {
      throw new Error(
        `A case that is ${report.status.toLowerCase().replace(/_/g, ' ')} cannot be moved to ${status
          .toLowerCase()
          .replace(/_/g, ' ')}.`,
      )
    }

    const resolved = isCopyrightResolution(status)

    await withAudit({
      actor: staff,
      action: 'copyright_report.reviewed',
      subjectType: 'CopyrightReport',
      subjectId: reportId,
      reason,
      snapshot: (client) =>
        client.copyrightReport.findUnique({
          where: { id: reportId },
          select: { status: true, resolutionNote: true, resolvedAt: true },
        }),
      mutate: (client) =>
        client.copyrightReport.update({
          where: { id: reportId },
          data: {
            status,
            resolutionNote: reason,
            resolvedAt: resolved ? new Date() : null,
          },
        }),
    })

    const wantsTakedown = String(formData.get('takedown') ?? '') === 'true'
    if (wantsTakedown && status === 'UPHELD' && report.trackId) {
      await takeAction(staff, {
        action: 'TRACK_TAKEN_DOWN',
        subject: 'TRACK',
        subjectId: report.trackId,
        reason: `Copyright case ${report.number} upheld. ${reason}`,
      })
      return `Case ${report.number} upheld and the track was taken down.`
    }
    if (wantsTakedown && status !== 'UPHELD') {
      return `Case ${report.number} moved to ${status.toLowerCase().replace(/_/g, ' ')}. No takedown: a track is only removed on an upheld case.`
    }

    return `Case ${report.number} moved to ${status.toLowerCase().replace(/_/g, ' ')}.`
  })
}

// ---------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------

function badgeKindOrThrow(value: FormDataEntryValue | null): BadgeKind {
  const kind = String(value ?? '')
  if (!(kind in BADGE_CRITERIA)) throw new Error('That is not a badge Roro issues.')
  return kind as BadgeKind
}

/**
 * Grant a badge.
 *
 * Only badges whose criterion says `STAFF_ONLY` can be granted here, and the
 * check is on the compiled-in criteria rather than on anything the form said.
 * The automatic badges are derived from account state by `syncBadges`; granting
 * one by hand would assert something the platform has not checked — a private
 * seller labelled professional is a legal claim about them, not a decoration —
 * and the next sync would silently undo it anyway.
 */
export async function grantBadgeAction(formData: FormData): Promise<void> {
  const userId = String(formData.get('userId') ?? '')
  await run(`/admin/users/${userId}`, async () => {
    const staff = await requireStaff()
    const reason = requireReason(formData.get('reason'))
    const kind = badgeKindOrThrow(formData.get('kind'))

    if (BADGE_CRITERIA[kind].grant !== 'STAFF_ONLY') {
      throw new Error(
        `${BADGE_CRITERIA[kind].label} is derived from account state, not granted by hand. Fix the underlying facts instead.`,
      )
    }

    const method = String(formData.get('method') ?? '').trim()
    if (method.length < 3) throw new Error('Record which check was actually carried out.')
    const reference = String(formData.get('reference') ?? '').trim()

    await withAudit({
      actor: staff,
      action: 'badge.granted',
      subjectType: 'User',
      subjectId: userId,
      reason,
      snapshot: (client) =>
        client.userBadge.findMany({
          where: { userId },
          select: { kind: true, grantedAt: true },
          orderBy: { kind: 'asc' },
        }),
      mutate: (client) =>
        grantVerifiedBadge(
          staff,
          userId,
          {
            reviewedBy: `@${staff.handleDisplay}`,
            method,
            ...(reference ? { reference } : {}),
          },
          client,
        ),
    })

    return `${BADGE_CRITERIA[kind].label} granted. The evidence names you as the reviewer.`
  })
}

export async function revokeBadgeAction(formData: FormData): Promise<void> {
  const userId = String(formData.get('userId') ?? '')
  await run(`/admin/users/${userId}`, async () => {
    const staff = await requireStaff()
    const reason = requireReason(formData.get('reason'))
    const kind = badgeKindOrThrow(formData.get('kind'))

    await withAudit({
      actor: staff,
      action: 'badge.revoked',
      subjectType: 'User',
      subjectId: userId,
      reason,
      snapshot: (client) =>
        client.userBadge.findMany({
          where: { userId },
          select: { kind: true, grantedAt: true },
          orderBy: { kind: 'asc' },
        }),
      mutate: async (client) => {
        if (kind === 'VERIFIED') {
          await revokeVerifiedBadge(staff, userId, client)
          return
        }
        await client.userBadge.deleteMany({ where: { userId, kind } })
      },
    })

    return BADGE_CRITERIA[kind].grant === 'STAFF_ONLY'
      ? `${BADGE_CRITERIA[kind].label} revoked.`
      : `${BADGE_CRITERIA[kind].label} removed. It is an automatic badge, so it will come back if the account still meets the criteria at the next sync.`
  })
}
