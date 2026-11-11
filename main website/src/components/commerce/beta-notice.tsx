import Link from 'next/link'
import { Lock } from 'lucide-react'
import { getDictionary } from '@/lib/i18n/server'

/**
 * Shown wherever buying would have happened while the PAYMENTS flag is off.
 *
 * The alternative — hiding the prices and the buttons entirely — would be
 * worse. A producer's catalogue with no prices reads as a catalogue that is not
 * for sale, and a buyer who cannot see what a licence would cost cannot decide
 * whether this platform is worth returning to. So the tiers stay visible and
 * priced, and only the act of paying is stopped, with the reason given.
 *
 * The wording says what is true: not available *yet*, on a beta, with the
 * catalogue real. It does not imply a date, because there is not one.
 */
export async function BetaPaymentsNotice({
  variant = 'inline',
}: {
  /** 'inline' sits under a licence table; 'page' replaces a cart or checkout. */
  variant?: 'inline' | 'page'
}) {
  const isPage = variant === 'page'
  const t = (await getDictionary()).commerce

  return (
    <section
      className={`rounded-[var(--radius-card)] border ${isPage ? 'p-6 sm:p-8' : 'p-4'}`}
      style={{
        borderColor: 'color-mix(in oklab, var(--accent) 34%, var(--border-subtle))',
        backgroundColor: 'color-mix(in oklab, var(--accent) 6%, var(--surface-raised))',
      }}
      aria-labelledby="beta-payments-title"
    >
      <p
        className="flex items-center gap-1.5 font-mono text-[10px] tracking-[0.22em] uppercase"
        style={{ color: 'var(--accent)' }}
      >
        <Lock aria-hidden className="size-3.5" />
        {t.betaTag}
      </p>

      <h2
        id="beta-payments-title"
        className={`mt-2 font-semibold ${isPage ? 'text-xl' : 'text-base'}`}
        style={{ color: 'var(--text-primary)' }}
      >
        {t.betaTitle}
      </h2>

      <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.betaBody1}
      </p>

      <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.betaBody2}
      </p>

      {isPage ? (
        <div className="mt-5 flex flex-wrap gap-3">
          <Link
            href="/beats"
            className="rounded-[var(--radius-control)] px-5 py-2.5 text-sm font-semibold"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
          >
            {t.betaBrowse}
          </Link>
          <Link
            href="/app/messages"
            className="rounded-[var(--radius-control)] border px-5 py-2.5 text-sm font-semibold"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
          >
            {t.betaMessage}
          </Link>
        </div>
      ) : null}
    </section>
  )
}
