import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import { cn } from '@/lib/cn'
import { controlClasses, type ControlSize } from './control-classes'

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: ControlSize
  /** Decorative icon inside the field's leading edge. */
  leadingIcon?: ReactNode
  /** Interactive trailing slot (clear button, unit, reveal toggle). */
  trailing?: ReactNode
  invalid?: boolean
  ref?: Ref<HTMLInputElement>
}

export function Input({
  size = 'md',
  leadingIcon,
  trailing,
  invalid,
  className,
  ...props
}: InputProps) {
  const field = (
    <input
      {...props}
      aria-invalid={invalid === undefined ? props['aria-invalid'] : invalid || undefined}
      className={cn(
        controlClasses(size),
        leadingIcon && 'pl-9',
        trailing && 'pr-10',
        className,
      )}
    />
  )

  if (!leadingIcon && !trailing) return field

  return (
    <div className="relative w-full">
      {leadingIcon ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-3 flex items-center"
          style={{ color: 'var(--text-muted)' }}
        >
          {leadingIcon}
        </span>
      ) : null}
      {field}
      {trailing ? (
        <span className="absolute inset-y-0 right-2 flex items-center">{trailing}</span>
      ) : null}
    </div>
  )
}
