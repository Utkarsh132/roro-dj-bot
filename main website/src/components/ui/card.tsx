import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '@/lib/cn'

export type CardPadding = 'none' | 'sm' | 'md' | 'lg'

const PADDING_CLASSES: Record<CardPadding, string> = {
  none: '',
  sm: 'p-3',
  md: 'p-4 sm:p-5',
  lg: 'p-5 sm:p-7',
}

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  padding?: CardPadding
  /** Drops the shadow and border for cards nested inside another surface. */
  flat?: boolean
  /** Adds hover feedback. Only set this when the whole card is a link/button. */
  interactive?: boolean
  as?: 'div' | 'article' | 'section' | 'li'
}

export function Card({
  padding = 'md',
  flat = false,
  interactive = false,
  as: Tag = 'div',
  className,
  children,
  ...props
}: CardProps) {
  return (
    <Tag
      {...(props as React.HTMLAttributes<HTMLElement>)}
      className={cn(
        'rounded-[var(--radius-card)] bg-[var(--surface-raised)]',
        !flat && 'border border-[var(--border-subtle)] shadow-[var(--shadow-card)]',
        interactive &&
          'transition-colors hover:border-[var(--border-strong)] focus-within:border-[var(--border-strong)]',
        PADDING_CLASSES[padding],
        className,
      )}
    >
      {children}
    </Tag>
  )
}

export function CardHeader({
  title,
  description,
  action,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          {title}
        </h3>
        {description ? (
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  )
}

export function CardBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('min-w-0', className)}>{children}</div>
}

export function CardFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn('flex flex-wrap items-center gap-2 border-t pt-3', className)}
      style={{ borderColor: 'var(--border-subtle)' }}
    >
      {children}
    </div>
  )
}
