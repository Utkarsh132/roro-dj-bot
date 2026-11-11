import type { ReactNode } from 'react'
import { Lock } from 'lucide-react'
import { cn } from '@/lib/cn'

export type UnavailableVariant = 'block' | 'inline'

export interface UnavailableProps {
  /**
   * Names the control being suppressed, e.g. "Download stems". Required, and
   * repeated in the accessible text, because the wrapped control is removed
   * from the accessibility tree along with its own label.
   */
  label: string
  /** Plain language: why it is off, and what the user can do meanwhile. */
  reason: string
  /** The control(s) that would do the work once the backend exists. */
  children?: ReactNode
  variant?: UnavailableVariant
  className?: string
}

/**
 * RORO never ships a button that looks functional but does nothing.
 *
 * When a screen is built ahead of its backend, its controls go inside this
 * wrapper. `inert` is used rather than a `disabled` prop because it works on
 * anything — links, whole toolbars, third-party widgets — and genuinely blocks
 * clicks, focus and Enter, not just the visual affordance. The trade-off is
 * that `inert` also hides the subtree from screen readers, which is why the
 * explanation lives outside it and names the control explicitly.
 */
export function Unavailable({
  label,
  reason,
  children,
  variant = 'block',
  className,
}: UnavailableProps) {
  const explanation = (
    <div className="flex min-w-0 items-start gap-2">
      <Lock
        aria-hidden="true"
        className="mt-0.5 size-3.5 shrink-0"
        style={{ color: 'var(--text-muted)' }}
      />
      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
          {label} is not available yet.
        </span>{' '}
        {reason}
      </p>
    </div>
  )

  if (variant === 'inline') {
    return (
      <span className={cn('inline-flex flex-col gap-1.5', className)}>
        {children ? (
          <span inert className="inline-flex opacity-50 grayscale">
            {children}
          </span>
        ) : null}
        {explanation}
      </span>
    )
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-3 rounded-[var(--radius-card)] border border-dashed p-4',
        className,
      )}
      style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--surface-sunken)' }}
    >
      {explanation}
      {children ? (
        <div inert className="flex flex-wrap items-center gap-2 opacity-50 grayscale">
          {children}
        </div>
      ) : null}
    </div>
  )
}
