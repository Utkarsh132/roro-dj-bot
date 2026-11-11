import Link from 'next/link'
import type { Metadata } from 'next'
import { canSell, getCurrentUser } from '@/lib/auth'
import { formatMoney, isCurrency, type Currency } from '@/lib/money'
import {
  getDailySeries,
  getProducerAnalytics,
  revenueMetric,
  type AnalyticsRange,
  type DailyStatMetric,
} from '@/server/services/analytics-service'
import { EmptyState, Price, Stat } from '@/components/ui'
import { CategoryBarChart, TimeSeriesChart } from '@/components/dashboard/charts'
import { ChartFigure, sumSeries, toSeries } from '@/components/dashboard/chart-figure'
import {
  AccessNotice,
  PageHeader,
  Panel,
  RangeTabs,
  RANGE_LABELS,
  SectionNav,
  Shell,
  hrefWith,
  parseRange,
} from '@/components/dashboard/shell'
import { OnboardingChecklist } from '@/components/dashboard/onboarding-checklist'
import { getOnboarding } from '@/server/services/onboarding-service'

export const metadata: Metadata = {
  title: 'Dashboard',
  description: 'How your catalogue, profile and sales are performing on RORO.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function percent(rate: number | null): string {
  return rate === null ? '—' : `${(rate * 100).toFixed(rate >= 0.1 ? 0 : 1)}%`
}

function count(value: number): string {
  return value.toLocaleString('en-GB')
}

/**
 * Daily rollup rows for one measure.
 *
 * A single path through `getDailySeries`, which both authorizes the read and
 * owns the canonical metric names. An earlier version fell back to reading
 * `DailyStat` directly under legacy keys when this came back empty; that hid a
 * real seed/service mismatch instead of surfacing it, so an empty series is now
 * allowed to mean exactly what it says.
 */
async function dailySeries(
  actor: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>,
  producerId: string,
  metric: DailyStatMetric,
  range: AnalyticsRange,
): Promise<Array<{ day: Date; value: number; valueMinor: number }>> {
  return getDailySeries(actor, producerId, metric, range)
}

