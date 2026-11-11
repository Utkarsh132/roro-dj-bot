import Link from 'next/link'
import type { Metadata } from 'next'
import { canSell, getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { formatMoney, isCurrency, type Currency } from '@/lib/money'
import { getProducerAnalytics, resolveRange, type AnalyticsRange } from '@/server/services/analytics-service'
import { listSalesForSeller } from '@/server/services/order-service'
import { listPayouts, summariseSellerEarnings } from '@/server/services/payout-service'
import { Price, Stat, Unavailable } from '@/components/ui'
import { StatusBadge, humaniseStatus } from '@/components/dashboard/status-badge'
import {
  AccessNotice,
  PageHeader,
  Panel,
  PrivacyNote,
  RangeTabs,
  RANGE_LABELS,
  SectionNav,
  Shell,
  hrefWith,
  parseRange,
} from '@/components/dashboard/shell'

export const metadata: Metadata = {
  title: 'Sales',
  description: 'Revenue, orders, licences, services, projects, payouts and refunds.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const KIND_LABELS: Record<string, string> = {
  TRACK_LICENCE: 'Track licences',
  SERVICE_PACKAGE: 'Service packages',
}

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

function dateLabel(value: Date | null): string {
  return value ? value.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
}

function currencyOf(value: string): Currency {
  return isCurrency(value) ? value : 'EUR'
}

export default async function SalesPage({ searchParams }: PageProps) {
  const params = await searchParams
  const actor = await getCurrentUser()
  const range = parseRange(params.range)

  if (!actor) {
    return (
      <Shell>
        <PageHeader title="Sales" />
        <AccessNotice
          title="Sign in to see your sales"
          description="Revenue, payouts and refunds are only readable on your own signed-in account."
          primaryHref="/signin"
          primaryLabel="Sign in"
        />
      </Shell>
    )
  }

  if (!canSell(actor)) {
    return (
      <Shell>
        <PageHeader title="Sales" />
        <AccessNotice
          title="This view is for producer accounts"
          description="Sales, payouts and refunds report on money you have earned as a seller. Your account is an artist account, so it has no seller ledger. Your own purchases live under Orders."
          primaryHref="/app/orders?view=purchases"
          primaryLabel="See your purchases"
        />
      </Shell>
    )
  }

  const resolved = resolveRange(range as AnalyticsRange)
  const periodStart = resolved.from ?? new Date(0)
  const rangeLabel = RANGE_LABELS[range].toLowerCase()

  const [analytics, earnings, payouts, recentSales, kindRows, refundRows, projectRows, licenceCount] =
    await Promise.all([
      getProducerAnalytics(actor, actor.id, range as AnalyticsRange),
      summariseSellerEarnings(actor, { userId: actor.id, periodStart, periodEnd: resolved.to }),
      listPayouts(actor, { userId: actor.id }),
      listSalesForSeller(actor, { limit: 15 }),
      db.orderItem.groupBy({
        by: ['kind', 'currency'],
        where: {
          sellerId: actor.id,
          order: {
            status: { in: ['PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED'] },
            paidAt: resolved.from ? { gte: resolved.from, lte: resolved.to } : { lte: resolved.to },
          },
        },
        _count: { _all: true },
        _sum: { totalMinor: true, sellerNetMinor: true },
      }),
      db.orderItem.groupBy({
        by: ['currency'],
        where: {
          sellerId: actor.id,
          order: {
            status: 'REFUNDED',
            paidAt: resolved.from ? { gte: resolved.from, lte: resolved.to } : { lte: resolved.to },
          },
        },
        _count: { _all: true },
        _sum: { totalMinor: true },
      }),
      db.project.groupBy({
        by: ['status'],
        where: {
          providerId: actor.id,
          createdAt: resolved.from ? { gte: resolved.from, lte: resolved.to } : { lte: resolved.to },
        },
        _count: { _all: true },
        _sum: { budgetMinor: true },
      }),
      db.licence.count({
        where: {
          issuerId: actor.id,
          issuedAt: resolved.from ? { gte: resolved.from, lte: resolved.to } : { lte: resolved.to },
        },
      }),
    ])

  const pendingPayouts = payouts.filter((payout) => payout.status === 'PENDING' || payout.status === 'PROCESSING')
  const paidPayouts = payouts.filter((payout) => payout.status === 'PAID')

  const sumBy = (rows: typeof payouts): Array<{ currency: string; amountMinor: number }> => {
    const totals = new Map<string, number>()
    for (const row of rows) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.amountMinor)
    return [...totals.entries()].map(([currency, amountMinor]) => ({ currency, amountMinor }))
  }

  const pendingTotals = sumBy(pendingPayouts)
  const paidTotals = sumBy(paidPayouts)
  const projectTotal = projectRows.reduce((total, row) => total + row._count._all, 0)

  const nav = [
    { id: 'overview', label: 'Overview', href: hrefWith('/app/dashboard', { range: range === '30d' ? undefined : range }) },
    { id: 'sales', label: 'Sales', href: hrefWith('/app/dashboard/sales', { range: range === '30d' ? undefined : range }) },
    { id: 'orders', label: 'Orders', href: '/app/orders' },
  ]

  return (
    <Shell wide>
      <PageHeader
        title="Sales"
        description={`Revenue, orders, licences, services, projects, payouts and refunds for ${rangeLabel}. Every figure is read from your order, licence, project and payout rows.`}
      />
      <SectionNav items={nav} current="sales" />
      <RangeTabs path="/app/dashboard/sales" params={{}} range={range} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        <Stat label="Licences issued" value={count(licenceCount)} hint={`Issued in ${rangeLabel}`} />
        <Stat label="Paid line items" value={count(analytics.revenue.reduce((t, r) => t + r.orderItems, 0))} />
        <Stat label="Customers" value={count(analytics.uniqueCustomers)} hint="Distinct buyers who paid" />
        <Stat label="Repeat customers" value={count(analytics.repeatCustomers)} />
        {analytics.revenue.length === 0 ? (
          <Stat label="Gross revenue" value={<Price amountMinor={0} currency="EUR" size="lg" freeLabel={null} />} hint="No paid line items in this range" />
        ) : (
          analytics.revenue.map((revenue) => (
            <Stat
              key={revenue.currency}
              label={`Gross revenue (${revenue.currency})`}
              value={<Price amountMinor={revenue.grossMinor} currency={currencyOf(revenue.currency)} size="lg" freeLabel={null} />}
              hint={`Net to you ${formatMoney(revenue.netMinor, currencyOf(revenue.currency))}`}
            />
          ))
        )}
        {analytics.revenue.map((revenue) => (
          <Stat
            key={`${revenue.currency}-aov`}
            label={`Average order value (${revenue.currency})`}
            value={<Price amountMinor={revenue.averageOrderValueMinor} currency={currencyOf(revenue.currency)} size="lg" freeLabel={null} />}
          />
        ))}
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <Panel
          title="Releasable earnings"
          description={`Paid, unrefunded and undisputed lines ${resolved.from ? `between ${dateLabel(resolved.from)} and ${dateLabel(resolved.to)}` : `up to ${dateLabel(resolved.to)}`}. Money still inside a dispute or a refunded order is deliberately excluded.`}
        >
          {earnings.totals.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              Nothing is releasable for this range. That is a real zero — either nothing was paid, or every paid
              line is still held by a refund or an open dispute.
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {earnings.totals.map((total) => (
                <li key={total.currency}>
                  <Stat
                    label={`Net earnings (${total.currency})`}
                    value={<Price amountMinor={total.netMinor} currency={total.currency} size="lg" freeLabel={null} />}
                    hint={`${count(total.lineCount)} line${total.lineCount === 1 ? '' : 's'} · gross ${formatMoney(total.grossMinor, total.currency)} · platform fee ${formatMoney(total.platformFeeMinor, total.currency)}`}
                  />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="Payouts"
          description="Every payout on your account, not only this range — a payout period rarely lines up with a dashboard range."
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Stat
              label="Pending or processing"
              value={
                pendingTotals.length === 0 ? (
                  <Price amountMinor={0} currency="EUR" size="lg" freeLabel={null} />
                ) : (
                  <span className="flex flex-wrap gap-2">
                    {pendingTotals.map((total) => (
                      <Price key={total.currency} amountMinor={total.amountMinor} currency={currencyOf(total.currency)} size="lg" freeLabel={null} />
                    ))}
                  </span>
                )
              }
              hint={`${count(pendingPayouts.length)} payout${pendingPayouts.length === 1 ? '' : 's'} awaiting payment`}
            />
            <Stat
              label="Paid out"
              value={
                paidTotals.length === 0 ? (
                  <Price amountMinor={0} currency="EUR" size="lg" freeLabel={null} />
                ) : (
                  <span className="flex flex-wrap gap-2">
                    {paidTotals.map((total) => (
                      <Price key={total.currency} amountMinor={total.amountMinor} currency={currencyOf(total.currency)} size="lg" freeLabel={null} />
                    ))}
                  </span>
                )
              }
              hint={`${count(paidPayouts.length)} settled payout${paidPayouts.length === 1 ? '' : 's'}`}
            />
          </div>

          {payouts.length > 0 ? (
            <div className="scroll-x mt-4">
              <table className="w-full min-w-[30rem] text-left text-sm">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th scope="col" className="pb-2 text-xs font-medium">Period</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Amount</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Paid</th>
                  </tr>
                </thead>
                <tbody>
                  {payouts.map((payout) => (
                    <tr key={payout.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <th scope="row" className="py-2 pr-4 font-normal" style={{ color: 'var(--text-primary)' }}>
                        {dateLabel(payout.periodStart)} – {dateLabel(payout.periodEnd)}
                      </th>
                      <td className="py-2">
                        <Price amountMinor={payout.amountMinor} currency={currencyOf(payout.currency)} size="sm" freeLabel={null} />
                      </td>
                      <td className="py-2"><StatusBadge status={payout.status} /></td>
                      <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{dateLabel(payout.paidAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-4 text-sm" style={{ color: 'var(--text-muted)' }}>
              No payout has been created on your account yet.
            </p>
          )}

          <div className="mt-4">
            <Unavailable
              label="Request a payout"
              reason="Payouts are created by RORO finance from a closed period. There is no self-service request endpoint, so this control would do nothing."
            />
          </div>
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Panel title="What sold" description={`Paid line items by kind, ${rangeLabel}.`}>
          {kindRows.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No paid line items in this range.
            </p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th scope="col" className="pb-2 text-xs font-medium">Kind</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Lines</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Gross</th>
                </tr>
              </thead>
              <tbody>
                {kindRows.map((row) => (
                  <tr key={`${row.kind}-${row.currency}`} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <th scope="row" className="py-2 pr-4 font-normal" style={{ color: 'var(--text-primary)' }}>
                      {KIND_LABELS[row.kind] ?? humaniseStatus(row.kind)}
                    </th>
                    <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{count(row._count._all)}</td>
                    <td className="py-2">
                      <Price amountMinor={row._sum.totalMinor ?? 0} currency={currencyOf(row.currency)} size="sm" freeLabel={null} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title="Projects" description={`Project requests you received in ${rangeLabel}, by status.`}>
          {projectTotal === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No project was requested from you in this range.
            </p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Projects</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Budget</th>
                </tr>
              </thead>
              <tbody>
                {projectRows.map((row) => (
                  <tr key={row.status} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <th scope="row" className="py-2 pr-4 font-normal"><StatusBadge status={row.status} /></th>
                    <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{count(row._count._all)}</td>
                    <td className="py-2">
                      <Price amountMinor={row._sum.budgetMinor ?? 0} currency="EUR" size="sm" freeLabel={null} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <PrivacyNote>Budgets are the amount recorded on the project row. Project files and briefs are not shown here.</PrivacyNote>
        </Panel>

        <Panel title="Refunds" description={`Your line items on orders that were refunded in full, ${rangeLabel}.`}>
          {refundRows.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No refunded order touched your lines in this range.
            </p>
          ) : (
            <ul className="grid gap-3">
              {refundRows.map((row) => (
                <li key={row.currency}>
                  <Stat
                    label={`Refunded (${row.currency})`}
                    value={<Price amountMinor={row._sum.totalMinor ?? 0} currency={currencyOf(row.currency)} size="lg" freeLabel={null} />}
                    hint={`${count(row._count._all)} line item${row._count._all === 1 ? '' : 's'}`}
                  />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="mt-4">
        <Panel
          title="Recent sales"
          description="Your most recent paid, delivered, disputed or refunded line items."
          action={
            <Link href="/app/orders" className="text-sm underline" style={{ color: 'var(--accent)' }}>
              Open order management
            </Link>
          }
        >
          {recentSales.items.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No sales recorded on your account yet.
            </p>
          ) : (
            <>
              <div className="scroll-x">
                <table className="w-full min-w-[42rem] text-left text-sm">
                  <thead>
                    <tr style={{ color: 'var(--text-muted)' }}>
                      <th scope="col" className="pb-2 text-xs font-medium">Order</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Item</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Paid</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Gross</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Your net</th>
                      <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentSales.items.map((sale) => (
                      <tr key={sale.item.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                        <th scope="row" className="py-2 pr-4 font-normal">
                          <Link href={`/app/orders/${sale.orderId}`} className="underline" style={{ color: 'var(--text-primary)' }}>
                            {sale.orderNumber}
                          </Link>
                        </th>
                        <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>{sale.item.titleSnapshot}</td>
                        <td className="py-2 pr-4 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{dateLabel(sale.paidAt)}</td>
                        <td className="py-2 pr-4">
                          <Price amountMinor={sale.item.totalMinor} currency={currencyOf(sale.item.currency)} size="sm" freeLabel={null} />
                        </td>
                        <td className="py-2 pr-4">
                          <Price amountMinor={sale.item.sellerNetMinor} currency={currencyOf(sale.item.currency)} size="sm" freeLabel={null} />
                        </td>
                        <td className="py-2"><StatusBadge status={sale.orderStatus} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                Totals for these {count(recentSales.items.length)} rows: gross{' '}
                {formatMoney(recentSales.pageGrossMinor, currencyOf(recentSales.items[0]?.item.currency ?? 'EUR'))}, net{' '}
                {formatMoney(recentSales.pageNetMinor, currencyOf(recentSales.items[0]?.item.currency ?? 'EUR'))}. This is a
                page total, not a lifetime figure.
              </p>
            </>
          )}
        </Panel>
      </div>
    </Shell>
  )
}
