import Link from 'next/link'
import type { Metadata } from 'next'
import type { Dispute } from '@/generated/prisma'
import { db } from '@/lib/db'
import { getDispute } from '@/server/services/dispute-service'
import { listAuditTrail } from '@/server/services/audit-service'
import { isCurrency, type Currency } from '@/lib/money'
import { Price, Unavailable } from '@/components/ui'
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
import { adminNav, staffGate } from '../../guard'
import { assignDisputeAction, resolveDisputeAction } from '../../actions'

export const metadata: Metadata = {
  title: 'Dispute',
  description: 'One dispute: its metadata, its assignment and its outcome.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const OUTCOMES = [
  { value: 'RESOLVED_BUYER', label: 'Resolved for the buyer' },
  { value: 'RESOLVED_SELLER', label: 'Resolved for the seller' },
  { value: 'RESOLVED_SPLIT', label: 'Resolved as a split' },
]

const LIVE_STATUSES = ['OPEN', 'UNDER_REVIEW', 'AWAITING_RESPONSE']

function dateTimeLabel(value: Date | null): string {
  return value
    ? value.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—'
}

export default async function AdminDisputePage({ params, searchParams }: PageProps) {
  const gate = await staffGate('Dispute')
  if (!gate.ok) return gate.refusal

  const { id } = await params
  const search = await searchParams

  let dispute: Dispute
  try {
    dispute = await getDispute(gate.user, id)
  } catch {
    return (
      <Shell>
        <PageHeader title="Dispute" />
        <SectionNav items={adminNav()} current="disputes" />
        <AccessNotice
          title="No such dispute"
          description="That dispute does not exist, or it has been removed with the order it belonged to."
          primaryHref="/admin/disputes"
          primaryLabel="Back to the queue"
        />
      </Shell>
    )
  }

  const [raisedBy, assignee, order, messageCount, evidenceCount, audit] = await Promise.all([
    db.user.findUnique({ where: { id: dispute.raisedById }, select: { id: true, handleDisplay: true, displayName: true } }),
    dispute.assignedToId
      ? db.user.findUnique({ where: { id: dispute.assignedToId }, select: { id: true, handleDisplay: true } })
      : Promise.resolve(null),
    dispute.orderId
      ? db.order.findUnique({ where: { id: dispute.orderId }, select: { id: true, number: true, status: true, totalMinor: true, currency: true } })
      : Promise.resolve(null),
    db.disputeMessage.count({ where: { disputeId: dispute.id } }),
    db.disputeEvidence.count({ where: { disputeId: dispute.id } }),
    listAuditTrail(gate.user, { subjectType: 'Dispute', subjectId: dispute.id, limit: 25 }),
  ])

  const currency: Currency = isCurrency(dispute.currency) ? dispute.currency : 'EUR'
  const isLive = LIVE_STATUSES.includes(dispute.status)
  const assignedToMe = dispute.assignedToId === gate.user.id

  return (
    <Shell wide>
      <PageHeader
        title={`Dispute ${dispute.number}`}
        description={`Opened ${dateTimeLabel(dispute.openedAt)}.`}
        actions={<StatusBadge status={dispute.status} size="md" />}
      />
      <SectionNav items={adminNav()} current="disputes" />
      <ActionNotice notice={first(search.notice)} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Dispute" description="Metadata from the dispute row.">
          <dl>
            <DefinitionRow label="Reason">{dispute.reason}</DefinitionRow>
            <DefinitionRow label="Desired outcome">{dispute.desiredOutcome ?? '—'}</DefinitionRow>
            <DefinitionRow label="Refund claimed">
              {dispute.refundMinor === null ? '—' : <Price amountMinor={dispute.refundMinor} currency={currency} size="sm" freeLabel={null} />}
            </DefinitionRow>
            <DefinitionRow label="Raised by">
              {raisedBy ? (
                <Link href={`/admin/users/${raisedBy.id}`} className="underline" style={{ color: 'var(--accent)' }}>
                  @{raisedBy.handleDisplay}
                </Link>
              ) : (
                'Account removed'
              )}
            </DefinitionRow>
            <DefinitionRow label="Assigned to">
              {assignee ? `@${assignee.handleDisplay}` : 'Unassigned'}
            </DefinitionRow>
            <DefinitionRow label="Opened">{dateTimeLabel(dispute.openedAt)}</DefinitionRow>
            <DefinitionRow label="Resolved">{dateTimeLabel(dispute.resolvedAt)}</DefinitionRow>
            <DefinitionRow label="Messages">{messageCount}</DefinitionRow>
            <DefinitionRow label="Evidence files">{evidenceCount}</DefinitionRow>
          </dl>

          {dispute.resolution ? (
            <div className="mt-3">
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Recorded decision</p>
              <p
                className="mt-1 rounded-[var(--radius-control)] border p-3 text-sm"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                {dispute.resolution}
              </p>
            </div>
          ) : null}

          <PrivacyNote>
            Counts only for messages and evidence. The claim text, the correspondence between the parties and any
            uploaded file are not rendered here — they are shown in the dispute workspace the parties themselves use.
          </PrivacyNote>
        </Panel>

        <div className="grid gap-4">
          <Panel title="Order" description="The order this dispute is attached to.">
            {order ? (
              <dl>
                <DefinitionRow label="Order">
                  <Link href={`/app/orders/${order.id}`} className="underline" style={{ color: 'var(--accent)' }}>
                    {order.number}
                  </Link>
                </DefinitionRow>
                <DefinitionRow label="Status"><StatusBadge status={order.status} /></DefinitionRow>
                <DefinitionRow label="Order total">
                  <Price amountMinor={order.totalMinor} currency={isCurrency(order.currency) ? order.currency : 'EUR'} size="sm" freeLabel={null} />
                </DefinitionRow>
              </dl>
            ) : (
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                {dispute.projectId
                  ? 'This dispute is attached to a project rather than an order.'
                  : 'This dispute is not attached to an order.'}
              </p>
            )}
          </Panel>

          <Panel title="Assignment" description="Routing only. Assignment is not a decision.">
            {isLive ? (
              <form action={assignDisputeAction} className="flex flex-wrap gap-2">
                <input type="hidden" name="disputeId" value={dispute.id} />
                <input type="hidden" name="unassign" value={assignedToMe ? 'true' : 'false'} />
                <button
                  type="submit"
                  className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-sm font-semibold"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                >
                  {assignedToMe ? 'Return to the unassigned queue' : 'Assign to me'}
                </button>
              </form>
            ) : (
              <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                A closed dispute cannot be reassigned.
              </p>
            )}
          </Panel>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title="Resolve" description="The decision text is written to the dispute and to the audit trail.">
          {isLive ? (
            <form action={resolveDisputeAction} className="grid gap-3">
              <input type="hidden" name="disputeId" value={dispute.id} />
              <div className="grid gap-1">
                <label htmlFor="outcome" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Outcome
                </label>
                <select
                  id="outcome"
                  name="outcome"
                  required
                  className="h-10 rounded-[var(--radius-control)] border px-3 text-sm"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)' }}
                >
                  {OUTCOMES.map((outcome) => (
                    <option key={outcome.value} value={outcome.value}>
                      {outcome.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1">
                <label htmlFor="resolution" className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Decision and reason (required, shown to both parties)
                </label>
                <textarea
                  id="resolution"
                  name="resolution"
                  required
                  minLength={3}
                  rows={4}
                  className="rounded-[var(--radius-control)] border px-3 py-2 text-sm"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)' }}
                />
              </div>
              <button
                type="submit"
                className="inline-flex h-10 items-center justify-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Close the dispute
              </button>

              <Unavailable
                label="Resolve with a refund"
                reason="A refund has to name the payment it reverses and the amount still refundable on it. This queue view does not load payments, so refunds are issued from the payment tooling and recorded against the dispute there."
                variant="inline"
              />
            </form>
          ) : (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              This dispute is already {dispute.status.toLowerCase().replace(/_/g, ' ')}. A closed dispute cannot be
              reopened from here.
            </p>
          )}
        </Panel>

        <Panel title="Audit trail" description="Every recorded change to this dispute.">
          {audit.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              Nothing recorded yet.
            </p>
          ) : (
            <ul className="grid gap-2 text-sm">
              {audit.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-wrap justify-between gap-2 border-t pt-2 first:border-t-0 first:pt-0"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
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