export default async function DashboardPage({ searchParams }: PageProps) {
  const params = await searchParams
  const actor = await getCurrentUser()
  const range = parseRange(params.range)

  if (!actor) {
    return (
      <Shell>
        <PageHeader title="Dashboard" />
        <AccessNotice
          title="Sign in to see your dashboard"
          description="The producer dashboard reads your own plays, followers, enquiries and sales. It is only available on a signed-in account."
          primaryHref="/signin"
          primaryLabel="Sign in"
          secondaryHref="/beats"
          secondaryLabel="Browse beats instead"
        />
      </Shell>
    )
  }

  if (!canSell(actor)) {
    return (
      <Shell>
        <PageHeader title="Dashboard" />
        <AccessNotice
          title="This dashboard is for producer accounts"
          description={`You are signed in as ${actor.displayName} (@${actor.handleDisplay}), an artist account. The dashboard reports on a catalogue you sell from — plays of your tracks, enquiries you receive and licences you issue — so there is nothing here to show until your account can sell. Switch your account to a producer account to open it.`}
          primaryHref="/app/orders?view=purchases"
          primaryLabel="See your purchases"
          secondaryHref="/beats"
          secondaryLabel="Browse beats"
        />
      </Shell>
    )
  }

  const [analytics, onboarding] = await Promise.all([
    getProducerAnalytics(actor, actor.id, range as AnalyticsRange),
    getOnboarding(actor),
  ])

  // Revenue is stored one metric per currency; the chart follows the currency
  // the producer actually earns most in rather than assuming euros.
  const primaryRevenue = [...analytics.revenue].sort((a, b) => b.grossMinor - a.grossMinor)[0]
  const currency: Currency =
    primaryRevenue && isCurrency(primaryRevenue.currency) ? primaryRevenue.currency : 'EUR'

  const [revenueRows, playRows] = await Promise.all([
    dailySeries(actor, actor.id, revenueMetric(currency), range as AnalyticsRange),
    dailySeries(actor, actor.id, 'TRACK_PLAYS', range as AnalyticsRange),
  ])

  const revenueSeries = toSeries(revenueRows, 'valueMinor')
  const playSeries = toSeries(playRows, 'value')
  const trackSeries = analytics.topTracks
    .slice(0, 8)
    .map((track) => ({ label: track.title, value: track.plays }))

  const rangeLabel = RANGE_LABELS[range].toLowerCase()
  const nav = [
    { id: 'overview', label: 'Overview', href: hrefWith('/app/dashboard', { range: range === '30d' ? undefined : range }) },
    { id: 'sales', label: 'Sales', href: hrefWith('/app/dashboard/sales', { range: range === '30d' ? undefined : range }) },
    { id: 'orders', label: 'Orders', href: '/app/orders' },
  ]

  return (
    <Shell wide>
      <PageHeader
        title="Dashboard"
        description={`Everything below is read from your account for ${rangeLabel}. A zero is a real zero for this range, not a placeholder.`}
      />
      <SectionNav items={nav} current="overview" />

      {/* Above the analytics on purpose. A dashboard of zeroes is discouraging
          for a new account; the checklist explains why they are zero and what
          turns them into something. It removes itself once complete. */}
      {onboarding.complete ? null : (
        <div className="mb-6">
          <OnboardingChecklist state={onboarding} />
        </div>
      )}

      <RangeTabs path="/app/dashboard" params={{}} range={range} />

      <h2 className="visually-hidden">Audience</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        <Stat label="Profile views" value={count(analytics.profileViews)} hint="Distinct visits to your profile" />
        <Stat label="Track plays" value={count(analytics.trackPlays)} hint="Eligible plays only" />
        <Stat label="Unique listeners" value={count(analytics.uniqueListeners)} />
        <Stat label="Saves" value={count(analytics.trackSaves)} />
        <Stat label="Followers gained" value={count(analytics.followersGained)} />
        <Stat label="Messages received" value={count(analytics.messagesReceived)} hint="Counts only — no message content" />
        <Stat label="Enquiries" value={count(analytics.enquiries)} hint="Conversations someone started with you" />
        <Stat label="Project requests" value={count(analytics.projectRequests)} />
        <Stat
          label="Enquiry to project"
          value={percent(analytics.enquiryToProjectRate)}
          hint={
            analytics.enquiryToProjectRate === null
              ? 'No enquiries in this range, so there is no rate to report'
              : `${count(analytics.projectRequests)} project request${analytics.projectRequests === 1 ? '' : 's'} against ${count(analytics.enquiries)} enquir${analytics.enquiries === 1 ? 'y' : 'ies'}`
          }
        />
        <Stat label="Licences sold" value={count(analytics.licencesSold)} />
        <Stat label="Customers" value={count(analytics.uniqueCustomers)} hint="Distinct buyers who paid" />
        <Stat
          label="Repeat customers"
          value={count(analytics.repeatCustomers)}
          hint="Buyers with more than one paid order"
        />
      </div>

      <h2 className="visually-hidden">Revenue</h2>
      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {analytics.revenue.length === 0 ? (
          <div className="sm:col-span-2 xl:col-span-4">
            <div
              className="rounded-[var(--radius-card)] border"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
            >
              <EmptyState
                size="sm"
                title="No revenue in this range"
                description={`No paid order items were recorded against your account for ${rangeLabel}. Widen the range, or check the sales view for older orders.`}
                action={
                  <Link href="/app/dashboard/sales?range=lifetime" className="text-sm underline" style={{ color: 'var(--accent)' }}>
                    See lifetime sales
                  </Link>
                }
              />
            </div>
          </div>
        ) : (
          analytics.revenue.map((revenue) => {
            const revenueCurrency: Currency = isCurrency(revenue.currency) ? revenue.currency : 'EUR'
            return [
              <Stat
                key={`${revenue.currency}-gross`}
                label={`Gross revenue (${revenue.currency})`}
                value={<Price amountMinor={revenue.grossMinor} currency={revenueCurrency} size="lg" freeLabel={null} />}
                hint={`${count(revenue.orderItems)} paid line items`}
              />,
              <Stat
                key={`${revenue.currency}-net`}
                label={`Your net (${revenue.currency})`}
                value={<Price amountMinor={revenue.netMinor} currency={revenueCurrency} size="lg" freeLabel={null} />}
                hint="After the platform fee recorded on each line"
              />,
              <Stat
                key={`${revenue.currency}-aov`}
                label={`Average order value (${revenue.currency})`}
                value={<Price amountMinor={revenue.averageOrderValueMinor} currency={revenueCurrency} size="lg" freeLabel={null} />}
                hint="Gross divided by paid line items"
              />,
              <Stat
                key={`${revenue.currency}-fee`}
                label={`Platform fee (${revenue.currency})`}
                value={
                  <Price
                    amountMinor={revenue.grossMinor - revenue.netMinor}
                    currency={revenueCurrency}
                    size="lg"
                    freeLabel={null}
                  />
                }
                hint="Gross minus your net"
              />,
            ]
          })
        )}
      </div>

      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <ChartFigure
          title={`Revenue over time (${currency})`}
          summary={`Daily net revenue across ${revenueSeries.length} day${revenueSeries.length === 1 ? '' : 's'} of rollups, totalling ${formatMoney(sumSeries(revenueSeries), currency)} for ${rangeLabel}.`}
          emptyMessage={`No revenue rollups exist for ${rangeLabel}.`}
          valueHeader={`Net revenue (${currency})`}
          rows={revenueSeries.map((point) => ({
            label: point.label,
            value: formatMoney(point.value, currency),
          }))}
          chart={
            <TimeSeriesChart
              data={revenueSeries}
              ariaLabel={`Line chart of daily net revenue in ${currency} for ${rangeLabel}`}
              kind="money"
              currency={currency}
              seriesName="Net revenue"
            />
          }
        />

        <ChartFigure
          title="Plays over time"
          summary={`${count(sumSeries(playSeries))} eligible plays across ${playSeries.length} day${playSeries.length === 1 ? '' : 's'} of rollups for ${rangeLabel}.`}
          emptyMessage={`No play rollups exist for ${rangeLabel}.`}
          valueHeader="Plays"
          rows={playSeries.map((point) => ({ label: point.label, value: count(point.value) }))}
          chart={
            <TimeSeriesChart
              data={playSeries}
              ariaLabel={`Line chart of daily track plays for ${rangeLabel}`}
              color="var(--secondary)"
              seriesName="Plays"
            />
          }
        />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <ChartFigure
          title="Top tracks by plays"
          summary={`Your ${trackSeries.length} most played track${trackSeries.length === 1 ? '' : 's'} for ${rangeLabel}.`}
          emptyMessage={`No track was played for ${rangeLabel}.`}
          valueHeader="Plays"
          rows={trackSeries.map((point) => ({ label: point.label, value: count(point.value) }))}
          chart={
            <CategoryBarChart
              data={trackSeries}
              ariaLabel={`Bar chart of your most played tracks for ${rangeLabel}`}
              seriesName="Plays"
            />
          }
        />

        <Panel title="Top genres" description={`Plays grouped by the genre on each track, ${rangeLabel}.`}>
          {analytics.topGenres.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No genre had a play in this range.
            </p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th scope="col" className="pb-2 text-xs font-medium">Genre</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Tracks</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Plays</th>
                </tr>
              </thead>
              <tbody>
                {analytics.topGenres.map((genre) => (
                  <tr key={genre.genre} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <th scope="row" className="py-2 font-normal" style={{ color: 'var(--text-primary)' }}>
                      {genre.genre}
                    </th>
                    <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                      {count(genre.tracks)}
                    </td>
                    <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                      {count(genre.plays)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>

      <div className="mt-4">
        <Panel
          title="Top-performing tracks"
          description={`Plays, listeners, saves and licences per track for ${rangeLabel}.`}
        >
          {analytics.topTracks.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
              No track of yours was played in this range.
            </p>
          ) : (
            <div className="scroll-x">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th scope="col" className="pb-2 text-xs font-medium">Track</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Plays</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Listeners</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Saves</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Licences</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.topTracks.map((track) => (
                    <tr key={track.trackId} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <th scope="row" className="py-2 pr-4 font-normal">
                        <Link href={`/beats/${track.slug}`} className="underline" style={{ color: 'var(--text-primary)' }}>
                          {track.title}
                        </Link>
                      </th>
                      <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{count(track.plays)}</td>
                      <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{count(track.uniqueListeners)}</td>
                      <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{count(track.saves)}</td>
                      <td className="py-2 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{count(track.licencesSold)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </Shell>
  )
}
