import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { formatMoney, formatMoneyCompact, type Currency } from '@/lib/money'

export type PriceSize = 'sm' | 'md' | 'lg' | 'xl'
export type PriceTone = 'default' | 'accent' | 'muted'

export interface PriceProps {
  /** Integer minor units — cents, not euros. */
  amountMinor: number
  currency?: Currency
  locale?: string
  /** Drops trailing zero decimals: "€39" rather than "€39.00". */
  compact?: boolean
  size?: PriceSize
  tone?: PriceTone
  /** Struck-through original, for a discounted price. Also in minor units. */
  originalMinor?: number
  /** Trailing qualifier such as "/ month" or "excl. VAT". */
  suffix?: ReactNode
  /** Shown instead of a formatted zero. Pass null to format 0 as money. */
  freeLabel?: string | null
  className?: string
}

const SIZE_CLASSES: Record<PriceSize, string> = {
  sm: 'text-sm',
  md: 'text-base',
  lg: 'text-xl',
  xl: 'text-3xl',
}

const TONE_COLORS: Record<PriceTone, string> = {
  default: 'var(--text-primary)',
  accent: 'var(--accent)',
  muted: 'var(--text-secondary)',
}

export function Price({
  amountMinor,
  currency = 'EUR',
  locale = 'en-DE',
  compact = false,
  size = 'md',
  tone = 'default',
  originalMinor,
  suffix,
  freeLabel = 'Free',
  className,
}: PriceProps) {
  // Minor units are integers by definition; a fractional cent here means a
  // rounding bug upstream, and formatting it would hide that.
  const minor = Math.round(amountMinor)
  const format = compact ? formatMoneyCompact : formatMoney
  const formatted = minor === 0 && freeLabel !== null ? freeLabel : format(minor, currency, locale)
  const discounted = originalMinor !== undefined && Math.round(originalMinor) > minor

  return (
    <span
      className={cn('inline-flex items-baseline gap-1.5 tabular-nums', SIZE_CLASSES[size], className)}
      style={{ color: TONE_COLORS[tone] }}
    >
      {discounted ? (
        <span className="line-through" style={{ color: 'var(--text-muted)', fontSize: '0.8em' }}>
          <span className="visually-hidden">Was </span>
          {format(Math.round(originalMinor!), currency, locale)}
        </span>
      ) : null}
      <span className="font-semibold">
        {discounted ? <span className="visually-hidden">Now </span> : null}
        {formatted}
      </span>
      {suffix ? (
        <span className="font-normal" style={{ color: 'var(--text-muted)', fontSize: '0.8em' }}>
          {suffix}
        </span>
      ) : null}
    </span>
  )
}
