import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export type BadgeTone = 'neutral' | 'accent' | 'secondary' | 'success' | 'warning' | 'danger'
export type BadgeSize = 'sm' | 'md'

/**
 * Badges render exactly the label and tone they are given.
 *
 * They deliberately do not derive meaning from their content: a badge never
 * decides that something is "verified", "official" or "trusted". A caller that
 * wants such a claim must hold the evidence and pass the label itself.
 */
export interface BadgeProps {
  label: string
  tone?: BadgeTone
  size?: BadgeSize
  icon?: ReactNode
  className?: string
  /** Set when the badge repeats information already read out nearby. */
  decorative?: boolean
}

const TONE_STYLES: Record<BadgeTone, { backgroundColor: string; color: string; borderColor: string }> =
  {
    neutral: {
      backgroundColor: 'var(--surface-inset)',
      color: 'var(--text-secondary)',
      borderColor: 'var(--border-subtle)',
    },
    accent: {
      backgroundColor: 'var(--accent-soft)',
      color: 'var(--accent)',
      borderColor: 'transparent',
    },
    secondary: {
      backgroundColor: 'var(--secondary-soft)',
      color: 'var(--secondary)',
      borderColor: 'transparent',
    },
    success: {
      backgroundColor: 'color-mix(in oklab, var(--color-success-500) 14%, transparent)',
      color: 'var(--color-success-600)',
      borderColor: 'transparent',
    },
    warning: {
      backgroundColor: 'color-mix(in oklab, var(--color-warning-500) 16%, transparent)',
      color: 'var(--color-warning-500)',
      borderColor: 'transparent',
    },
    danger: {
      backgroundColor: 'color-mix(in oklab, var(--color-danger-500) 14%, transparent)',
      color: 'var(--color-danger-500)',
      borderColor: 'transparent',
    },
  }

const SIZE_CLASSES: Record<BadgeSize, string> = {
  sm: 'h-5 px-2 text-[0.6875rem] gap-1',
  md: 'h-6 px-2.5 text-xs gap-1.5',
}

export function Badge({
  label,
  tone = 'neutral',
  size = 'sm',
  icon,
  className,
  decorative = false,
}: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center rounded-[var(--radius-pill)] border font-medium',
        SIZE_CLASSES[size],
        className,
      )}
      style={TONE_STYLES[tone]}
      aria-hidden={decorative || undefined}
    >
      {icon ? <span aria-hidden="true" className="inline-flex shrink-0">{icon}</span> : null}
      <span className="truncate">{label}</span>
    </span>
  )
}
