import Link from 'next/link'
import type { ReactNode } from 'react'
import { EmptyState } from '@/components/ui'

/**
 * Layout furniture shared by the producer dashboard, the sales view, order
 * management and the admin tooling.
 *
 * Everything here is a server component: the only client leaves in this feature
 * are the Recharts wrappers, which receive already-fetched data as props.
 */

export type RangeKey = 'today' | '7d' | '30d' | '90d' | 'lifetime'

export const RANGE_KEYS: readonly RangeKey[] = ['today', '7d', '30d', '90d', 'lifetime']

export const RANGE_LABELS: Record<RangeKey, string> = {
  today: 'Today',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  lifetime: 'Lifetime',
}

export function parseRange(value: string | string[] | undefined): RangeKey {
  const raw = Array.isArray(value) ? value[0] : value
  return RANGE_KEYS.includes(raw as RangeKey) ? (raw as RangeKey) : '30d'
}

export function first(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  return raw && raw.length > 0 ? raw : undefined
}

/** Build a href on `path`, dropping empty values so URLs stay short. */
export function hrefWith(
  path: string,
  params: Record<string, string | undefined>,
  overrides: Record<string, string | undefined> = {},
): string {
  const next = new URLSearchParams()
  for (const [key, value] of Object.entries({ ...params, ...overrides })) {
    if (value) next.set(key, value)
  }
  const qs = next.toString()
  return qs ? `${path}?${qs}` : path
}

export function Shell({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <main
      id="main"
      className={`mx-auto w-full ${wide ? 'max-w-[var(--width-wide)]' : 'max-w-[var(--width-mid)]'} px-4 py-8 sm:px-6`}
    >
      {children}
    </main>
  )
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: string
  actions?: ReactNode
}) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
          {title}
        </h1>
        {description ? (
          <p className="mt-1 max-w-2xl text-sm" style={{ color: 'var(--text-secondary)' }}>
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}

export function Chip({
  href,
  active,
  children,
}: {
  href: string
  active: boolean
  children: ReactNode
}) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className="shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors"
      style={{
        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
        backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      {children}
    </Link>
  )
}

/** Time-range selector. The choice lives in the URL, so a view is shareable. */
export function RangeTabs({
  path,
  params,
  range,
}: {
  path: string
  params: Record<string, string | undefined>
  range: RangeKey
}) {
  return (
    <nav aria-label="Time range" className="scroll-x mb-6 flex gap-2 pb-1">
      {RANGE_KEYS.map((key) => (
        <Chip
          key={key}
          href={hrefWith(path, params, { range: key === '30d' ? undefined : key, cursor: undefined })}
          active={range === key}
        >
          {RANGE_LABELS[key]}
        </Chip>
      ))}
    </nav>
  )
}

export function SectionNav({
  items,
  current,
}: {
  items: Array<{ href: string; label: string; id: string }>
  current: string
}) {
  return (
    <nav aria-label="Sections" className="scroll-x mb-6 flex gap-2 pb-1">
      {items.map((item) => (
        <Chip key={item.id} href={item.href} active={item.id === current}>
          {item.label}
        </Chip>
      ))}
    </nav>
  )
}

export function Panel({
  title,
  description,
  children,
  action,
}: {
  title: string
  description?: string
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section
      className="rounded-[var(--radius-card)] border p-4 sm:p-5"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            {title}
          </h2>
          {description ? (
            <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
              {description}
            </p>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/**
 * A refusal, not a crash. Used when the visitor is signed out, is not a
 * producer, or is not staff — the page renders an explanation and never the
 * data behind it.
 */
export function AccessNotice({
  title,
  description,
  primaryHref,
  primaryLabel,
  secondaryHref,
  secondaryLabel,
}: {
  title: string
  description: string
  primaryHref?: string
  primaryLabel?: string
  secondaryHref?: string
  secondaryLabel?: string
}) {
  return (
    <div
      className="rounded-[var(--radius-card)] border"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <EmptyState
        title={title}
        description={description}
        action={
          primaryHref && primaryLabel ? (
            <Link
              href={primaryHref}
              className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
            >
              {primaryLabel}
            </Link>
          ) : undefined
        }
        secondaryAction={
          secondaryHref && secondaryLabel ? (
            <Link href={secondaryHref} className="text-sm underline" style={{ color: 'var(--accent)' }}>
              {secondaryLabel}
            </Link>
          ) : undefined
        }
      />
    </div>
  )
}

/** A one-line notice echoed back from a server action. */
export function ActionNotice({ notice }: { notice: string | undefined }) {
  if (!notice) return null
  const failed = notice.startsWith('err:')
  // The prefixes differ in length; slicing a fixed four characters would eat the
  // first letter of every success message.
  const message = failed ? notice.slice(4) : notice.startsWith('ok:') ? notice.slice(3) : notice
  if (!message) return null

  return (
    <p
      role="status"
      className="mb-4 rounded-[var(--radius-control)] border px-3 py-2 text-sm"
      style={{
        borderColor: failed ? 'var(--color-danger-500)' : 'var(--border-subtle)',
        backgroundColor: failed ? 'transparent' : 'var(--surface-sunken)',
        color: failed ? 'var(--color-danger-500)' : 'var(--text-secondary)',
      }}
    >
      {message}
    </p>
  )
}

export function DefinitionRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-3 py-1.5">
      <dt className="text-xs" style={{ color: 'var(--text-muted)' }}>
        {label}
      </dt>
      <dd className="text-sm tabular-nums" style={{ color: 'var(--text-primary)' }}>
        {children}
      </dd>
    </div>
  )
}

export function PrivacyNote({ children }: { children: ReactNode }) {
  return (
    <p
      className="mt-3 rounded-[var(--radius-control)] border border-dashed px-3 py-2 text-xs"
      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
    >
      {children}
    </p>
  )
}
