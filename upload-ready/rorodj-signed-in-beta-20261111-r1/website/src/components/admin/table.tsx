import type { ReactNode } from 'react'

/**
 * Table furniture for the admin screens.
 *
 * The admin tooling is mostly tables, and every one of them was repeating the
 * same eleven lines of token styling. Pulling them here keeps a wide table
 * scrolling inside its own container — never the page — and keeps the header
 * cells real `<th scope="col">` rather than styled divs.
 */

export function ScrollTable({
  columns,
  caption,
  minWidth = '48rem',
  children,
}: {
  columns: ReactNode[]
  /** Named for screen readers; visually hidden. */
  caption: string
  minWidth?: string
  children: ReactNode
}) {
  return (
    <div className="scroll-x">
      <table className="w-full text-left text-sm" style={{ minWidth }}>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr style={{ color: 'var(--text-muted)' }}>
            {columns.map((column, index) => (
              <th
                // Column headings are static strings in a fixed order, so the
                // index is a stable key here.
                key={index}
                scope="col"
                className="pb-2 pr-4 text-xs font-medium last:pr-0"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

export function Row({ children }: { children: ReactNode }) {
  return (
    <tr className="border-t align-top" style={{ borderColor: 'var(--border-subtle)' }}>
      {children}
    </tr>
  )
}

export function Cell({
  children,
  numeric = false,
  nowrap = false,
  emphasis = false,
}: {
  children: ReactNode
  numeric?: boolean
  nowrap?: boolean
  emphasis?: boolean
}) {
  return (
    <td
      className={`py-2 pr-4 last:pr-0 ${numeric ? 'tabular-nums' : ''} ${nowrap ? 'whitespace-nowrap' : ''}`}
      style={{ color: emphasis ? 'var(--text-primary)' : 'var(--text-secondary)' }}
    >
      {children}
    </td>
  )
}

/** The row's own heading cell — the thing the row is about. */
export function RowHeader({ children }: { children: ReactNode }) {
  return (
    <th scope="row" className="py-2 pr-4 font-normal" style={{ color: 'var(--text-primary)' }}>
      {children}
    </th>
  )
}

export function EmptyRow({ colSpan, children }: { colSpan: number; children: ReactNode }) {
  return (
    <tr className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
      <td colSpan={colSpan} className="py-6 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
        {children}
      </td>
    </tr>
  )
}

/** A plain sentence used where a panel has nothing to show. */
export function NothingHere({ children }: { children: ReactNode }) {
  return (
    <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
      {children}
    </p>
  )
}
