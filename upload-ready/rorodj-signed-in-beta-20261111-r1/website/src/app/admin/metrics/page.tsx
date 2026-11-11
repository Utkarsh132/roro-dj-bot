import type { Metadata } from 'next'
import { db } from '@/lib/db'
import { Price, Stat } from '@/components/ui'
import { formatMoney, isCurrency, type Currency } from '@/lib/money'
import { ChartFigure, toSeries } from '@/components/dashboard/chart-figure'
import { TimeSeriesChart } from '@/components/dashboard/charts'
import {
  DefinitionRow,
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
} from '@/components/dashboard/shell'
import {
  METRIC_RANGE_LABELS,
  METRIC_RANGE_PHRASES,
  MetricRangeTabs,
  nullableSince,
  metricRangeStart,
  parseMetricRange,
} from '@/components/admin/range'
import { Cell, NothingHere, Row, RowHeader, ScrollTable } from '@/components/admin/table'
import { adminNav, staffGate } from '../guard'
import { trafficSummary } from '@/server/services/traffic-service'

export const metadata: Metadata = {
  title: 'Business metrics',
  description: 'Marketplace health computed from RORO’s own order, licence and account records.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * How many raw rows either chart will read before it stops.
 *
 * The daily series is bucketed in this process rather than in SQL so the day
 * boundaries are UTC and match the labels. That is fine for a marketplace of
 * this size, but it must not silently become an unbounded scan, so the cap is
 * explicit and the page says when it was reached instead of drawing a
 * truncated line as if it were the whole story.
 */
const SERIES_ROW_CAP = 20_000

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

function percent(numerator: number, denominator: number): string {
  return `${((numerator / denominator) * 100).toFixed(1)}%`
}

/** A rate, or an honest dash when the denominator is zero. */
function rate(numerator: number, denominator: number): string {
  return denominator === 0 ? '—' : percent(numerator, denominator)
}

export default async function AdminMetricsPage({ searchParams }: PageProps) {
  const gate = await staffGate('Business metrics')
  if (!gate.ok) return gate.refusal

  const params = await searchParams
  const range = parseMetricRange(first(params.range))

  // One clock for the whole page: two panels disagreeing about where "the last
  // 30 days" starts is the kind of drift that makes staff stop trusting a
  // dashboard. Server components render once per request, so reading the clock
  // here is the only way to express a relative window.
  const now = new Date()
  const start = metricRangeStart(range, now)

  // Same window as everything else on the page. Days rather than a date so the
  // traffic queries can group by day cheaply.
  const trafficDays = start
    ? Math.max(1, Math.round((now.getTime() - start.getTime()) / 86_400_000))
    : 365
  const traffic = await trafficSummary(trafficDays)

  const paidOrders = { paidAt: nullableSince(start) }
  const signupWhere = { deletedAt: null, ...(start ? { createdAt: { gte: start } } : {}) }
  const uploadWhere = { deletedAt: null, ...(start ? { createdAt: { gte: start } } : {}) }

  const [
    byCurrency,
    refundedOrders,
    disputedOrders,
    refundSum,
    licencesIssued,
    signupsByRole,
    sellersWithSales,
    producersWhoUploaded,
    cohortSize,
    cohortPlacedOrder,
    cohortPaidOrder,
    cohortOrderCounts,
    orderRows,
    signupRows,
  ] = await Promise.all([
    db.order.groupBy({
      by: ['currency'],
      where: paidOrders,
      _count: { _all: true },
      _sum: { totalMinor: true, platformFeeMinor: true, subtotalMinor: true, taxMinor: true },
    }),
    db.order.count({ where: { ...paidOrders, status: 'REFUNDED' } }),
    db.order.count({ where: { ...paidOrders, disputes: { some: {} } } }),
    db.payment.aggregate({
      _sum: { refundedMinor: true },
      where: { refundedMinor: { gt: 0 }, order: paidOrders },
    }),
    db.licence.count({ where: start ? { issuedAt: { gte: start } } : {} }),
    db.user.groupBy({ by: ['role'], where: signupWhere, _count: { _all: true } }),
    db.orderItem.findMany({
      where: { order: paidOrders },
      select: { sellerId: true },
      distinct: ['sellerId'],
    }),
    db.track.findMany({ where: uploadWhere, select: { producerId: true }, distinct: ['producerId'] }),
    db.user.count({ where: signupWhere }),
    db.user.count({ where: { ...signupWhere, orders: { some: {} } } }),
    db.user.count({ where: { ...signupWhere, orders: { some: { paidAt: { not: null } } } } }),
    db.order.groupBy({
      by: ['buyerId'],
      where: { paidAt: { not: null }, buyer: signupWhere },
      _count: { _all: true },
    }),
    db.order.findMany({
      where: paidOrders,
      select: { paidAt: true, totalMinor: true, currency: true },
      orderBy: { paidAt: 'asc' },
      take: SERIES_ROW_CAP + 1,
    }),
    db.user.findMany({
      where: signupWhere,
      select: { createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: SERIES_ROW_CAP + 1,
    }),
  ])

  // Money is never summed across currencies. The headline figures belong to the
  // currency that carried the most orders in this range; every other currency
  // is listed separately rather than folded in at some invented rate.
  const currencies = [...byCurrency].sort((a, b) => b._count._all - a._count._all)
  const primary = currencies[0]
  const primaryCurrency: Currency =
    primary && isCurrency(primary.currency) ? primary.currency : 'EUR'

  const gmvMinor = primary?._sum.totalMinor ?? 0
  const feeMinor = primary?._sum.platformFeeMinor ?? 0
  const primaryOrders = primary?._count._all ?? 0
  const totalOrders = currencies.reduce((sum, row) => sum + row._count._all, 0)
  const refundedMinor = refundSum._sum.refundedMinor ?? 0

  const activeProducerIds = new Set<string>([
    ...sellersWithSales.map((row) => row.sellerId),
    ...producersWhoUploaded.map((row) => row.producerId),
  ])

  const repeatBuyers = cohortOrderCounts.filter((row) => row._count._all >= 2).length

  const orderSeriesTruncated = orderRows.length > SERIES_ROW_CAP
  const signupSeriesTruncated = signupRows.length > SERIES_ROW_CAP

  const gmvSeries = toSeries(
    orderRows
      .slice(0, SERIES_ROW_CAP)
      .filter((order) => order.currency === primaryCurrency && order.paidAt !== null)
      .map((order) => ({ day: order.paidAt as Date, value: 1, valueMinor: order.totalMinor })),
    'valueMinor',
  )
  const signupSeries = toSeries(
    signupRows
      .slice(0, SERIES_ROW_CAP)
      .map((user) => ({ day: user.createdAt, value: 1, valueMinor: 0 })),
    'value',
  )

  const rangePhrase = METRIC_RANGE_PHRASES[range]

  const funnelSteps = [
    { label: 'Signed up', value: cohortSize, note: 'Accounts created in this range that still exist.' },
    { label: 'Placed an order', value: cohortPlacedOrder, note: 'Reached checkout and created an order, paid or not.' },
    { label: 'Paid for an order', value: cohortPaidOrder, note: 'The order has a payment timestamp.' },
    { label: 'Bought again', value: repeatBuyers, note: 'Two or more paid orders, at any time since.' },
  ]

  return (
    <Shell wide>
      <PageHeader
        title="Business metrics"
        description={`Every figure is computed from RORO's own records at the moment this page was requested — there are no stored dashboard numbers to go stale. Showing ${METRIC_RANGE_LABELS[range].toLowerCase()}.`}
      />
      <SectionNav items={adminNav()} current="metrics" />
      <MetricRangeTabs path="/admin/metrics" params={{}} range={range} />

      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Visits"
          value={count(traffic.pageViews)}
          hint="Pages served to people, bots excluded"
        />
        <Stat
          label="Unique visitors"
          value={count(traffic.visitors)}
          hint="Distinct pseudonymised visitors — no cookie, no third party"
        />
        <Stat
          label="Bounce rate"
          value={
            traffic.visitors > 0 ? `${Math.round(traffic.bounceRate * 100)}%` : '—'
          }
          hint={
            traffic.visitors > 0
              ? 'Share of visitor-days that saw exactly one page'
              : 'No traffic in this range'
          }
        />
        <Stat
          label="Signed-in views"
          value={
            traffic.pageViews > 0
              ? `${Math.round((traffic.signedInViews / traffic.pageViews) * 100)}%`
              : '—'
          }
          hint="Share of views from people with an account"
        />
      </div>

      <div className="mb-6 grid gap-3 lg:grid-cols-2">
        <Panel title="Most visited pages" description="Where attention actually goes.">
          {traffic.topPaths.length > 0 ? (
            <ul className="flex flex-col gap-1.5 text-sm">
              {traffic.topPaths.map((row) => (
                <li key={row.path} className="flex items-baseline justify-between gap-3">
                  <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                    {row.path}
                  </span>
                  <span className="shrink-0 tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {count(row.views)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No page views recorded in this range yet.
            </p>
          )}
        </Panel>

        <Panel
          title="Where visitors come from"
          description="Referrer host only — never the full URL, which can carry someone's search terms."
        >
          {traffic.topReferrers.length > 0 ? (
            <ul className="flex flex-col gap-1.5 text-sm">
              {traffic.topReferrers.map((row) => (
                <li key={row.host} className="flex items-baseline justify-between gap-3">
                  <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                    {row.host}
                  </span>
                  <span className="shrink-0 tabular-nums" style={{ color: 'var(--text-primary)' }}>
                    {count(row.views)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              Nothing yet. Traffic arriving without a referrer — typed, bookmarked
              or from an app — does not appear here at all.
            </p>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="GMV"
          value={formatMoney(gmvMinor, primaryCurrency)}
          hint={`Gross value of ${count(primaryOrders)} paid order(s) in ${primaryCurrency}`}
        />
        <Stat
          label="Net platform revenue"
          value={formatMoney(feeMinor, primaryCurrency)}
          hint="Platform fee recorded on those orders"
        />
        <Stat
          label="Effective take rate"
          value={gmvMinor > 0 ? percent(feeMinor, gmvMinor) : '—'}
          hint={gmvMinor > 0 ? 'Platform fee ÷ GMV' : 'No GMV in this range'}
        />
        <Stat
          label="Average order value"
          value={primaryOrders > 0 ? formatMoney(Math.round(gmvMinor / primaryOrders), primaryCurrency) : '—'}
          hint={primaryOrders > 0 ? 'GMV ÷ paid orders' : 'No paid orders in this range'}
        />
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Paid orders" value={count(totalOrders)} hint="All currencies" />
        <Stat label="Licences issued" value={count(licencesIssued)} hint="Issued in this range" />
        <Stat
          label="Active producers"
          value={count(activeProducerIds.size)}
          hint="Sold a line item or uploaded a track in this range"
        />
        <Stat label="New signups" value={count(cohortSize)} hint="Accounts created in this range" />
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <ChartFigure
          title={`GMV per day (${primaryCurrency})`}
          summary={`Gross merchandise value of orders paid in ${rangePhrase}, bucketed by the UTC day the order was paid. Total ${formatMoney(gmvMinor, primaryCurrency)} across ${count(primaryOrders)} order(s).${orderSeriesTruncated ? ` Only the first ${count(SERIES_ROW_CAP)} orders are plotted.` : ''}`}
          chart={
            <TimeSeriesChart
              data={gmvSeries}
              ariaLabel={`Gross merchandise value per day in ${primaryCurrency} over ${rangePhrase}`}
              kind="money"
              currency={primaryCurrency}
              seriesName="GMV"
            />
          }
          valueHeader={`GMV (${primaryCurrency})`}
          rows={gmvSeries.map((point) => ({
            label: point.label,
            value: formatMoney(point.value, primaryCurrency),
          }))}
          emptyMessage="No order was paid in this range, so there is nothing to plot."
        />

        <ChartFigure
          title="Signups per day"
          summary={`Accounts created in ${rangePhrase}, bucketed by the UTC day of creation. Total ${count(cohortSize)}.${signupSeriesTruncated ? ` Only the first ${count(SERIES_ROW_CAP)} accounts are plotted.` : ''}`}
          chart={
            <TimeSeriesChart
              data={signupSeries}
              ariaLabel={`New accounts per day over ${rangePhrase}`}
              kind="count"
              seriesName="Signups"
            />
          }
          valueHeader="Accounts"
          rows={signupSeries.map((point) => ({ label: point.label, value: count(point.value) }))}
          emptyMessage="No account was created in this range, so there is nothing to plot."
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Panel
          title="Signup → first purchase"
          description="A cohort, not a rate over time: the accounts created in this range, followed forward."
        >
          {cohortSize === 0 ? (
            <NothingHere>
              No account was created in {rangePhrase}, so there is no cohort to follow. The funnel is
              left empty rather than borrowed from a wider range.
            </NothingHere>
          ) : (
            <ScrollTable
              caption="Signup to first purchase funnel"
              minWidth="34rem"
              columns={['Step', 'Accounts', 'Of signups', 'What it counts']}
            >
              {funnelSteps.map((step) => (
                <Row key={step.label}>
                  <RowHeader>{step.label}</RowHeader>
                  <Cell numeric>{count(step.value)}</Cell>
                  <Cell numeric>{rate(step.value, cohortSize)}</Cell>
                  <Cell>{step.note}</Cell>
                </Row>
              ))}
            </ScrollTable>
          )}
          <PrivacyNote>
            The funnel starts at signup on purpose. RORO records no anonymous visitor identity that
            survives account creation — the analytics event table carries an optional user id and no
            visitor key at all — so a visitors → signups rate cannot be computed from this database.
            It is left out rather than estimated, because an invented conversion number is worse
            than a missing one.
          </PrivacyNote>
        </Panel>

        <div className="grid gap-4">
          <Panel title="Quality signals" description="Both rates use the same denominator: orders paid in this range.">
            <dl>
              <DefinitionRow label="Refund rate">
                {rate(refundedOrders, totalOrders)}{' '}
                <span style={{ color: 'var(--text-muted)' }}>
                  ({count(refundedOrders)} of {count(totalOrders)})
                </span>
              </DefinitionRow>
              <DefinitionRow label="Value refunded">
                <Price amountMinor={refundedMinor} currency={primaryCurrency} freeLabel={null} size="sm" />
              </DefinitionRow>
              <DefinitionRow label="Dispute rate">
                {rate(disputedOrders, totalOrders)}{' '}
                <span style={{ color: 'var(--text-muted)' }}>
                  ({count(disputedOrders)} of {count(totalOrders)})
                </span>
              </DefinitionRow>
            </dl>
            <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              An order counts as disputed if any dispute has ever been raised against it, open or
              closed — a dispute that was resolved still happened. Refunded value is the sum of
              amounts recorded on the payments themselves, not a percentage of GMV.
            </p>
          </Panel>

          <Panel title="New accounts by role" description="Role at the time this page was read, for accounts created in this range.">
            {signupsByRole.length === 0 ? (
              <NothingHere>No account was created in {rangePhrase}.</NothingHere>
            ) : (
              <dl>
                {signupsByRole
                  .slice()
                  .sort((a, b) => b._count._all - a._count._all)
                  .map((row) => (
                    <DefinitionRow key={row.role} label={row.role.toLowerCase()}>
                      {count(row._count._all)}
                    </DefinitionRow>
                  ))}
              </dl>
            )}
            <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              Role is mutable, so this is the split as it stands now, not the split chosen at
              signup. RORO keeps no history of role changes, so the signup-time split is not
              recoverable and is not guessed at here.
            </p>
          </Panel>
        </div>
      </div>

      <div className="mt-4">
        <Panel
          title="Money by currency"
          description="Totals are never converted or summed across currencies."
        >
          {currencies.length === 0 ? (
            <NothingHere>No order was paid in {rangePhrase}.</NothingHere>
          ) : (
            <ScrollTable
              caption="Paid orders by currency"
              minWidth="42rem"
              columns={['Currency', 'Paid orders', 'GMV', 'Platform fee', 'Take rate', 'Average order']}
            >
              {currencies.map((row) => {
                const gross = row._sum.totalMinor ?? 0
                const fee = row._sum.platformFeeMinor ?? 0
                const currency: Currency = isCurrency(row.currency) ? row.currency : 'EUR'
                return (
                  <Row key={row.currency}>
                    <RowHeader>{row.currency}</RowHeader>
                    <Cell numeric>{count(row._count._all)}</Cell>
                    <Cell numeric>{formatMoney(gross, currency)}</Cell>
                    <Cell numeric>{formatMoney(fee, currency)}</Cell>
                    <Cell numeric>{gross > 0 ? percent(fee, gross) : '—'}</Cell>
                    <Cell numeric>
                      {row._count._all > 0
                        ? formatMoney(Math.round(gross / row._count._all), currency)
                        : '—'}
                    </Cell>
                  </Row>
                )
              })}
            </ScrollTable>
          )}
          <PrivacyNote>
            Aggregates only. No buyer, no billing address, no VAT id and no order contents appear on
            this page; per-order detail lives behind the order screens, where access is logged.
          </PrivacyNote>
        </Panel>
      </div>
    </Shell>
  )
}
