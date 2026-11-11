import Link from 'next/link'
import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { Stat } from '@/components/ui'
import { StatusBadge } from '@/components/dashboard/status-badge'
import { formatMoney, isCurrency, type Currency } from '@/lib/money'
import { summariseSellerEarnings } from '@/server/services/payout-service'
import {
  Chip,
  DefinitionRow,
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
  hrefWith,
} from '@/components/dashboard/shell'
import {
  METRIC_RANGE_LABELS,
  METRIC_RANGE_PHRASES,
  MetricRangeTabs,
  nullableSince,
  metricRangeStart,
  parseMetricRange,
} from '@/components/admin/range'
import { Cell, EmptyRow, NothingHere, Row, RowHeader, ScrollTable } from '@/components/admin/table'
import { adminNav, staffGate } from '../guard'

export const metadata: Metadata = {
  title: 'Finance operations',
  description: 'Platform fees, seller earnings, payouts and the payment webhook log.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * How many sellers the releasable-earnings table will price.
 *
 * Releasable earnings are read through `summariseSellerEarnings`, which is the
 * only thing that knows the release rules — an order that is paid but disputed,
 * or partially refunded, is not releasable, and re-deriving that here would let
 * the two definitions drift. The cost is one query pair per seller, so the
 * table is capped and says so rather than quietly running hundreds of queries.
 */
const PRODUCER_LIMIT = 25

/** Webhook rows the log shows at once. */
const WEBHOOK_LIMIT = 50

const WEBHOOK_STATUSES = ['RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED'] as const

function count(value: number): string {
  return value.toLocaleString('en-GB')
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

export default async function AdminFinancePage({ searchParams }: PageProps) {
  const gate = await staffGate('Finance operations')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const range = parseMetricRange(first(params.range))
  const statusFilter = first(params.status)
  const webhookStatus = WEBHOOK_STATUSES.find((value) => value === statusFilter) ?? null

  // One clock for the whole request, so every window on this page agrees.
  const now = new Date()
  const start = metricRangeStart(range, now)
  const paidOrders = { paidAt: nullableSince(start) }

  const [
    feeByCurrency,
    sellerNetByCurrency,
    refundByCurrency,
    payoutTotals,
    payoutsCreatedInRange,
    topSellers,
    milestoneProviders,
    allSellersWithSales,
    webhookByStatus,
    webhookEvents,
  ] = await Promise.all([
    db.order.groupBy({
      by: ['currency'],
      where: paidOrders,
      _count: { _all: true },
      _sum: { totalMinor: true, platformFeeMinor: true },
    }),
    db.orderItem.groupBy({
      by: ['currency'],
      where: { order: paidOrders },
      _count: { _all: true },
      _sum: { sellerNetMinor: true, platformFeeMinor: true },
    }),
    db.payment.groupBy({
      by: ['currency'],
      where: { refundedMinor: { gt: 0 }, order: paidOrders },
      _count: { _all: true },
      _sum: { refundedMinor: true },
    }),
    db.payout.groupBy({
      by: ['status', 'currency'],
      _count: { _all: true },
      _sum: { amountMinor: true },
    }),
    db.payout.groupBy({
      by: ['currency'],
      where: start ? { createdAt: { gte: start } } : {},
      _count: { _all: true },
      _sum: { amountMinor: true },
    }),
    db.orderItem.groupBy({
      by: ['sellerId'],
      where: { order: { paidAt: { not: null } } },
      _sum: { sellerNetMinor: true },
      orderBy: { _sum: { sellerNetMinor: 'desc' } },
      take: PRODUCER_LIMIT,
    }),
    // Milestone earnings hang off the project's provider, so a provider who has
    // only ever delivered project work would be missing from the order-item
    // ranking above.
    db.project.findMany({
      where: { milestones: { some: { status: 'RELEASED' } } },
      select: { providerId: true },
      distinct: ['providerId'],
      take: PRODUCER_LIMIT,
    }),
    db.orderItem.findMany({
      where: { order: { paidAt: { not: null } } },
      select: { sellerId: true },
      distinct: ['sellerId'],
    }),
    db.webhookEvent.groupBy({ by: ['status'], _count: { _all: true } }),
    db.webhookEvent.findMany({
      where: webhookStatus ? { status: webhookStatus } : {},
      // The payload and the signature header are deliberately not selected. The
      // payload is the provider's copy of a customer's transaction and the
      // signature is a credential; neither belongs on a staff screen.
      select: {
        id: true,
        provider: true,
        eventId: true,
        eventType: true,
        status: true,
        error: true,
        receivedAt: true,
        processedAt: true,
      },
      orderBy: { receivedAt: 'desc' },
      take: WEBHOOK_LIMIT,
    }),
  ])

  const currencies = [...feeByCurrency].sort((a, b) => b._count._all - a._count._all)
  const primary = currencies[0]
  const primaryCurrency: Currency =
    primary && isCurrency(primary.currency) ? primary.currency : 'EUR'

  const feeMinor = primary?._sum.platformFeeMinor ?? 0
  const sellerNetMinor =
    sellerNetByCurrency.find((row) => row.currency === primaryCurrency)?._sum.sellerNetMinor ?? 0
  const refundedMinor =
    refundByCurrency.find((row) => row.currency === primaryCurrency)?._sum.refundedMinor ?? 0
  const refundCount = refundByCurrency.reduce((total, row) => total + row._count._all, 0)

  const sellerIds = [
    ...new Set([
      ...topSellers.map((row) => row.sellerId),
      ...milestoneProviders.map((row) => row.providerId),
    ]),
  ].slice(0, PRODUCER_LIMIT)

  const [sellers, sellerPayouts, summaries] = await Promise.all([
    db.user.findMany({
      where: { id: { in: sellerIds } },
      select: { id: true, handleDisplay: true, displayName: true },
    }),
    db.payout.groupBy({
      by: ['userId', 'currency', 'status'],
      where: { userId: { in: sellerIds } },
      _sum: { amountMinor: true },
    }),
    Promise.all(
      sellerIds.map((userId) =>
        summariseSellerEarnings(gate.user, {
          userId,
          // Everything RORO has ever recorded, so "releasable" means releasable
          // now rather than releasable inside some window chosen by this page.
          periodStart: new Date(0),
          periodEnd: now,
        }),
      ),
    ),
  ])

  const sellerById = new Map(sellers.map((seller) => [seller.id, seller]))

  const paidOutByUser = new Map<string, number>()
  for (const row of sellerPayouts) {
    if (row.status !== 'PAID' || row.currency !== primaryCurrency) continue
    paidOutByUser.set(row.userId, (paidOutByUser.get(row.userId) ?? 0) + (row._sum.amountMinor ?? 0))
  }

  const releasableRows = summaries
    .flatMap((summary) =>
      summary.totals.map((totals) => ({
        userId: summary.userId,
        currency: totals.currency,
        lineCount: totals.lineCount,
        grossMinor: totals.grossMinor,
        platformFeeMinor: totals.platformFeeMinor,
        netMinor: totals.netMinor,
      })),
    )
    .sort((a, b) => b.netMinor - a.netMinor)

  const releasableTotalMinor = releasableRows
    .filter((row) => row.currency === primaryCurrency)
    .reduce((total, row) => total + row.netMinor, 0)

  const paidOutTotalMinor = payoutTotals
    .filter((row) => row.status === 'PAID' && row.currency === primaryCurrency)
    .reduce((total, row) => total + (row._sum.amountMinor ?? 0), 0)
  const awaitingPayoutMinor = payoutTotals
    .filter(
      (row) =>
        (row.status === 'PENDING' || row.status === 'PROCESSING') && row.currency === primaryCurrency,
    )
    .reduce((total, row) => total + (row._sum.amountMinor ?? 0), 0)

  const payoutsCreatedMinor =
    payoutsCreatedInRange.find((row) => row.currency === primaryCurrency)?._sum.amountMinor ?? 0

  const failedWebhooks = webhookByStatus.find((row) => row.status === 'FAILED')?._count._all ?? 0
  const totalWebhooks = webhookByStatus.reduce((total, row) => total + row._count._all, 0)

  const rangePhrase = METRIC_RANGE_PHRASES[range]
  const webhookParams = { range: range === '90d' ? undefined : range }

  return (
    <Shell wide>
      <PageHeader
        title="Finance operations"
        description={`Fees, seller earnings, payouts and the payment webhook log. Money figures are shown per currency and never converted. Showing ${METRIC_RANGE_LABELS[range].toLowerCase()}.`}
      />
      <SectionNav items={adminNav()} current="finance" />
      <MetricRangeTabs path="/admin/finance" params={{ status: statusFilter }} range={range} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Platform fee collected"
          value={formatMoney(feeMinor, primaryCurrency)}
          hint={`On ${count(primary?._count._all ?? 0)} order(s) paid in ${rangePhrase}`}
        />
        <Stat
          label="Seller net recorded"
          value={formatMoney(sellerNetMinor, primaryCurrency)}
          hint="Agreed at sale time on those orders — not the same as releasable"
        />
        <Stat
          label="Refunds issued"
          value={formatMoney(refundedMinor, primaryCurrency)}
          hint={`${count(refundCount)} payment(s) with a refund recorded`}
        />
        <Stat
          label="Payouts created"
          value={formatMoney(payoutsCreatedMinor, primaryCurrency)}
          hint={`Payout rows created in ${rangePhrase}`}
        />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Releasable now"
          value={formatMoney(releasableTotalMinor, primaryCurrency)}
          hint={`Lifetime, across the ${count(sellerIds.length)} account(s) priced in the table below`}
        />
        <Stat
          label="Awaiting payment"
          value={formatMoney(awaitingPayoutMinor, primaryCurrency)}
          hint="Payouts pending or processing"
        />
        <Stat
          label="Paid out to date"
          value={formatMoney(paidOutTotalMinor, primaryCurrency)}
          hint="Payouts marked paid"
        />
        <Stat
          label="Failed webhooks"
          value={count(failedWebhooks)}
          hint={`Of ${count(totalWebhooks)} event(s) ever received`}
        />
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <Panel
          title="Payouts by status"
          description="Every payout row RORO has written, grouped by status and currency."
        >
          {payoutTotals.length === 0 ? (
            <NothingHere>
              No payout has been created yet. The stats above still hold: releasable earnings exist
              before any payout row does, and creating one is a deliberate finance action.
            </NothingHere>
          ) : (
            <ScrollTable
              caption="Payouts by status and currency"
              minWidth="32rem"
              columns={['Status', 'Currency', 'Payouts', 'Total']}
            >
              {payoutTotals.map((row) => (
                <Row key={`${row.status}-${row.currency}`}>
                  <RowHeader>
                    <StatusBadge status={row.status} />
                  </RowHeader>
                  <Cell>{row.currency}</Cell>
                  <Cell numeric>{count(row._count._all)}</Cell>
                  <Cell numeric>
                    {isCurrency(row.currency)
                      ? formatMoney(row._sum.amountMinor ?? 0, row.currency)
                      : count(row._sum.amountMinor ?? 0)}
                  </Cell>
                </Row>
              ))}
            </ScrollTable>
          )}
        </Panel>

        <Panel title="What these figures mean" description="Definitions, so two people reading this screen reach the same number.">
          <dl>
            <DefinitionRow label="Platform fee collected">
              Sum of the fee recorded on each paid order.
            </DefinitionRow>
            <DefinitionRow label="Seller net recorded">
              The seller&rsquo;s share as agreed at sale time.
            </DefinitionRow>
            <DefinitionRow label="Releasable">
              Paid, delivered, unrefunded, undisputed.
            </DefinitionRow>
            <DefinitionRow label="Paid out">Payout rows marked paid.</DefinitionRow>
          </dl>
          <p className="mt-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
            &ldquo;Seller net recorded&rdquo; and &ldquo;releasable&rdquo; are deliberately not
            subtracted from one another on this page. They count different things over different
            windows — an order can be recorded this month and become releasable next month, and a
            partially refunded order is excluded from release in full rather than pro-rated, because
            who bears a partial refund is a human decision. Any difference between the two is a
            question to answer, not an arithmetic result to display.
          </p>
        </Panel>
      </div>

      <div className="mt-4">
        <Panel
          title="Releasable earnings by producer"
          description={`Read through the payout service, so these are the same numbers a payout run would use. Top ${count(PRODUCER_LIMIT)} sellers by lifetime net.`}
        >
          <ScrollTable
            caption="Releasable earnings by producer"
            minWidth="56rem"
            columns={['Producer', 'Currency', 'Lines', 'Gross', 'Platform fee', 'Releasable net', 'Paid out to date']}
          >
            {releasableRows.length === 0 ? (
              <EmptyRow colSpan={7}>
                No seller currently has releasable earnings. That is a real state, not a missing
                query: everything sold may already be refunded, disputed or not yet delivered.
              </EmptyRow>
            ) : (
              releasableRows.map((row) => {
                const seller = sellerById.get(row.userId)
                return (
                  <Row key={`${row.userId}-${row.currency}`}>
                    <RowHeader>
                      <Link
                        href={`/admin/users/${row.userId}`}
                        className="underline"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {seller?.displayName ?? 'Unknown account'}
                      </Link>
                      <span className="block text-xs" style={{ color: 'var(--text-muted)' }}>
                        @{seller?.handleDisplay ?? '—'}
                      </span>
                    </RowHeader>
                    <Cell>{row.currency}</Cell>
                    <Cell numeric>{count(row.lineCount)}</Cell>
                    <Cell numeric>{formatMoney(row.grossMinor, row.currency)}</Cell>
                    <Cell numeric>{formatMoney(row.platformFeeMinor, row.currency)}</Cell>
                    <Cell numeric emphasis>{formatMoney(row.netMinor, row.currency)}</Cell>
                    <Cell numeric>
                      {formatMoney(paidOutByUser.get(row.userId) ?? 0, row.currency)}
                    </Cell>
                  </Row>
                )
              })
            )}
          </ScrollTable>
          <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
            {allSellersWithSales.length > PRODUCER_LIMIT
              ? `${count(allSellersWithSales.length)} accounts have sold something; the ${count(PRODUCER_LIMIT)} largest by lifetime net are priced here. The others are not zero, they are simply not on this page.`
              : `All ${count(allSellersWithSales.length)} account(s) that have ever sold something are priced here.`}{' '}
            Every line reconciles: platform fee plus net equals gross, asserted by the payout service
            rather than assumed here.
          </p>
          <PrivacyNote>
            Aggregates per seller. No buyer identity, no order contents, no bank or tax details —
            none of which this screen loads — and no message or deliverable ever appears here.
          </PrivacyNote>
        </Panel>
      </div>

      <div className="mt-4">
        <Panel
          title="Payment webhook log"
          description="The first place to look when a payment did not land. Newest first."
        >
          <nav aria-label="Webhook status filter" className="scroll-x mb-4 flex gap-2 pb-1">
            <Chip
              href={hrefWith('/admin/finance', webhookParams, { status: undefined })}
              active={webhookStatus === null}
            >
              All ({count(totalWebhooks)})
            </Chip>
            {WEBHOOK_STATUSES.map((status) => (
              <Chip
                key={status}
                href={hrefWith('/admin/finance', webhookParams, { status })}
                active={webhookStatus === status}
              >
                {status.toLowerCase()} (
                {count(webhookByStatus.find((row) => row.status === status)?._count._all ?? 0)})
              </Chip>
            ))}
          </nav>

          <ScrollTable
            caption="Payment webhook events"
            minWidth="62rem"
            columns={['Received', 'Provider', 'Event type', 'Provider event id', 'Status', 'Processed', 'Error']}
          >
            {webhookEvents.length === 0 ? (
              <EmptyRow colSpan={7}>
                {totalWebhooks === 0
                  ? 'No webhook delivery has ever been recorded in this database. The table is empty, not filtered — nothing is being hidden here.'
                  : 'No webhook event matches this status filter.'}
              </EmptyRow>
            ) : (
              webhookEvents.map((event) => (
                <Row key={event.id}>
                  <Cell nowrap numeric>{dateTimeLabel(event.receivedAt)}</Cell>
                  <Cell>{event.provider}</Cell>
                  <RowHeader>{event.eventType}</RowHeader>
                  <Cell>
                    <code className="text-xs">{event.eventId}</code>
                  </Cell>
                  <Cell>
                    <StatusBadge status={event.status} />
                  </Cell>
                  <Cell nowrap numeric>{dateTimeLabel(event.processedAt)}</Cell>
                  <Cell>
                    {event.error ? (
                      <span style={{ color: 'var(--color-danger-500)' }}>{event.error}</span>
                    ) : (
                      '—'
                    )}
                  </Cell>
                </Row>
              ))
            )}
          </ScrollTable>

          <div className="mt-4 grid gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
            <p>
              <strong style={{ color: 'var(--text-primary)' }}>Duplicates are recorded, then
              skipped.</strong>{' '}
              Provider and event id carry a unique index, so a redelivered event does not create a
              second row — the original row is found and returned instead. Processing then claims the
              row by moving it from <code>RECEIVED</code> or <code>FAILED</code> to{' '}
              <code>PROCESSING</code>; whichever worker wins that update runs the handler and every
              other caller is told <em>skipped</em>. A duplicate delivery therefore changes nothing
              and charges no one twice.
            </p>
            <p>
              <strong style={{ color: 'var(--text-primary)' }}>FAILED is retryable on purpose.</strong>{' '}
              A handler that throws puts the row back to <code>FAILED</code> with the error text
              rather than marking it processed, because the provider will redeliver the same event id
              and that retry must be allowed to run. A row sitting in <code>PROCESSING</code> with no
              processed timestamp is the one worth investigating: it means a worker claimed the event
              and never came back.
            </p>
          </div>

          <PrivacyNote>
            Metadata only. The stored webhook payload is the provider&rsquo;s copy of a customer
            transaction and the signature header is a credential, so neither is read by this page —
            only provider, event id, type, status, timestamps and the error message.
          </PrivacyNote>
        </Panel>
      </div>
    </Shell>
  )
}
