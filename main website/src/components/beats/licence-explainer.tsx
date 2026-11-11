/**
 * What buying a beat actually gets you.
 *
 * The marketplace says "License from €42" and then offers five tiers, one of
 * which is called Exclusive. To anyone who has not bought a beat before, those
 * are five prices with no explanation of what separates them — and the
 * distinction that matters most is not on the comparison table at all:
 *
 *   A non-exclusive licence is PERMISSION. The producer keeps the beat and
 *   sells the same permission to other people.
 *
 *   An exclusive licence takes it off the market. Nobody else can buy it after
 *   you.
 *
 * Someone who assumes the first is the second releases a single over a beat
 * that thirty other artists also have. That is the expensive misunderstanding
 * this component exists to prevent, and it is why it appears at the point of
 * decision rather than on a help page nobody opens.
 *
 * The wording is deliberately concrete. "Non-exclusive" is a term of art; "the
 * producer can sell this to other people too" is what it means.
 */

import { getDictionary } from '@/lib/i18n/server'

export async function LicenceExplainer({ hasExclusive }: { hasExclusive: boolean }) {
  const t = (await getDictionary()).commerce

  return (
    <section
      className="rounded-[var(--radius-card)] border p-4"
      style={{
        borderColor: 'color-mix(in oklab, var(--accent) 30%, var(--border-subtle))',
        backgroundColor: 'color-mix(in oklab, var(--accent) 5%, var(--surface-raised))',
      }}
      aria-labelledby="licence-explainer-title"
    >
      <h3
        id="licence-explainer-title"
        className="font-mono text-[10px] tracking-[0.22em] uppercase"
        style={{ color: 'var(--accent)' }}
      >
        {t.licenceEyebrow}
      </h3>

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t.licencePermissionTitle}
          </p>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
            {t.licencePermissionBody}
          </p>
        </div>

        <div>
          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t.licenceExclusiveTitle}
          </p>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
            {hasExclusive ? t.licenceExclusiveYes : t.licenceExclusiveNo}
          </p>
        </div>
      </div>

      <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
        {t.licenceFrozen}
      </p>
    </section>
  )
}
