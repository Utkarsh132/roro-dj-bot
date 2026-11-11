import Link from 'next/link'
import type { Metadata } from 'next'
import type { ReportReason, ReportStatus, ReportSubject } from '@/generated/prisma'
import { db } from '@/lib/db'
import { listReports } from '@/server/services/moderation-service'
import { EmptyState } from '@/components/ui'
import { StatusBadge, humaniseStatus } from '@/components/dashboard/status-badge'
import {
  Chip,
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
  hrefWith,
} from '@/components/dashboard/shell'
import { adminNav, staffGate } from '../guard'

export const metadata: Metadata = {
  title: 'Report queue',
  description: 'Moderation reports awaiting review.',
}

export const dynamic = 'force-dynamic'

const STATUSES: ReportStatus[] = ['OPEN', 'REVIEWING', 'ACTIONED', 'DISMISSED']
const SUBJECTS: ReportSubject[] = ['USER', 'TRACK', 'POST', 'COMMENT', 'MESSAGE', 'SERVICE']

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function dateTimeLabel(value: Date): string {
  return value.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default async function AdminReportsPage({ searchParams }: PageProps) {
  const gate = await staffGate('Report queue')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const statusParam = first(params.status)
  const subjectParam = first(params.subject)
  const cursor = first(params.cursor)

  const status = STATUSES.includes(statusParam as ReportStatus) ? (statusParam as ReportStatus) : undefined
  const subject = SUBJECTS.includes(subjectParam as ReportSubject) ? (subjectParam as ReportSubject) : undefined

  const page = await listReports(gate.user, {
    ...(status ? { status } : {}),
    ...(subject ? { subject } : {}),
    ...(cursor ? { cursor } : {}),
    limit: 25,
  })

  const reporters = await db.user.findMany({
    where: { id: { in: [...new Set(page.items.map((report) => report.reporterId))] } },
    select: { id: true, handleDisplay: true },
  })
  const reporterById = new Map(reporters.map((user) => [user.id, user.handleDisplay]))

  const base = { status, subject }

  return (
    <Shell wide>
      <PageHeader
        title="Report queue"
        description="Oldest first — a report that has waited longest is the one that has waited longest. Open one to review it and record a decision."
      />
      <SectionNav items={adminNav()} current="reports" />

      <nav aria-label="Report status" className="scroll-x mb-3 flex gap-2 pb-1">
        <Chip href={hrefWith('/admin/reports', base, { status: undefined, cursor: undefined })} active={!status}>
          All statuses
        </Chip>
        {STATUSES.map((value) => (
          <Chip
            key={value}
            href={hrefWith('/admin/reports', base, { status: value, cursor: undefined })}
            active={status === value}
          >
            {humaniseStatus(value)}
          </Chip>
        ))}
      </nav>

      <nav aria-label="Report subject" className="scroll-x mb-6 flex gap-2 pb-1">
        <Chip href={hrefWith('/admin/reports', base, { subject: undefined, cursor: undefined })} active={!subject}>
          All subjects
        </Chip>
        {SUBJECTS.map((value) => (
          <Chip
            key={value}
            href={hrefWith('/admin/reports', base, { subject: value, cursor: undefined })}
            active={subject === value}
          >
            {humaniseStatus(value)}
          </Chip>
        ))}
      </nav>

      {page.items.length === 0 ? (
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            title="Nothing in this queue"
            description="No report matches these filters. That is a real count from the moderation table, not an empty placeholder."
          />
        </div>
      ) : (
        <Panel title="Reports" description={`${page.items.length} report${page.items.length === 1 ? '' : 's'} on this page.`}>
          <div className="scroll-x">
            <table className="w-full min-w-[46rem] text-left text-sm">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th scope="col" className="pb-2 text-xs font-medium">Opened</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Subject</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Reason</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Reporter</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Review</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((report) => (
                  <tr key={report.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 pr-4 whitespace-nowrap tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                      {dateTimeLabel(report.createdAt)}
                    </td>
                    <th scope="row" className="py-2 pr-4 font-normal" style={{ color: 'var(--text-primary)' }}>
                      {humaniseStatus(report.subject)}
                      <span className="block font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
                        {report.subjectId}
                      </span>
                    </th>
                    <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                      {humaniseStatus(report.reason as ReportReason)}
                    </td>
                    <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                      @{reporterById.get(report.reporterId) ?? 'unknown'}
                    </td>
                    <td className="py-2 pr-4"><StatusBadge status={report.status} /></td>
                    <td className="py-2">
                      <Link href={`/admin/reports/${report.id}`} className="underline" style={{ color: 'var(--accent)' }}>
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PrivacyNote>
            The queue lists metadata only: what was reported, by whom, and when. The reported content itself — a message
            body, a private file — is never rendered in this tooling.
          </PrivacyNote>

          {page.nextCursor ? (
            <div className="mt-4">
              <Link
                href={hrefWith('/admin/reports', base, { cursor: page.nextCursor })}
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-sm"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                Next page
              </Link>
            </div>
          ) : null}
        </Panel>
      )}
    </Shell>
  )
}
