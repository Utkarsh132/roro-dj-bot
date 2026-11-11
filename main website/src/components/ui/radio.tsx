import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import { cn } from '@/lib/cn'

export interface RadioProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label?: ReactNode
  description?: ReactNode
  ref?: Ref<HTMLInputElement>
}

export function Radio({ label, description, className, disabled, ...props }: RadioProps) {
  const control = (
    <input
      {...props}
      type="radio"
      disabled={disabled}
      className={cn(
        'mt-0.5 size-4 shrink-0 cursor-pointer border',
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

/**
 * Groups radios under a shared accessible name. A bare stack of radios has no
 * group label, so screen readers announce each option without its question.
 */
export function RadioGroup({
  legend,
  description,
  className,
  children,
}: {
  legend: string
  description?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
        {legend}
      </legend>
      {description ? (
        <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
          {description}
        </p>
      ) : null}
      <div className="mt-2.5 flex flex-col gap-2.5">{children}</div>
    </fieldset>
  )
}
