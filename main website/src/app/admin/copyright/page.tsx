import Link from 'next/link'
import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { Stat } from '@/components/ui'
import { StatusBadge } from '@/components/dashboard/status-badge'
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
import { Cell, EmptyRow, Row, RowHeader, ScrollTable } from '@/components/admin/table'
import {
  COPYRIGHT_OPEN_STATUSES,
  COPYRIGHT_STATUS_MEANING,
} from '@/components/admin/copyright-workflow'
import type { CopyrightStatus } from '@/generated/prisma'
import { adminNav, staffGate } from '../guard'

export const metadata: Metadata = {
  title: 'Copyright cases',
  description: 'The queue of copyright notices filed against tracks on RORO.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const ALL_STATUSES: readonly CopyrightStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'AWAITING_COUNTER',
  'UPHELD',
  'REJECTED',
  'WITHDRAWN',
]

const PAGE_SIZE = 50

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

function dateLabel(value: Date | null): string {
  return value
    ? value.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—'
}

export default async function AdminCopyrightPage({ searchParams }: PageProps) {
  const gate = await staffGate('Copyright cases')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const requested = first(params.status)
  const status = ALL_STATUSES.find((value) => value === requested) ?? null

  const [byStatus, cases] = await Promise.all([
    db.copyrightReport.groupBy({ by: ['status'], _count: { _all: true } }),
    db.copyrightReport.findMany({
      where: status ? { status } : {},
      select: {
        id: true,
        number: true,
        status: true,
        claimantName: true,
        createdAt: true,
        resolvedAt: true,
        track: { select: { id: true, title: true, slug: true, status: true } },
        reporter: { select: { id: true, handleDisplay: true } },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: PAGE_SIZE,
    }),
  ])

  const countFor = (value: CopyrightStatus): number =>
    byStatus.find((row) => row.status === value)?._count._all ?? 0
  const total = byStatus.reduce((sum, row) => sum + row._count._all, 0)
  const open = COPYRIGHT_OPEN_STATUSES.reduce((sum, value) => sum + countFor(value), 0)

  return (
    <Shell wide>
      <PageHeader
        title="Copyright cases"
        description="Notices filed against tracks on RORO. A notice is a claim made by the person who filed it; it becomes a RORO finding only when a reviewer upholds it, and only then can it remove anything."
      />
      <SectionNav items={adminNav()} current="copyright" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Open cases" value={count(open)} hint="Submitted, under review or awaiting a counter" />
        <Stat label="Upheld" value={count(countFor('UPHELD'))} hint="RORO accepted the claim" />
        <Stat label="Rejected" value={count(countFor('REJECTED'))} hint="RORO did not accept the claim" />
        <Stat label="All cases" value={count(total)} hint="Ever filed" />
      </div>

      <div className="mt-6">
        <Panel title="Queue" description={`Newest first. Showing up to ${count(PAGE_SIZE)} cases.`}>
          <nav aria-label="Case status filter" className="scroll-x mb-4 flex gap-2 pb-1">
            <Chip href={hrefWith('/admin/copyright', {}, { status: undefined })} active={status === null}>
              All ({count(total)})
            </Chip>
            {ALL_STATUSES.map((value) => (
              <Chip
                key={value}
                href={hrefWith('/admin/copyright', {}, { status: value })}
                active={status === value}
              >
                {value.toLowerCase().replace(/_/g, ' ')} ({count(countFor(value))})
              </Chip>
            ))}
          </nav>

          <ScrollTable
            caption="Copyright cases"
            minWidth="58rem"
            columns={['Case', 'Status', 'Track', 'Claimant', 'Filed by', 'Filed', 'Resolved']}
          >
            {cases.length === 0 ? (
              <EmptyRow colSpan={7}>
                {status
                  ? `No case is currently ${status.toLowerCase().replace(/_/g, ' ')}.`
                  : 'No copyright notice has ever been filed.'}
              </EmptyRow>
            ) : (
              cases.map((item) => (
                <Row key={item.id}>
                  <RowHeader>
                    <Link
                      href={`/admin/copyright/${item.id}`}
                      className="underline"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {item.number}
                    </Link>
                  </RowHeader>
                  <Cell>
                    <StatusBadge status={item.status} />
                  </Cell>
                  <Cell>
                    {item.track ? (
                      <>
                        {item.track.title}
                        <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                          {item.track.status.toLowerCase().replace(/_/g, ' ')}
                        </span>
                      </>
                    ) : (
                      'Track deleted'
                    )}
                  </Cell>
                  <Cell>{item.claimantName}</Cell>
                  <Cell>
                    <Link
                      href={`/admin/users/${item.reporter.id}`}
                      className="underline"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      @{item.reporter.handleDisplay}
                    </Link>
                  </Cell>
                  <Cell nowrap numeric>{dateLabel(item.createdAt)}</Cell>
                  <Cell nowrap numeric>{dateLabel(item.resolvedAt)}</Cell>
                </Row>
              ))
            )}
          </ScrollTable>

          <dl className="mt-4 grid gap-1 text-xs">
            {ALL_STATUSES.map((value) => (
              <div key={value} className="flex flex-wrap gap-2">
                <dt style={{ color: 'var(--text-primary)' }}>
                  {value.toLowerCase().replace(/_/g, ' ')}
                </dt>
                <dd style={{ color: 'var(--text-muted)' }}>{COPYRIGHT_STATUS_MEANING[value]}</dd>
              </div>
            ))}
          </dl>

          <PrivacyNote>
            The claimant&rsquo;s contact address is stored with the notice and is not shown on this
            screen or the case screen. No audio, no track files and no messages between the parties
            are loaded here — a case is handled from the written notice and the response to it.
          </PrivacyNote>
        </Panel>
      </div>
    </Shell>
  )
}
