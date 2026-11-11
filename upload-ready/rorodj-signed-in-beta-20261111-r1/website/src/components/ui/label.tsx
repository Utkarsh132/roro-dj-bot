import type { LabelHTMLAttributes } from 'react'
import { cn } from '@/lib/cn'

export interface LabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  /** Shows a required marker. The marker is decorative; `required` on the
   *  control is what assistive tech actually reports. */
  required?: boolean
  /** Renders a muted "Optional" suffix instead — useful on mostly-required forms. */
  optional?: boolean
}

export function Label({ required, optional, className, children, ...props }: LabelProps) {
  return (
    <label
      {...props}
      className={cn('inline-flex items-center gap-1 text-sm font-medium', className)}
      style={{ color: 'var(--text-primary)' }}
    >
      {children}
      {required ? (
        <span aria-hidden="true" style={{ color: 'var(--color-danger-500)' }}>
          *
        </span>
      ) : null}
      {optional && !required ? (
        <span className="text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
          Optional
        </span>
      ) : null}
    </label>
  )
}
