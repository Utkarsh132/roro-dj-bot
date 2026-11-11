import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/cn'

export type SpinnerSize = 'xs' | 'sm' | 'md' | 'lg'

const SIZE_CLASSES: Record<SpinnerSize, string> = {
  xs: 'size-3',
  sm: 'size-4',
  md: 'size-5',
  lg: 'size-8',
}

export interface SpinnerProps {
  size?: SpinnerSize
  className?: string
  /**
   * Rendered visually hidden. Keep it descriptive — a spinner with no name is
   * silence to a screen reader.
   */
  label?: string
}

export function Spinner({ size = 'sm', className, label = 'Loading' }: SpinnerProps) {
  return (
    <>
      <Loader2 className={cn('animate-spin', SIZE_CLASSES[size], className)} aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </>
  )
}

/** A centred spinner for panel-sized loading regions. */
export function SpinnerBlock({ label = 'Loading', className }: SpinnerProps) {
  return (
    <div
      role="status"
      className={cn('flex w-full items-center justify-center py-10', className)}
      style={{ color: 'var(--text-muted)' }}
    >
      <Spinner size="lg" label={label} />
    </div>
  )
}
