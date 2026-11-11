import { cn } from '@/lib/cn'

export type ControlSize = 'sm' | 'md' | 'lg'

export const CONTROL_SIZE_CLASSES: Record<ControlSize, string> = {
  sm: 'h-8 px-2.5 text-xs',
  md: 'h-10 px-3 text-sm',
  lg: 'h-12 px-4 text-base',
}

/**
 * Shared skin for text-entry controls.
 *
 * The resting background is `--surface-inset` rather than `--surface-raised`:
 * on a card (which is already `raised`) an inset field reads as a recess in
 * both themes, whereas a raised-on-raised field disappears in light mode.
 */
export const CONTROL_BASE_CLASSES = [
  'w-full rounded-[var(--radius-control)] border',
  'max-sm:min-h-11 max-sm:text-base',
  'bg-[var(--surface-inset)] text-[var(--text-primary)]',
  'placeholder:text-[var(--text-muted)]',
  'transition-colors outline-none',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
  'disabled:cursor-not-allowed disabled:opacity-55',
  'aria-invalid:border-[var(--color-danger-500)]',
].join(' ')

export function controlClasses(size: ControlSize = 'md', className?: string): string {
  return cn(
    CONTROL_BASE_CLASSES,
    'border-[var(--border-subtle)] hover:border-[var(--border-strong)]',
    CONTROL_SIZE_CLASSES[size],
    className,
  )
}
