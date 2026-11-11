import type { Ref, TextareaHTMLAttributes } from 'react'
import { cn } from '@/lib/cn'
import { CONTROL_BASE_CLASSES } from './control-classes'

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
  ref?: Ref<HTMLTextAreaElement>
}

export function Textarea({ invalid, className, rows = 4, ...props }: TextareaProps) {
  return (
    <textarea
      {...props}
      rows={rows}
      aria-invalid={invalid === undefined ? props['aria-invalid'] : invalid || undefined}
      className={cn(
        CONTROL_BASE_CLASSES,
        'border-[var(--border-subtle)] hover:border-[var(--border-strong)]',
        // Vertical-only resize: a horizontally resizable field can push a card
        // wider than the viewport.
        'resize-y px-3 py-2 text-sm leading-relaxed max-sm:text-base',
        className,
      )}
    />
  )
}
