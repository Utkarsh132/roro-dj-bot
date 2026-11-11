import type { ReactNode } from 'react'
import type { SeriesPoint } from './charts'

/**
 * Server-side wrapper around a chart.
 *
 * A chart is a graphic, so it gets a name, a sentence of plain text that states
 * what it shows, and the same numbers as a table. The table is the fallback for
 * screen readers, for printing, and for anyone who simply wants to read the
 * figures rather than estimate them off an axis.
 */
export function ChartFigure({
  title,
  summary,
  chart,
  valueHeader,
  rows,
  emptyMessage,
}: {
  title: string
  summary: string
  chart: ReactNode
  valueHeader: string
  rows: Array<{ label: string; value: string }>
  emptyMessage: string
}) {
  const hasData = rows.length > 0

  return (
    <figure
      className="m-0 rounded-[var(--radius-card)] border p-4 sm:p-5"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <figcaption className="mb-3">
        <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          {title}
        </h2>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
          {hasData ? summary : emptyMessage}
        </p>
      </figcaption>

      {hasData ? (
        <>
          {chart}
          <details className="mt-3">
            <summary className="cursor-pointer text-xs" style={{ color: 'var(--accent)' }}>
              Show the data behind this chart
            </summary>
            <div className="scroll-x mt-2 max-h-72 overflow-y-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <caption className="visually-hidden">{title}</caption>
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th scope="col" className="py-1 pr-4 font-medium">
                      Period
                    </th>
                    <th scope="col" className="py-1 font-medium">
                      {valueHeader}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.label} style={{ color: 'var(--text-secondary)' }}>
                      <th scope="row" className="py-1 pr-4 font-normal">
                        {row.label}
                      </th>
                      <td className="py-1">{row.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      ) : (
        <p
          className="rounded-[var(--radius-control)] border border-dashed px-3 py-8 text-center text-sm"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
        >
          Nothing to plot for this range.
        </p>
      )}
    </figure>
  )
}

const DAY_MS = 86_400_000

export function formatDayLabel(day: Date): string {
  return day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/**
 * Turn sparse daily rollup rows into a continuous series.
 *
 * `getDailySeries` omits days with no activity. Days between two rollups are
 * filled with zero — a rollup exists on either side, so the gap genuinely means
 * "nothing happened", not "not yet aggregated". Nothing is extrapolated beyond
 * the first and last row that actually exist.
 */
export function toSeries(
  rows: Array<{ day: Date; value: number; valueMinor: number }>,
  field: 'value' | 'valueMinor',
): SeriesPoint[] {
  if (rows.length === 0) return []

  const byDay = new Map<number, number>()
  for (const row of rows) {
    const key = Date.UTC(row.day.getUTCFullYear(), row.day.getUTCMonth(), row.day.getUTCDate())
    byDay.set(key, (byDay.get(key) ?? 0) + row[field])
  }

  const keys = [...byDay.keys()].sort((a, b) => a - b)
  const firstKey = keys[0]
  const lastKey = keys[keys.length - 1]
  if (firstKey === undefined || lastKey === undefined) return []

  // A very long lifetime range would produce thousands of points; cap the fill
  // so the chart stays legible and the payload stays small.
  const span = Math.round((lastKey - firstKey) / DAY_MS) + 1
  if (span > 400) {
    return keys.map((key) => ({ label: formatDayLabel(new Date(key)), value: byDay.get(key) ?? 0 }))
  }

  const out: SeriesPoint[] = []
  for (let key = firstKey; key <= lastKey; key += DAY_MS) {
    out.push({ label: formatDayLabel(new Date(key)), value: byDay.get(key) ?? 0 })
  }
  return out
}

export function sumSeries(points: SeriesPoint[]): number {
  return points.reduce((total, point) => total + point.value, 0)
}
