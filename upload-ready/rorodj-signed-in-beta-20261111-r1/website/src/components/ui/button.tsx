import type { ButtonHTMLAttributes, CSSProperties, ReactNode, Ref } from 'react'
import { cn } from '@/lib/cn'
import { Spinner } from './spinner'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonClassOptions {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Stretches to the container width — the common mobile call-to-action shape. */
  fullWidth?: boolean
  /** Equal padding on both axes for a single icon. */
  iconOnly?: boolean
  className?: string
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5',
  md: 'h-10 px-4 text-sm gap-2',
  lg: 'h-12 px-6 text-base gap-2',
}

const ICON_ONLY_SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'size-8 p-0',
  md: 'size-10 p-0',
  lg: 'size-12 p-0',
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] border border-transparent',
  secondary:
    'bg-[var(--secondary)] text-white hover:opacity-90 border border-transparent',
  ghost:
    'bg-transparent text-[var(--text-primary)] hover:bg-[var(--surface-inset)] border border-transparent',
  outline:
    'bg-[var(--surface-raised)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:bg-[var(--surface-inset)]',
  danger:
    'bg-[var(--color-danger-500)] text-white hover:bg-[var(--color-danger-600)] border border-transparent',
}

const BASE_CLASSES = [
  'inline-flex shrink-0 items-center justify-center whitespace-nowrap',
  'max-sm:min-h-11 max-sm:min-w-11',
  'rounded-[var(--radius-control)] font-semibold',
  'transition-colors transition-opacity',
  // The global :focus-visible rule already draws a ring; repeating it here keeps
  // the affordance if a consumer resets outlines locally.
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
  // aria-disabled covers links, which cannot be truly disabled.
  'disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50',
].join(' ')

/**
 * The button styling as a plain class string so `<Link>` and `<a>` can wear the
 * exact same skin without a polymorphic `asChild` indirection.
 */
export function buttonClasses({
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  iconOnly = false,
  className,
}: ButtonClassOptions = {}): string {
  return cn(
    BASE_CLASSES,
    iconOnly ? ICON_ONLY_SIZE_CLASSES[size] : SIZE_CLASSES[size],
    VARIANT_CLASSES[variant],
    fullWidth && 'w-full',
    className,
  )
}

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'style'>,
    ButtonClassOptions {
  isLoading?: boolean
  /** Announced while `isLoading` — screen readers keep the accessible name. */
  loadingLabel?: string
  leadingIcon?: ReactNode
  trailingIcon?: ReactNode
  style?: CSSProperties
  ref?: Ref<HTMLButtonElement>
}

export function Button({
  variant = 'primary',
  size = 'md',
  fullWidth,
  iconOnly,
  isLoading = false,
  loadingLabel = 'Loading',
  leadingIcon,
  trailingIcon,
  className,
  children,
  disabled,
  type = 'button',
  ...props
}: ButtonProps) {
  const isDisabled = disabled === true || isLoading

  return (
    <button
      {...props}
      type={type}
      disabled={isDisabled}
      aria-busy={isLoading || undefined}
      className={buttonClasses({ variant, size, fullWidth, iconOnly, className })}
    >
      {isLoading ? (
        <Spinner size={size === 'lg' ? 'md' : 'sm'} label={loadingLabel} />
      ) : (
        leadingIcon
      )}
      {children}
      {!isLoading && trailingIcon}
    </button>
  )
}
