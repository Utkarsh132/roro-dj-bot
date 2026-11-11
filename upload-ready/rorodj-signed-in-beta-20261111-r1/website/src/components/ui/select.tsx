import type { Ref, SelectHTMLAttributes } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/cn'
import { controlClasses, type ControlSize } from './control-classes'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  size?: ControlSize
  /** Convenience form. Ignored when `children` are supplied (use for optgroups). */
  options?: SelectOption[]
  /** Renders a disabled, selected-by-default first option. */
  placeholder?: string
  invalid?: boolean
  ref?: Ref<HTMLSelectElement>
}

export function Select({
  size = 'md',
  options,
  placeholder,
  invalid,
  className,
  children,
  ...props
}: SelectProps) {
  return (
    <div className="relative w-full">
      <select
        {...props}
        aria-invalid={invalid === undefined ? props['aria-invalid'] : invalid || undefined}
        className={cn(
          controlClasses(size),
          // Native appearance is removed so the chevron matches the icon set.
          'cursor-pointer appearance-none pr-9',
          className,
        )}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {children ?? options?.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-3 my-auto size-4"
        style={{ color: 'var(--text-muted)' }}
      />
    </div>
  )
}
