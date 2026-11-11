import type { ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/cn'

export type ErrorStateVariant = 'block' | 'inline'

export interface ErrorStateProps {
  title?: string
  description?: string
  /**
   * Technical detail (a request id, a parser message). Shown in monospace and
   * kept separate from `description` so the human-readable sentence is never
   * replaced by a stack trace.
   */
  detail?: string
  action?: ReactNode
  variant?: ErrorStateVariant
  className?: string
}

export function ErrorState({
  title = 'Something went wrong',
  description = 'The page could not load. Try again in a moment.',
  detail,
  action,
  variant = 'block',
  className,
}: ErrorStateProps) {
  return (
    <div
      // role="alert" so a failure that appears after load is announced without
      // the user having to go looking for it.
      role="alert"
      className={cn(
        'flex gap-3 rounded-[var(--radius-card)] border',
        variant === 'block' ? 'flex-col items-center p-6 text-center' : 'items-start p-4',
        className,
      )}
      style={{
        borderColor: 'color-mix(in oklab, var(--color-danger-500) 35%, transparent)',
        backgroundColor: 'color-mix(in oklab, var(--color-danger-500) 8%, transparent)',
      }}
    >
      <TriangleAlert
        aria-hidden="true"
        className={cn('shrink-0', variant === 'block' ? 'size-6' : 'mt-0.5 size-4')}
        style={{ color: 'var(--color-danger-500)' }}
      />

      <div className={cn('min-w-0', variant === 'block' && 'flex flex-col items-center gap-1')}>
        <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          {title}
        </p>
        {description ? (
          <p className="max-w-prose text-sm text-balance" style={{ color: 'var(--text-secondary)' }}>
            {description}
          </p>
        ) : null}
        {detail ? (
          <p
            className="mt-1 max-w-full truncate font-mono text-xs"
            style={{ color: 'var(--text-muted)' }}
          >
            {detail}
          </p>
        ) : null}
        {action ? <div className="mt-3">{action}</div> : null}
      </div>
    </div>
  )
}
