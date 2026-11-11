'use client'

import { useCallback, useId, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useMounted, useOverlayBehaviour } from './dialog'

export type DrawerSide = 'right' | 'left' | 'bottom'
export type DrawerSize = 'sm' | 'md' | 'lg'

const PANEL_CLASSES: Record<DrawerSide, string> = {
  right: 'right-0 top-0 h-dvh border-l rounded-l-[var(--radius-card)]',
  left: 'left-0 top-0 h-dvh border-r rounded-r-[var(--radius-card)]',
  bottom: 'inset-x-0 bottom-0 max-h-[85dvh] border-t rounded-t-[var(--radius-card)]',
}

const SIZE_CLASSES: Record<DrawerSide, Record<DrawerSize, string>> = {
  right: { sm: 'w-full max-w-xs', md: 'w-full max-w-md', lg: 'w-full max-w-xl' },
  left: { sm: 'w-full max-w-xs', md: 'w-full max-w-md', lg: 'w-full max-w-xl' },
  bottom: { sm: 'w-full', md: 'w-full', lg: 'w-full' },
}

export interface DrawerProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  side?: DrawerSide
  size?: DrawerSize
  dismissOnBackdrop?: boolean
  closeLabel?: string
  initialFocusRef?: RefObject<HTMLElement | null>
  className?: string
}

export function Drawer({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  side = 'right',
  size = 'md',
  dismissOnBackdrop = true,
  closeLabel = 'Close panel',
  initialFocusRef,
  className,
}: DrawerProps) {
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
    <div className="fixed inset-0 z-50">
      <div
        aria-hidden="true"
        onClick={handleBackdrop}
        className="absolute inset-0"
        style={{ backgroundColor: 'oklch(0 0 0 / 0.6)' }}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'absolute flex flex-col outline-none shadow-[var(--shadow-overlay)]',
          PANEL_CLASSES[side],
          SIZE_CLASSES[side][size],
          className,
        )}
        style={{
          backgroundColor: 'var(--surface-overlay)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="flex items-start justify-between gap-4 border-b px-5 py-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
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
        </div>

        {children ? <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div> : null}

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
