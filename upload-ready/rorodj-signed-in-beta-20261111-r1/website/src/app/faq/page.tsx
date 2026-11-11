import type { Metadata } from 'next'
import Link from 'next/link'
import { FAQ_DISCLAIMER, FaqIndex, FaqJsonLd, FaqSections } from '@/components/faq/faq-content'

export const metadata: Metadata = {
  title: 'Häufige Fragen',
  description:
    'GEMA und Beatverkauf, Kleinunternehmerregelung, PStTG-Meldung, Widerrufsrecht bei Downloads, Lizenzen, Provision und Auszahlung — kurz beantwortet.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/faq' },
}

/**
 * FAQ.
 *
 * Two audiences at once. A producer who is blocked on one specific question
 * ("darf ich als GEMA-Mitglied überhaupt verkaufen") and a machine that answers
 * that question on someone else's behalf. Both want the same thing: the answer
 * in the first sentence, the reasoning after it, and a name for the norm so it
 * can be checked. The content lives in src/components/faq/faq-content.tsx as
 * plain strings so the visible page and the FAQPage structured data are one
 * source — Google discards markup that does not match the page, and an answer
 * engine quoting text RORO never published is a worse outcome than silence.
 *
 * The disclaimer sits at the top AND under every legal answer AND inside the
 * exported answer text. Repetition is the point: an extracted answer travels
 * without its page.
 */
export default function FaqPage() {
  return (
    <main id="main" className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <h1 className="feed-title shout">Häufige Fragen</h1>

      <p className="mt-4 max-w-2xl text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        Die Fragen, an denen es beim Verkaufen in Deutschland tatsächlich hakt — GEMA, Umsatzsteuer,
        Meldepflicht, Widerruf, Lizenzen — und die Fragen zu RORO selbst. Jede Antwort steht im
        ersten Satz; darunter steht, warum.
      </p>

      <div
        className="mt-6 rounded-lg border p-4 text-sm"
        style={{
          borderColor: 'color-mix(in oklab, var(--accent) 45%, var(--border-subtle))',
          background: 'color-mix(in oklab, var(--accent) 8%, transparent)',
          color: 'var(--text-secondary)',
        }}
      >
        <p style={{ color: 'var(--text-primary)' }}>
          <strong>{FAQ_DISCLAIMER}</strong>
        </p>
        <p className="mt-2">
          Diese Seite gibt wieder, wie wir die Rechtslage verstehen und wie die Plattform gebaut
          ist. Sie ersetzt keine Rechts- oder Steuerberatung, und sie kann deinen Einzelfall nicht
          kennen. Wo es um Geld oder Verträge geht, hol dir eine verbindliche Auskunft. Verbindlich
          sind außerdem{' '}
          <Link href="/agb" className="underline underline-offset-2">
            AGB
          </Link>
          ,{' '}
          <Link href="/widerruf" className="underline underline-offset-2">
            Widerrufsbelehrung
          </Link>{' '}
          und{' '}
          <Link href="/datenschutz" className="underline underline-offset-2">
            Datenschutzerklärung
          </Link>
          , nicht diese Zusammenfassung.
        </p>
      </div>

      <FaqIndex />
      <FaqSections />

      <p className="mt-12 text-sm" style={{ color: 'var(--text-secondary)' }}>
        Frage fehlt? Schreib uns — die Kontaktdaten stehen im{' '}
        <Link href="/impressum" className="underline underline-offset-2">
          Impressum
        </Link>
        .
      </p>

      <FaqJsonLd />
    </main>
  )
}
