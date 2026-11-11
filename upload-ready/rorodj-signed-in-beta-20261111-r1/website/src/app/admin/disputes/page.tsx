import Link from 'next/link'
import type { Metadata } from 'next'
import type { DisputeStatus } from '@/generated/prisma'
import { db } from '@/lib/db'
import { listDisputes } from '@/server/services/dispute-service'
import { isCurrency, type Currency } from '@/lib/money'
import { EmptyState, Price } from '@/components/ui'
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
  title: 'Disputes',
  description: 'The dispute queue.',
}

export const dynamic = 'force-dynamic'

const STATUSES: DisputeStatus[] = [
  'OPEN',
  'UNDER_REVIEW',
  'AWAITING_RESPONSE',
  'RESOLVED_BUYER',
  'RESOLVED_SELLER',
  'RESOLVED_SPLIT',
  'WITHDRAWN',
]

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function dateTimeLabel(value: Date | null): string {
  return value
    ? value.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—'
}

export default async function AdminDisputesPage({ searchParams }: PageProps) {
  const gate = await staffGate('Disputes')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const statusParam = first(params.status)
  const cursor = first(params.cursor)
  const status = STATUSES.includes(statusParam as DisputeStatus) ? (statusParam as DisputeStatus) : undefined

  const page = await listDisputes(gate.user, {
    ...(status ? { status } : {}),
    ...(cursor ? { cursor } : {}),
    limit: 25,
  })

  const partyIds = [...new Set(page.items.flatMap((dispute) => [dispute.raisedById, dispute.assignedToId ?? '']))].filter(Boolean)
  const parties = await db.user.findMany({
    where: { id: { in: partyIds } },
    select: { id: true, handleDisplay: true },
  })
  const handleById = new Map(parties.map((user) => [user.id, user.handleDisplay]))

  return (
    <Shell wide>
      <PageHeader
        title="Disputes"
        description="Open disputes hold a seller's payout, so this queue is the one that costs money to ignore."
      />
      <SectionNav items={adminNav()} current="disputes" />

      <nav aria-label="Dispute status" className="scroll-x mb-6 flex gap-2 pb-1">
        <Chip href={hrefWith('/admin/disputes', {}, { status: undefined })} active={!status}>
          All statuses
        </Chip>
        {STATUSES.map((value) => (
          <Chip key={value} href={hrefWith('/admin/disputes', {}, { status: value })} active={status === value}>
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
            title="No disputes here"
            description="No dispute row matches this filter. The count comes straight from the dispute table."
          />
        </div>
      ) : (
        <Panel title="Queue" description={`${page.items.length} dispute${page.items.length === 1 ? '' : 's'} on this page.`}>
          <div className="scroll-x">
            <table className="w-full min-w-[48rem] text-left text-sm">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th scope="col" className="pb-2 text-xs font-medium">Dispute</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Opened</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Raised by</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Reason</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Refund claimed</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Assigned</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((dispute) => {
                  const currency: Currency = isCurrency(dispute.currency) ? dispute.currency : 'EUR'
                  return (
                    <tr key={dispute.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <th scope="row" className="py-2 pr-4 font-normal">
                        <Link href={`/admin/disputes/${dispute.id}`} className="underline" style={{ color: 'var(--text-primary)' }}>
                          {dispute.number}
                        </Link>
                      </th>
                      <td className="py-2 pr-4 whitespace-nowrap tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {dateTimeLabel(dispute.openedAt)}
                      </td>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                        @{handleById.get(dispute.raisedById) ?? 'unknown'}
                      </td>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>{dispute.reason}</td>
                      <td className="py-2 pr-4">
                        {dispute.refundMinor === null ? (
                          <span style={{ color: 'var(--text-muted)' }}>—</span>
                        ) : (
                          <Price amountMinor={dispute.refundMinor} currency={currency} size="sm" freeLabel={null} />
                        )}
                      </td>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                        {dispute.assignedToId ? `@${handleById.get(dispute.assignedToId) ?? 'staff'}` : 'Unassigned'}
                      </td>
                      <td className="py-2"><StatusBadge status={dispute.status} /></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <PrivacyNote>
            The queue shows dispute metadata. The claim text and the correspondence between the parties are not rendered
            in this tooling.
          </PrivacyNote>

          {page.nextCursor ? (
            <div className="mt-4">
              <Link
                href={hrefWith('/admin/disputes', { status }, { cursor: page.nextCursor })}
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
