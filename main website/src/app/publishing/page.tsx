import type { Metadata } from 'next'
import { getDictionary, getLocale } from '@/lib/i18n/server'
import { RoyaltyExplainer } from '@/components/publishing/royalty-explainer'

/**
 * RORO Publishing — the marketing page.
 *
 * Written against §5 UWG rather than around it. Three rules shaped every line:
 *
 *   * **No earnings promise.** Nothing here says or implies what a producer
 *     will make. The explainer takes the pool as an input instead of predicting
 *     it, so the page never produces a number it cannot stand behind.
 *   * **Ranges, attributed.** The 55–60% / 12–15% figures are labelled as
 *     industry averages across services and territories, because that is what
 *     they are. A single confident percentage would be a claim we cannot
 *     evidence, on the one topic where being caught overstating is fatal.
 *   * **No legal advice.** GEMA is described factually and the page says a
 *     Fachanwalt is the binding answer.
 */

export const metadata: Metadata = {
  title: 'RORO Publishing',
  description:
    'Composition royalties are collected separately from your distribution. RORO Publishing registers your works and administers them.',
  alternates: { canonical: '/publishing' },
}

export default async function PublishingPage() {
  const dictionary = await getDictionary()
  const locale = await getLocale()
  const copy = dictionary.publishing

  return (
    <main id="main" className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6">
      <p
        className="text-xs font-semibold tracking-widest uppercase"
        style={{ color: 'var(--accent)' }}
      >
        {copy.eyebrow}
      </p>
      <h1 className="feed-title shout neon mt-2">{copy.title}</h1>
      <p className="mt-4 max-w-2xl text-base" style={{ color: 'var(--text-secondary)' }}>
        {copy.intro}
      </p>

      {/* The two rights, side by side. The whole argument is that they are two
          things and only one of them is being collected. */}
      <section className="mt-10 grid gap-4 md:grid-cols-2">
        <RightCard title={copy.masterTitle} body={copy.masterBody} />
        <RightCard title={copy.compositionTitle} body={copy.compositionBody} accent />
      </section>
      <p className="mt-3 max-w-3xl text-xs" style={{ color: 'var(--text-muted)' }}>
        {copy.bothNote}
      </p>

      <section className="mt-14">
        <h2 className="heading-rule mb-5 text-sm font-semibold" style={{ color: 'var(--text-muted)' }}>
          {copy.stepsTitle}
        </h2>
        <ol className="grid gap-4 md:grid-cols-3">
          <Step index={1} title={copy.step1Title} body={copy.step1Body} />
          <Step index={2} title={copy.step2Title} body={copy.step2Body} />
          <Step index={3} title={copy.step3Title} body={copy.step3Body} />
        </ol>
      </section>

      <section className="mt-14 grid gap-6 lg:grid-cols-[1fr_1.1fr] lg:items-start">
        <div>
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {copy.feeTitle}
          </h2>
          <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
            {copy.feeBody}
          </p>

          <div
            className="mt-6 rounded-[var(--radius-card)] border p-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {copy.gemaTitle}
            </h3>
            <p className="mt-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
              {copy.gemaBody}
            </p>
          </div>
        </div>

        <RoyaltyExplainer copy={copy} locale={locale} />
      </section>

      <p className="mt-12 max-w-3xl text-xs" style={{ color: 'var(--text-muted)' }}>
        {copy.legalNote}
      </p>
    </main>
  )
}

function RightCard({ title, body, accent }: { title: string; body: string; accent?: boolean }) {
  return (
    <div
      className="edge-light rounded-[var(--radius-card)] border p-5"
      style={{
        borderColor: accent ? 'var(--accent)' : 'var(--border-subtle)',
        background: accent
          ? 'linear-gradient(160deg, #0B0B0C 0%, #121214 100%)'
          : 'var(--surface-raised)',
      }}
    >
      <h2
        className="text-base font-semibold"
        style={{ color: accent ? 'var(--accent)' : 'var(--text-primary)' }}
      >
        {title}
      </h2>
      <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {body}
      </p>
    </div>
  )
}

function Step({ index, title, body }: { index: number; title: string; body: string }) {
  return (
    <li
      className="rounded-[var(--radius-card)] border p-5"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <span
        className="inline-flex size-7 items-center justify-center rounded-full font-mono text-xs"
        style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
        aria-hidden="true"
      >
        {index}
      </span>
      <h3 className="mt-3 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
        {title}
      </h3>
      <p className="mt-1.5 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {body}
      </p>
    </li>
  )
}
