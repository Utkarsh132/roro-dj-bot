'use client'

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { formatMoney, formatMoneyCompact, type Currency } from '@/lib/money'

/**
 * The only client components in the dashboard.
 *
 * They are deliberately thin: every number arrives as a prop, already read from
 * the database by a server component. Nothing here fetches, derives or fills in
 * a value, so a chart can never show a figure the page's own text does not.
 *
 * Each chart carries `role="img"` and an accessible name; the surrounding
 * `<ChartFigure>` renders the same numbers as a table for anyone who cannot use
 * the graphic.
 */

export interface SeriesPoint {
  /** Short axis label, e.g. "4 Aug". */
  label: string
  /** Counts, or minor units when `kind` is "money". */
  value: number
}

export type ValueKind = 'count' | 'money'

function formatValue(value: number, kind: ValueKind, currency: Currency): string {
  return kind === 'money' ? formatMoney(value, currency) : value.toLocaleString('en-GB')
}

function formatTick(value: number, kind: ValueKind, currency: Currency): string {
  return kind === 'money' ? formatMoneyCompact(value, currency) : value.toLocaleString('en-GB')
}

const AXIS_STYLE = { fontSize: 11, fill: 'var(--text-muted)' } as const

const TOOLTIP_STYLE = {
  backgroundColor: 'var(--surface-overlay)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-control)',
  fontSize: '0.75rem',
  color: 'var(--text-primary)',
} as const

export function TimeSeriesChart({
  data,
  ariaLabel,
  kind = 'count',
  currency = 'EUR',
  color = 'var(--accent)',
  seriesName,
  height = 240,
}: {
  data: SeriesPoint[]
  ariaLabel: string
  kind?: ValueKind
  currency?: Currency
  color?: string
  seriesName: string
  height?: number
}) {
  return (
    <div role="img" aria-label={ariaLabel} style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tick={AXIS_STYLE}
            tickLine={false}
            axisLine={{ stroke: 'var(--border-subtle)' }}
            minTickGap={24}
          />
          <YAxis
            tick={AXIS_STYLE}
            tickLine={false}
            axisLine={false}
            width={64}
            tickFormatter={(value: number) => formatTick(value, kind, currency)}
            allowDecimals={kind === 'money'}
          />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            labelStyle={{ color: 'var(--text-secondary)' }}
            cursor={{ stroke: 'var(--border-strong)' }}
            formatter={(value: unknown) => [formatValue(Number(value ?? 0), kind, currency), seriesName]}
          />
          <Line
            type="monotone"
            dataKey="value"
            name={seriesName}
            stroke={color}
            strokeWidth={2}
            dot={data.length <= 31 ? { r: 2, fill: color, stroke: color } : false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

export function CategoryBarChart({
  data,
  ariaLabel,
  kind = 'count',
  currency = 'EUR',
  seriesName,
  height = 260,
}: {
  data: SeriesPoint[]
  ariaLabel: string
  kind?: ValueKind
  currency?: Currency
  seriesName: string
  height?: number
}) {
  const palette = ['var(--accent)', 'var(--secondary)']

  return (
    <div role="img" aria-label={ariaLabel} style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          layout="vertical"
          margin={{ top: 4, right: 16, bottom: 0, left: 0 }}
          accessibilityLayer
        >
          <CartesianGrid stroke="var(--border-subtle)" strokeDasharray="3 3" horizontal={false} />
          <XAxis
            type="number"
            tick={AXIS_STYLE}
            tickLine={false}
            axisLine={{ stroke: 'var(--border-subtle)' }}
            tickFormatter={(value: number) => formatTick(value, kind, currency)}
          />
          <YAxis
            type="category"
            dataKey="label"
            tick={AXIS_STYLE}
            tickLine={false}
            axisLine={false}
            width={140}
          />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            labelStyle={{ color: 'var(--text-secondary)' }}
            cursor={{ fill: 'var(--surface-sunken)' }}
            formatter={(value: unknown) => [formatValue(Number(value ?? 0), kind, currency), seriesName]}
          />
          <Bar dataKey="value" name={seriesName} radius={[0, 4, 4, 0]} isAnimationActive={false}>
            {data.map((point, index) => (
              <Cell key={point.label} fill={palette[index % palette.length]} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
