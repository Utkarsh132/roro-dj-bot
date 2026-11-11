import type { ReactNode } from 'react'

/**
 * Shared shell for the legal pages.
 *
 * These four documents have to be reachable in two clicks from anywhere, read
 * plainly, and state which version the reader is looking at — consent is
 * recorded per version (src/lib/legal.ts), so a reader who cannot tell which
 * version this is cannot check what they agreed to.
 *
 * The review banner is deliberately loud and deliberately hard to remove by
 * accident. It comes off when a Fachanwalt has signed the wording off, not
 * when the page looks finished.
 */

export function LegalPage({
  title,
  version,
  children,
  reviewed = false,
}: {
  title: string
  version: string
  children: ReactNode
  /** Set true only once a qualified lawyer has approved this document's wording. */
  reviewed?: boolean
}) {
  return (
    <main id="main" className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <h1 className="feed-title shout">{title}</h1>
      <p className="mt-2 font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
        Fassung {version}
      </p>

      {!reviewed && (
        <div
          className="mt-6 rounded-lg border p-4 text-sm"
          style={{
            borderColor: 'color-mix(in oklab, var(--accent) 45%, var(--border-subtle))',
            background: 'color-mix(in oklab, var(--accent) 8%, transparent)',
            color: 'var(--text-secondary)',
          }}
        >
          <p style={{ color: 'var(--text-primary)' }}>
            <strong>Entwurf — noch nicht anwaltlich geprüft.</strong>
          </p>
          <p className="mt-2">
            Dieser Text ist ein Entwurf und wurde nicht von einer Rechtsanwältin oder einem
            Rechtsanwalt geprüft. Er ist kein Rechtsrat. Vor dem öffentlichen Start muss er von
            einer Fachanwältin oder einem Fachanwalt für IT-, Urheber- und Medienrecht geprüft
            werden.
          </p>
        </div>
      )}

      <div className="legal-prose mt-8 flex flex-col gap-6 text-sm leading-relaxed">{children}</div>
    </main>
  )
}

/** One numbered section. */
export function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
        {n}. {title}
      </h2>
      <div className="flex flex-col gap-3" style={{ color: 'var(--text-secondary)' }}>
        {children}
      </div>
    </section>
  )
}

/** A list of lettered or numbered clauses inside a section. */
export function Clauses({ items }: { items: ReactNode[] }) {
  return (
    <ol className="flex list-decimal flex-col gap-2 pl-5">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ol>
  )
}
