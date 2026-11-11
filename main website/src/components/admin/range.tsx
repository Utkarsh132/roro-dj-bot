import { Chip, hrefWith } from '@/components/dashboard/shell'

/**
 * The time range used by the business metrics and finance screens.
 *
 * Deliberately not `RangeKey` from the dashboard shell: that set includes
 * "today", which is meaningless for a marketplace health view where a single
 * quiet day says nothing, and its default of 30 days is not the right landing
 * view for a finance screen. The choice lives in the URL so a view can be
 * pasted into a thread and read by someone else unchanged.
 */

export type MetricRange = '7d' | '30d' | '90d' | 'lifetime'

export const METRIC_RANGES: readonly MetricRange[] = ['7d', '30d', '90d', 'lifetime']

export const METRIC_RANGE_LABELS: Record<MetricRange, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  lifetime: 'Lifetime',
}

/** Short form for prose, e.g. "GMV in the last 30 days". */
export const METRIC_RANGE_PHRASES: Record<MetricRange, string> = {
  '7d': 'the last 7 days',
  '30d': 'the last 30 days',
  '90d': 'the last 90 days',
  lifetime: 'the whole history of the platform',
}

const RANGE_DAYS: Record<MetricRange, number | null> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  lifetime: null,
}

export const DEFAULT_METRIC_RANGE: MetricRange = '90d'

export function parseMetricRange(value: string | string[] | undefined): MetricRange {
  const raw = Array.isArray(value) ? value[0] : value
  return METRIC_RANGES.includes(raw as MetricRange) ? (raw as MetricRange) : DEFAULT_METRIC_RANGE
}

/**
 * The inclusive start of the range, or null for lifetime.
 *
 * `now` is passed in rather than read here so one page renders every figure
 * against the same instant — two panels disagreeing by a few milliseconds is
 * the kind of drift that makes staff distrust a dashboard.
 */
export function metricRangeStart(range: MetricRange, now: Date): Date | null {
  const days = RANGE_DAYS[range]
  return days === null ? null : new Date(now.getTime() - days * 86_400_000)
}

/**
 * A Prisma filter for a nullable timestamp such as `Order.paidAt`, where
 * lifetime still has to exclude rows the event never happened to.
 */
export function nullableSince(start: Date | null): { gte: Date } | { not: null } {
  return start ? { gte: start } : { not: null }
}

/**
 * A Prisma filter for a non-null timestamp such as `Licence.issuedAt`. Lifetime
 * is the absence of a filter, not `{ not: null }` — the column cannot be null,
 * so asking for that would be noise Prisma rightly rejects.
 */
export function since(start: Date | null): { gte: Date } | undefined {
  return start ? { gte: start } : undefined
}

export function MetricRangeTabs({
  path,
  params,
  range,
}: {
  path: string
  params: Record<string, string | undefined>
  range: MetricRange
}) {
  return (
    <nav aria-label="Time range" className="scroll-x mb-6 flex gap-2 pb-1">
      {METRIC_RANGES.map((key) => (
        <Chip
          key={key}
          href={hrefWith(path, params, {
            range: key === DEFAULT_METRIC_RANGE ? undefined : key,
          })}
          active={range === key}
        >
          {METRIC_RANGE_LABELS[key]}
        </Chip>
      ))}
    </nav>
  )
}
