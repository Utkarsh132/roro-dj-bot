import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export type EmptyStateSize = 'sm' | 'md'

export interface EmptyStateProps {
  title: string
  description?: string
  /** A lucide icon element. Rendered decoratively — the title carries meaning. */
  icon?: ReactNode
  action?: ReactNode
  /** Secondary affordance, e.g. a "learn more" link. */
  secondaryAction?: ReactNode
  size?: EmptyStateSize
  className?: string
}

export function EmptyState({
  title,
  description,
  icon,
  action,
  secondaryAction,
  size = 'md',
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        size === 'sm' ? 'gap-2 px-4 py-8' : 'gap-3 px-6 py-14',
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className={cn(
            'inline-flex items-center justify-center rounded-full',
            size === 'sm' ? 'size-9' : 'size-12',
          )}
          style={{ backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }}
        >
          {icon}
        </span>
      ) : null}

      {/* h2, not h3. This is usually the first heading after a page's h1 —
          /events, /beats and /services all render it directly under theirs —
          and jumping h1 → h3 breaks the outline a screen-reader user navigates
          by, which is the only navigation some people have on a page that is
          otherwise empty. h2 after h1 is correct, and h2 beside a section's own
          h2 is a sibling rather than a violation, so this is right in both
          places it appears. */}
      <h2
        className={cn('font-semibold', size === 'sm' ? 'text-sm' : 'text-base')}
        style={{ color: 'var(--text-primary)' }}
      >
        {title}
      </h2>

      {description ? (
        <p
          className={cn('max-w-prose text-balance', size === 'sm' ? 'text-xs' : 'text-sm')}
          style={{ color: 'var(--text-secondary)' }}
        >
          {description}
        </p>
      ) : null}

      {action || secondaryAction ? (
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          {action}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  )
}
