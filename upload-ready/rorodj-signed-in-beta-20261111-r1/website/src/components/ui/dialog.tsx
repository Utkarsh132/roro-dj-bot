'use client'

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cn } from '@/lib/cn'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function focusableWithin(root: HTMLElement | null): HTMLElement[] {
  if (!root) return []
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0,
  )
}

export interface OverlayBehaviourOptions {
  open: boolean
  onClose: () => void
  containerRef: RefObject<HTMLElement | null>
  /** Focused instead of the container when the overlay opens. */
  initialFocusRef?: RefObject<HTMLElement | null>
}

/**
 * Shared modal plumbing for `Dialog` and `Drawer`: Escape to close, a Tab loop
 * that cannot leak to the page behind, a body scroll lock, and — the part that
 * is easiest to get wrong — returning focus to whatever opened the overlay.
 *
 * `onClose` is read through a ref so a caller passing an inline arrow function
 * does not re-run the effect and steal focus back on every render.
 */
export function useOverlayBehaviour({
  open,
  onClose,
  containerRef,
  initialFocusRef,
}: OverlayBehaviourOptions): void {
  const onCloseRef = useRef(onClose)

  // Declared before the effect below so the ref is fresh by the time any
  // keydown can fire.
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return

    const restoreTo = document.activeElement as HTMLElement | null
    const body = document.body
    const previousOverflow = body.style.overflow
    const previousPaddingRight = body.style.paddingRight
    // Compensating for the removed scrollbar keeps the page from jolting
    // sideways the moment the overlay appears.
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth
    body.style.overflow = 'hidden'
    if (scrollbarWidth > 0) body.style.paddingRight = `${scrollbarWidth}px`

    const focusTimer = window.setTimeout(() => {
      const target = initialFocusRef?.current ?? focusableWithin(containerRef.current)[0]
      ;(target ?? containerRef.current)?.focus()
    }, 0)

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const container = containerRef.current
      if (!container) return
      const focusables = focusableWithin(container)
      if (focusables.length === 0) {
        event.preventDefault()
        container.focus()
        return
      }

      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      const active = document.activeElement

      if (!container.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)

    return () => {
      window.clearTimeout(focusTimer)
      document.removeEventListener('keydown', handleKeyDown, true)
      body.style.overflow = previousOverflow
      body.style.paddingRight = previousPaddingRight
      restoreTo?.focus?.()
    }
  }, [open, containerRef, initialFocusRef])
}

const subscribeToNothing = () => () => {}

/**
 * Portals render into `document.body`, which does not exist during SSR.
 * `useSyncExternalStore` gives false on the server and during hydration, then
 * true once mounted — without the extra render a setState-in-effect costs.
 */
export function useMounted(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  )
}

export type DialogSize = 'sm' | 'md' | 'lg'

const DIALOG_SIZE_CLASSES: Record<DialogSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
}

export interface DialogProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  size?: DialogSize
  /** Set false for flows where an accidental backdrop click would lose work. */
  dismissOnBackdrop?: boolean
  hideCloseButton?: boolean
  closeLabel?: string
  initialFocusRef?: RefObject<HTMLElement | null>
  className?: string
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  dismissOnBackdrop = true,
  hideCloseButton = false,
  closeLabel = 'Close dialog',
  initialFocusRef,
  className,
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const mounted = useMounted()

  useOverlayBehaviour({ open, onClose, containerRef: panelRef, initialFocusRef })

  const handleBackdrop = useCallback(() => {
    if (dismissOnBackdrop) onClose()
  }, [dismissOnBackdrop, onClose])

  if (!open || !mounted) return null

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
      <div
        aria-hidden="true"
        onClick={handleBackdrop}
        className="absolute inset-0"
        style={{ backgroundColor: 'oklch(0 0 0 / 0.6)', backdropFilter: 'blur(2px)' }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'relative flex w-full flex-col outline-none',
          'max-h-[calc(100dvh-2rem)] sm:max-h-[85dvh]',
          'rounded-t-[var(--radius-card)] sm:rounded-[var(--radius-card)]',
          'border shadow-[var(--shadow-overlay)]',
          DIALOG_SIZE_CLASSES[size],
          className,
        )}
        style={{
          backgroundColor: 'var(--surface-overlay)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        <div className="flex items-start justify-between gap-4 p-5 pb-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-base font-semibold">
              {title}
            </h2>
            {description ? (
              <p
                id={descriptionId}
                className="mt-1 text-sm"
                style={{ color: 'var(--text-secondary)' }}
              >
                {description}
              </p>
            ) : null}
          </div>
          {hideCloseButton ? null : (
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className={cn(
                'inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control)]',
                'transition-colors hover:bg-[var(--surface-inset)]',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
              )}
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {children ? <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div> : null}

        {footer ? (
          <div
            className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {footer}
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
