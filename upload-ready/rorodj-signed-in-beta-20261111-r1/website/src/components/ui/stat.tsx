import type { ReactNode } from 'react'
import { Minus, TrendingDown, TrendingUp } from 'lucide-react'
import { cn } from '@/lib/cn'

export type StatDirection = 'up' | 'down' | 'flat'
export type StatDeltaTone = 'positive' | 'negative' | 'neutral'

export interface StatDelta {
  /** Pre-formatted, e.g. "+12.4%" or "-3 plays". */
  value: string
  direction: StatDirection
  /** Period the change is measured over, e.g. "vs. last 30 days". */
  period?: string
  /**
   * Colour override. Up is not always good — rising refund rate is bad — so the
   * arrow shows direction and the tone shows whether that is welcome.
   */
  tone?: StatDeltaTone
}

export interface StatProps {
  label: string
  value: ReactNode
  delta?: StatDelta
  /** Small clarifying line under the value. */
  hint?: string
  icon?: ReactNode
  /** Renders without the card chrome, for use inside an existing surface. */
  flat?: boolean
  className?: string
}

const DIRECTION_ICONS: Record<StatDirection, typeof TrendingUp> = {
  up: TrendingUp,
  down: TrendingDown,
  flat: Minus,
}

const TONE_COLORS: Record<StatDeltaTone, string> = {
  positive: 'var(--color-success-500)',
  negative: 'var(--color-danger-500)',
  neutral: 'var(--text-muted)',
}

function defaultTone(direction: StatDirection): StatDeltaTone {
  if (direction === 'up') return 'positive'
  if (direction === 'down') return 'negative'
  return 'neutral'
}

export function Stat({ label, value, delta, hint, icon, flat = false, className }: StatProps) {
  const DeltaIcon = delta ? DIRECTION_ICONS[delta.direction] : null
  const deltaColor = delta ? TONE_COLORS[delta.tone ?? defaultTone(delta.direction)] : undefined

  return (
    <div
      className={cn(
        'flex flex-col gap-1 rounded-[var(--radius-card)] p-4',
        !flat && 'border shadow-[var(--shadow-card)]',
        className,
      )}
      style={
        flat
          ? undefined
          : { backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border-subtle)' }
      }
    >
      <div className="flex items-center gap-2">
        {icon ? (
          <span aria-hidden="true" className="shrink-0" style={{ color: 'var(--text-muted)' }}>
            {icon}
          </span>
        ) : null}
        <span
          className="text-xs font-medium tracking-wide uppercase"
          style={{ color: 'var(--text-secondary)' }}
        >
          {label}
        </span>
      </div>

      <span
        className="text-2xl leading-tight font-semibold tabular-nums"
        style={{ color: 'var(--text-primary)' }}
      >
        {value}
      </span>

      {delta ? (
        <span className="flex items-center gap-1 text-xs" style={{ color: deltaColor }}>
          {DeltaIcon ? <DeltaIcon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
          <span className="font-medium tabular-nums">{delta.value}</span>
          {delta.period ? (
            <span style={{ color: 'var(--text-muted)' }}>{delta.period}</span>
          ) : null}
        </span>
      ) : null}

      {hint ? (
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {hint}
        </span>
      ) : null}
    </div>
  )
}
