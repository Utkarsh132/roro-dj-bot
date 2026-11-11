'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import { cn } from '@/lib/cn'

export type ToastTone = 'info' | 'success' | 'warning' | 'danger'

export interface ToastOptions {
  title: string
  description?: string
  tone?: ToastTone
  /** Milliseconds before auto-dismiss. Pass 0 to require a manual dismiss. */
  duration?: number
}

export interface ToastRecord extends ToastOptions {
  id: string
  tone: ToastTone
  duration: number
}

export interface ToastApi {
  toast: (options: ToastOptions) => string
  dismiss: (id: string) => void
  dismissAll: () => void
}

const ToastContext = createContext<ToastApi | null>(null)

export function useToast(): ToastApi {
  const api = useContext(ToastContext)
  if (!api) throw new Error('useToast must be used inside <ToastProvider>')
  return api
}

const TONE_META: Record<ToastTone, { icon: typeof Info; color: string }> = {
  info: { icon: Info, color: 'var(--color-info-500)' },
  success: { icon: CircleCheck, color: 'var(--color-success-500)' },
  warning: { icon: TriangleAlert, color: 'var(--color-warning-500)' },
  danger: { icon: CircleAlert, color: 'var(--color-danger-500)' },
}

export interface ToastProviderProps {
  children: ReactNode
  /** Oldest toasts beyond this are dropped so the stack never buries the page. */
  max?: number
  defaultDuration?: number
}

export function ToastProvider({ children, max = 4, defaultDuration = 5000 }: ToastProviderProps) {
  const [toasts, setToasts] = useState<ToastRecord[]>([])
  const timers = useRef(new Map<string, number>())

  const dismiss = useCallback((id: string) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timers.current.delete(id)
    }
    setToasts((current) => current.filter((item) => item.id !== id))
  }, [])

  const dismissAll = useCallback(() => {
    for (const timer of timers.current.values()) window.clearTimeout(timer)
    timers.current.clear()
    setToasts([])
  }, [])

  const toast = useCallback(
    ({ title, description, tone = 'info', duration = defaultDuration }: ToastOptions) => {
      const id =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `toast-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const record: ToastRecord = { id, title, description, tone, duration }

      setToasts((current) => [...current, record].slice(-max))
      if (duration > 0) {
        timers.current.set(
          id,
          window.setTimeout(() => dismiss(id), duration),
        )
      }
      return id
    },
    [defaultDuration, dismiss, max],
  )

  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer)
      pending.clear()
    }
  }, [])

  const api = useMemo<ToastApi>(() => ({ toast, dismiss, dismissAll }), [toast, dismiss, dismissAll])

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  )
}

function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: ToastRecord[]
  onDismiss: (id: string) => void
}) {
  return (
    <div
      // Sits above the fixed global player rather than on top of it.
      className="pointer-events-none fixed inset-x-0 z-[60] flex flex-col items-center gap-2 px-4 sm:right-4 sm:left-auto sm:items-end"
      style={{ bottom: 'calc(var(--spacing-player) + 1rem)' }}
    >
      {toasts.map((item) => (
        <ToastItem key={item.id} toast={item} onDismiss={onDismiss} />
      ))}
    </div>
  )
}

function ToastItem({
  toast,
  onDismiss,
}: {
  toast: ToastRecord
  onDismiss: (id: string) => void
}) {
  const { icon: Icon, color } = TONE_META[toast.tone]

  return (
    <div
      // role="status" + polite: a toast is confirmation, never an interruption.
      // Even danger-toned toasts stay polite; anything that must interrupt
      // belongs in an ErrorState or a Dialog, not here.
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(
        'pointer-events-auto flex w-full max-w-sm items-start gap-3 border p-3.5',
        'rounded-[var(--radius-card)] shadow-[var(--shadow-overlay)]',
      )}
      style={{
        backgroundColor: 'var(--surface-overlay)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text-primary)',
      }}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" style={{ color }} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{toast.title}</p>
        {toast.description ? (
          <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {toast.description}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label={`Dismiss notification: ${toast.title}`}
        className={cn(
          'inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--radius-control)]',
          'transition-colors hover:bg-[var(--surface-inset)]',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
        )}
        style={{ color: 'var(--text-muted)' }}
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  )
}
