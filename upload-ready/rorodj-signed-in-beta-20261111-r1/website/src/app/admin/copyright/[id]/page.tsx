import Link from 'next/link'
import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { Unavailable } from '@/components/ui'
import { StatusBadge } from '@/components/dashboard/status-badge'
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
import { listAuditTrail } from '@/server/services/audit-service'
import { AdminSelect, CheckboxRow, ReasonField, SubmitButton } from '@/components/admin/controls'
import { Cell, NothingHere, Row, RowHeader, ScrollTable } from '@/components/admin/table'
import {
  COPYRIGHT_STATUS_MEANING,
  COPYRIGHT_TRANSITIONS,
} from '@/components/admin/copyright-workflow'
import { adminNav, staffGate } from '../../guard'
import { reviewCopyrightAction } from '../../actions'

export const metadata: Metadata = {
  title: 'Copyright case',
  description: 'One copyright notice, its declared basis, and the decision recorded against it.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function dateTimeLabel(value: Date | null): string {
  return value
    ? value.toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—'
}

export default async function AdminCopyrightCasePage({ params, searchParams }: PageProps) {
  const gate = await staffGate('Copyright case')
  if (!gate.ok) return gate.refusal

  const { id } = await params
  const search = await searchParams

  const report = await db.copyrightReport.findUnique({
    where: { id },
    select: {
      id: true,
      number: true,
      status: true,
      claimantName: true,
      originalWorkRef: true,
      description: true,
      goodFaithStatement: true,
      counterNotice: true,
      resolutionNote: true,
      createdAt: true,
      updatedAt: true,
      resolvedAt: true,
      reporter: { select: { id: true, handleDisplay: true, displayName: true, status: true } },
      track: {
        select: {
          id: true,
          title: true,
          slug: true,
          status: true,
          publishedAt: true,
          producer: { select: { id: true, handleDisplay: true, displayName: true } },
        },
      },
    },
  })

  if (!report) {
    return (
      <Shell>
        <PageHeader title="Copyright case" />
        <SectionNav items={adminNav()} current="copyright" />
        <AccessNotice
          title="No such case"
          description="There is no copyright notice with that id. It may have been removed, or the link may be wrong."
          primaryHref="/admin/copyright"
          primaryLabel="Back to the queue"
        />
      </Shell>
    )
  }

  const audit = await listAuditTrail(gate.user, { subjectId: report.id, limit: 25 })

  const transitions = COPYRIGHT_TRANSITIONS[report.status]
  const isClosed = transitions.length === 0
  const canUphold = transitions.includes('UPHELD')

  return (
    <Shell wide>
      <PageHeader
        title={`Copyright case ${report.number}`}
        description={COPYRIGHT_STATUS_MEANING[report.status]}
        actions={<StatusBadge status={report.status} size="md" />}
      />
      <SectionNav items={adminNav()} current="copyright" />
      <ActionNotice notice={first(search.notice)} />

      <div className="grid gap-4 xl:grid-cols-2">
        <div className="grid gap-4">
          <Panel title="The notice" description="Exactly what was filed, and by whom.">
            <dl>
              <DefinitionRow label="Case number">{report.number}</DefinitionRow>
              <DefinitionRow label="Status">
                <StatusBadge status={report.status} />
              </DefinitionRow>
              <DefinitionRow label="Filed">{dateTimeLabel(report.createdAt)}</DefinitionRow>
              <DefinitionRow label="Last change">{dateTimeLabel(report.updatedAt)}</DefinitionRow>
              <DefinitionRow label="Resolved">{dateTimeLabel(report.resolvedAt)}</DefinitionRow>
              <DefinitionRow label="Filed by">
                <Link
                  href={`/admin/users/${report.reporter.id}`}
                  className="underline"
                  style={{ color: 'var(--accent)' }}
                >
                  @{report.reporter.handleDisplay}
                </Link>
              </DefinitionRow>
              <DefinitionRow label="Claimed rights holder">{report.claimantName}</DefinitionRow>
            </dl>

            <h3 className="mt-4 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              Work the claimant says was copied
            </h3>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {report.originalWorkRef}
            </p>

            <h3 className="mt-4 text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              What the claimant says happened
            </h3>
            <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
              {report.description}
            </p>

            <PrivacyNote>
              The claimant&rsquo;s contact address is held with the notice and is deliberately not
              rendered here; correspondence goes out through the notice workflow, not by reading an
              address off a staff screen. No audio and no track files are loaded by this page.
            </PrivacyNote>
          </Panel>

          {/*
            The good-faith statement is a box the reporter ticked. Rendering it
            as a platform statement — a green tick reading "good faith" — would
            turn the claimant's own words into a RORO finding, which is exactly
            the confusion that makes takedown processes unfair. So it is
            attributed, quoted, and its absence is stated just as plainly.
          */}
          <Panel
            title="The reporter’s declaration"
            description="Attributed to the person who filed the notice. RORO has not verified it."
          >
            {report.goodFaithStatement ? (
              <blockquote
                className="rounded-[var(--radius-control)] border-l-2 py-2 pl-3 text-sm"
                style={{ borderColor: 'var(--accent)', color: 'var(--text-secondary)' }}
              >
                <p>
                  &ldquo;I have a good-faith belief that the use described is not authorised by the
                  rights holder, its agent, or the law, and the information in this notice is
                  accurate.&rdquo;
                </p>
                <footer className="mt-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                  Declared by {report.claimantName}, filed by @{report.reporter.handleDisplay} on{' '}
                  {dateTimeLabel(report.createdAt)}.
                </footer>
              </blockquote>
            ) : (
              <p className="text-sm" style={{ color: 'var(--color-danger-500)' }}>
                No good-faith declaration was made with this notice. That is a reason to be more
                careful with it, not less.
              </p>
            )}
            <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              This is the reporter&rsquo;s statement about their own belief. It is not a RORO
              finding, it is not evidence of infringement, and nothing is removed on the strength of
              it alone. A false declaration is the declarer&rsquo;s liability.
            </p>
          </Panel>

          <Panel title="Counter-notice" description="The uploader’s response, if one was filed.">
            {report.counterNotice ? (
              <blockquote
                className="rounded-[var(--radius-control)] border-l-2 py-2 pl-3 text-sm"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
              >
                {report.counterNotice}
              </blockquote>
            ) : (
              <NothingHere>
                No counter-notice has been filed. Moving the case to “awaiting counter” is what asks
                the uploader for one.
              </NothingHere>
            )}
          </Panel>
        </div>

        <div className="grid gap-4">
          <Panel title="Track named in the notice" description="Metadata and status only.">
            {report.track ? (
              <>
                <dl>
                  <DefinitionRow label="Title">{report.track.title}</DefinitionRow>
                  <DefinitionRow label="Track status">
                    <StatusBadge status={report.track.status} />
                  </DefinitionRow>
                  <DefinitionRow label="Published">
                    {dateTimeLabel(report.track.publishedAt)}
                  </DefinitionRow>
                  <DefinitionRow label="Uploader">
                    <Link
                      href={`/admin/users/${report.track.producer.id}`}
                      className="underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      @{report.track.producer.handleDisplay}
                    </Link>
                  </DefinitionRow>
                </dl>
                <p className="mt-3 text-sm">
                  <Link
                    href={`/beats/${report.track.slug}`}
                    className="underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    Open the public track page
                  </Link>
                </p>
              </>
            ) : (
              <NothingHere>
                The track this notice named no longer exists, so there is nothing left to take down.
                The case can still be closed for the record.
              </NothingHere>
            )}
          </Panel>

          <Panel
            title="Decide"
            description="A reason is mandatory and is stored as the case’s resolution note and on the audit trail."
          >
            {isClosed ? (
              <>
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                  This case is closed as {report.status.toLowerCase().replace(/_/g, ' ')} and is not
                  re-decided in place. If new facts arrive, the claimant files a new notice, which
                  gets its own number — so the record of what was decided, when, and on what basis
                  stays readable.
                </p>
                <div className="mt-3">
                  <Unavailable
                    label="Reopening a decided case"
                    reason="There is no reopen path in the workflow, by design. File a new notice instead."
                  >
                    <SubmitButton>Reopen case</SubmitButton>
                  </Unavailable>
                </div>
              </>
            ) : (
              <form action={reviewCopyrightAction} className="grid gap-3">
                <input type="hidden" name="reportId" value={report.id} />
                <AdminSelect
                  id="copyright-status"
                  name="status"
                  label="Move the case to"
                  options={transitions.map((value) => ({
                    value,
                    label: `${value.toLowerCase().replace(/_/g, ' ')} — ${COPYRIGHT_STATUS_MEANING[value]}`,
                  }))}
                />
                {canUphold && report.track ? (
                  <CheckboxRow
                    id="copyright-takedown"
                    name="takedown"
                    label="Take the track down as part of upholding this case"
                    hint="Only applies when the case is upheld. The takedown goes through the same moderation service as any other removal, so it appears in the track’s moderation history with your reason."
                  />
                ) : null}
                <ReasonField
                  id="copyright-reason"
                  placeholder="What you checked, what you concluded, and why."
                />
                <div>
                  <SubmitButton>Record decision</SubmitButton>
                </div>
              </form>
            )}
          </Panel>

          {report.resolutionNote ? (
            <Panel title="Resolution note" description="The reason given by the reviewer who last moved this case.">
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                {report.resolutionNote}
              </p>
            </Panel>
          ) : null}
        </div>
      </div>

      <div className="mt-4">
        <Panel title="Audit trail for this case" description="Every recorded change to this case, newest first.">
          {audit.length === 0 ? (
            <NothingHere>Nothing has been recorded against this case yet.</NothingHere>
          ) : (
            <ScrollTable
              caption="Audit entries for this copyright case"
              minWidth="40rem"
              columns={['When', 'Action', 'Actor role', 'Reason']}
            >
              {audit.map((entry) => (
                <Row key={entry.id}>
                  <Cell nowrap numeric>{dateTimeLabel(entry.createdAt)}</Cell>
                  <RowHeader>{entry.action}</RowHeader>
                  <Cell>{entry.actorRole?.toLowerCase() ?? 'system'}</Cell>
                  <Cell>{entry.reason ?? '—'}</Cell>
                </Row>
              ))}
            </ScrollTable>
          )}
        </Panel>
      </div>
    </Shell>
  )
}
