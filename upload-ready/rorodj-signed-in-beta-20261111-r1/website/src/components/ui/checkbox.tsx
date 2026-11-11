import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import { cn } from '@/lib/cn'

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** Visible text. When omitted, supply `aria-label` instead. */
  label?: ReactNode
  description?: ReactNode
  ref?: Ref<HTMLInputElement>
}

/**
 * The input is wrapped by its own `<label>`, so the control is named without
 * needing a generated id — which keeps this renderable on the server.
 */
export function Checkbox({ label, description, className, disabled, ...props }: CheckboxProps) {
  const control = (
    <input
      {...props}
      type="checkbox"
      disabled={disabled}
      className={cn(
        'mt-0.5 size-4 shrink-0 cursor-pointer rounded-[0.3rem] border',
        'border-[var(--border-strong)] bg-[var(--surface-inset)]',
        'accent-[var(--accent)]',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
    />
  )

  if (!label && !description) return control

  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-2.5 text-sm',
        disabled && 'cursor-not-allowed opacity-60',
      )}
    >
      {control}
      <span className="min-w-0">
        <span style={{ color: 'var(--text-primary)' }}>{label}</span>
        {description ? (
          <span className="mt-0.5 block text-xs" style={{ color: 'var(--text-secondary)' }}>
            {description}
          </span>
        ) : null}
      </span>
    </label>
  )
}
