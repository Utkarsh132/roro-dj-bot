import Link from 'next/link'
import type { Metadata } from 'next'
import type { ModerationActionType, ReportStatus, ReportSubject } from '@/generated/prisma'
import { db } from '@/lib/db'
import { canTransitionReport, getReport } from '@/server/services/moderation-service'
import { listAuditTrail } from '@/server/services/audit-service'
import { StatusBadge, humaniseStatus } from '@/components/dashboard/status-badge'
import {
  AccessNotice,
  ActionNotice,
  DefinitionRow,
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
} from '@/components/dashboard/shell'
import { adminNav, staffGate } from '../../guard'
import { reviewReportAction, takeModerationAction } from '../../actions'

export const metadata: Metadata = {
  title: 'Report',
  description: 'One moderation report, its subject metadata and the decisions taken on it.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/** Actions this subject type accepts, mirroring the service's own table. */
const ACTIONS_BY_SUBJECT: Record<ReportSubject, ModerationActionType[]> = {
  USER: ['WARNING_ISSUED', 'NOTE_ADDED', 'ACCOUNT_RESTRICTED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_RESTORED'],
  TRACK: ['WARNING_ISSUED', 'NOTE_ADDED', 'TRACK_TAKEN_DOWN', 'TRACK_REINSTATED'],
  POST: ['WARNING_ISSUED', 'NOTE_ADDED', 'CONTENT_RESTRICTED', 'CONTENT_RESTORED'],
  COMMENT: ['WARNING_ISSUED', 'NOTE_ADDED', 'CONTENT_RESTRICTED', 'CONTENT_RESTORED'],
  MESSAGE: ['WARNING_ISSUED', 'NOTE_ADDED'],
  SERVICE: ['WARNING_ISSUED', 'NOTE_ADDED'],
}

const REVIEW_TARGETS: ReportStatus[] = ['REVIEWING', 'ACTIONED', 'DISMISSED', 'OPEN']

function dateTimeLabel(value: Date | null): string {
  return value
    ? value.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—'
}

/**
 * Metadata about the reported thing — never its content.
 *
 * A moderator needs to know whether the subject still exists, whether it is
 * already hidden, and who owns it. They do not need the text of a private
 * message to route a report, so it is not read.
 */
async function describeSubject(
  subject: ReportSubject,
  subjectId: string,
): Promise<{ rows: Array<[string, string]>; ownerId?: string; href?: string }> {
  switch (subject) {
    case 'USER': {
      const row = await db.user.findUnique({
        where: { id: subjectId },
        select: { id: true, handle: true, handleDisplay: true, displayName: true, status: true, createdAt: true },
      })
      if (!row) return { rows: [['Subject', 'This account no longer exists.']] }
      return {
        ownerId: row.id,
        href: `/admin/users/${row.id}`,
        rows: [
          ['Account', `${row.displayName} (@${row.handleDisplay})`],
          ['Status', humaniseStatus(row.status)],
          ['Joined', dateTimeLabel(row.createdAt)],
        ],
      }
    }
    case 'TRACK': {
      const row = await db.track.findUnique({
        where: { id: subjectId },
        select: { title: true, slug: true, status: true, deletedAt: true, producerId: true },
      })
      if (!row) return { rows: [['Subject', 'This track no longer exists.']] }
      return {
        ownerId: row.producerId,
        href: `/beats/${row.slug}`,
        rows: [
          ['Track', row.title],
          ['Status', humaniseStatus(row.status)],
          ['Deleted', dateTimeLabel(row.deletedAt)],
        ],
      }
    }
    case 'POST': {
      const row = await db.post.findUnique({
        where: { id: subjectId },
        select: { authorId: true, isHidden: true, deletedAt: true, createdAt: true },
      })
      if (!row) return { rows: [['Subject', 'This post no longer exists.']] }
      return {
        ownerId: row.authorId,
        rows: [
          ['Hidden', row.isHidden ? 'Yes' : 'No'],
          ['Deleted', dateTimeLabel(row.deletedAt)],
          ['Posted', dateTimeLabel(row.createdAt)],
        ],
      }
    }
    case 'COMMENT': {
      const row = await db.comment.findUnique({
        where: { id: subjectId },
        select: { authorId: true, isHidden: true, deletedAt: true, createdAt: true },
      })
      if (!row) return { rows: [['Subject', 'This comment no longer exists.']] }
      return {
        ownerId: row.authorId,
        rows: [
          ['Hidden', row.isHidden ? 'Yes' : 'No'],
          ['Deleted', dateTimeLabel(row.deletedAt)],
          ['Written', dateTimeLabel(row.createdAt)],
        ],
      }
    }
    case 'MESSAGE': {
      const row = await db.message.findUnique({
        where: { id: subjectId },
        select: { senderId: true, deletedAt: true, createdAt: true },
      })
      if (!row) return { rows: [['Subject', 'This message no longer exists.']] }
      return {
        ownerId: row.senderId,
        rows: [
          ['Deleted', dateTimeLabel(row.deletedAt)],
          ['Sent', dateTimeLabel(row.createdAt)],
          ['Body', 'Not shown. Message content is never rendered in admin.'],
        ],
      }
    }
    case 'SERVICE': {
      const row = await db.service.findUnique({
        where: { id: subjectId },
        select: { title: true, slug: true, status: true, deletedAt: true, providerId: true },
      })
      if (!row) return { rows: [['Subject', 'This service no longer exists.']] }
      return {
        ownerId: row.providerId,
        rows: [
          ['Service', row.title],
          ['Status', humaniseStatus(row.status)],
          ['Deleted', dateTimeLabel(row.deletedAt)],
        ],
      }
    }
  }
}

export default async function AdminReportPage({ params, searchParams }: PageProps) {
  const gate = await staffGate('Report')
  if (!gate.ok) return gate.refusal

  const { id } = await params
  const search = await searchParams

  let report: Awaited<ReturnType<typeof getReport>>
  try {
    report = await getReport(gate.user, id)
  } catch {
    return (
      <Shell>
        <PageHeader title="Report" />
        <SectionNav items={adminNav()} current="reports" />
        <AccessNotice
          title="No such report"
          description="That report does not exist. It may have been removed with the account that raised it."
          primaryHref="/admin/reports"
          primaryLabel="Back to the queue"
        />
      </Shell>
    )
  }

  const [subjectInfo, reporter, audit] = await Promise.all([
    describeSubject(report.subject, report.subjectId),
    db.user.findUnique({ where: { id: report.reporterId }, select: { id: true, handleDisplay: true, displayName: true } }),
    listAuditTrail(gate.user, { subjectType: 'ModerationReport', subjectId: report.id, limit: 25 }),
  ])

  const available = REVIEW_TARGETS.filter((target) => canTransitionReport(report.status, target))
  const returnTo = `/admin/reports/${report.id}`

  return (
    <Shell wide>
      <PageHeader
        title={`${humaniseStatus(report.subject)} report`}
        description={`Reported for ${humaniseStatus(report.reason).toLowerCase()} on ${dateTimeLabel(report.createdAt)}.`}
        actions={<StatusBadge status={report.status} size="md" />}
      />
      <SectionNav items={adminNav()} current="reports" />
      <ActionNotice notice={first(search.notice)} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="The report" description="What was submitted, and by whom.">
          <dl>
            <DefinitionRow label="Reason">{humaniseStatus(report.reason)}</DefinitionRow>
            <DefinitionRow label="Subject">{humaniseStatus(report.subject)}</DefinitionRow>
            <DefinitionRow label="Subject id">
              <span className="font-mono text-xs">{report.subjectId}</span>
            </DefinitionRow>
            <DefinitionRow label="Reporter">
              {reporter ? (
                <Link href={`/admin/users/${reporter.id}`} className="underline" style={{ color: 'var(--accent)' }}>
                  @{reporter.handleDisplay}
                </Link>
              ) : (
                'Account removed'
              )}
            </DefinitionRow>
            <DefinitionRow label="Opened">{dateTimeLabel(report.createdAt)}</DefinitionRow>
            <DefinitionRow label="Last updated">{dateTimeLabel(report.updatedAt)}</DefinitionRow>
          </dl>

          {report.details ? (
            <div className="mt-3">
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                What the reporter wrote to moderation
              </p>
              <p
                className="mt-1 rounded-[var(--radius-control)] border p-3 text-sm"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                {report.details}
              </p>
            </div>
          ) : null}
        </Panel>

        <Panel title="Subject" description="Metadata and current state — not the reported content itself.">
          <dl>
            {subjectInfo.rows.map(([label, value]) => (
              <DefinitionRow key={label} label={label}>
                {value}
              </DefinitionRow>
            ))}
          </dl>
          <div className="mt-3 flex flex-wrap gap-3 text-sm">
            {subjectInfo.href ? (
              <Link href={subjectInfo.href} className="underline" style={{ color: 'var(--accent)' }}>
                Open the subject
              </Link>
            ) : null}
            {subjectInfo.ownerId ? (
              <Link href={`/admin/users/${subjectInfo.ownerId}`} className="underline" style={{ color: 'var(--accent)' }}>
                Inspect the owner
              </Link>
            ) : null}
          </div>
          <PrivacyNote>
            Post, comment and message text is never loaded by this page. A decision is made on the report, the subject&rsquo;s
            state and the account&rsquo;s history.
          </PrivacyNote>
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title="Review this report" description="Moving a report requires a reason. It is written to the audit trail.">
          {available.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              A report that has been actioned is final — there is no transition out of {report.status.toLowerCase()}.
            </p>
          ) : (
            <form action={reviewReportAction} className="grid gap-3">
              <input type="hidden" name="reportId" value={report.id} />
              <div className="grid gap-1">
                <label htmlFor="status" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Move to
                </label>
                <select
                  id="status"
                  name="status"
                  required
                  className="h-10 rounded-[var(--radius-control)] border px-3 text-sm"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)' }}
                >
                  {available.map((target) => (
                    <option key={target} value={target}>
                      {humaniseStatus(target)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1">
                <label htmlFor="review-reason" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Reason (required)
                </label>
                <textarea
                  id="review-reason"
                  name="reason"
                  required
                  minLength={3}
                  rows={3}
                  className="rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)' }}
                />
              </div>
              <button
                type="submit"
                className="inline-flex h-10 items-center justify-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Record decision
              </button>
            </form>
          )}
        </Panel>

        <Panel title="Act on the subject" description="Applies a moderation action and links it to this report.">
          <form action={takeModerationAction} className="grid gap-3">
            <input type="hidden" name="subject" value={report.subject} />
            <input type="hidden" name="subjectId" value={report.subjectId} />
            <input type="hidden" name="reportId" value={report.id} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <div className="grid gap-1">
              <label htmlFor="subject-action" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Action
              </label>
              <select
                id="subject-action"
                name="action"
                required
                className="h-10 rounded-[var(--radius-control)] border px-3 text-sm"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)' }}
              >
                {ACTIONS_BY_SUBJECT[report.subject].map((action) => (
                  <option key={action} value={action}>
                    {humaniseStatus(action)}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-1">
              <label htmlFor="action-reason" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Reason (required)
              </label>
              <textarea
                id="action-reason"
                name="reason"
                required
                minLength={3}
                rows={3}
                className="rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)' }}
              />
            </div>
            <button
              type="submit"
              className="inline-flex h-10 items-center justify-center rounded-[var(--radius-control)] border px-4 text-sm font-semibold"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            >
              Apply action
            </button>
          </form>
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title="Actions on this report" description="Moderation actions linked to this report.">
          {report.actions.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No action has been applied from this report.
            </p>
          ) : (
            <ul className="grid gap-3">
              {report.actions.map((action) => (
                <li key={action.id} className="border-t pt-3 first:border-t-0 first:pt-0" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                      {humaniseStatus(action.action)}
                    </span>
                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {dateTimeLabel(action.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>{action.reason}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Audit trail" description="Every recorded change to this report.">
          {audit.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              Nothing recorded yet.
            </p>
          ) : (
            <ul className="grid gap-2 text-sm">
              {audit.map((entry) => (
                <li key={entry.id} className="flex flex-wrap justify-between gap-2 border-t pt-2 first:border-t-0 first:pt-0" style={{ borderColor: 'var(--border-subtle)' }}>
                  <span style={{ color: 'var(--text-primary)' }}>{entry.action}</span>
                  <span className="text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {dateTimeLabel(entry.createdAt)}
                  </span>
                  <span className="w-full text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {entry.reason ?? '—'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </Shell>
  )
}
