'use client'

import { useState } from 'react'
import { allocateByBps, formatMoney, splitPlatformFee } from '@/lib/money'
import { PUBLISHING_FEE_BPS } from '@/lib/publishing/constants'

/**
 * The publishing split, shown as arithmetic rather than as a forecast.
 *
 * The obvious version of this component takes a stream count, multiplies by a
 * per-stream rate and prints "you will earn €X". That is an earnings projection
 * in a German-market advert, which is §5 UWG territory and directly against the
 * house rule about never promising earnings — and it is not even honest
 * arithmetic, because a per-stream rate varies by service, territory and
 * society by more than the number it would produce.
 *
 * So this asks the user to supply the pool instead of predicting it. Everything
 * downstream of that pool *is* exact: the 15% fee and the split between writers
 * are the same integer operations the distribution engine runs, imported from
 * the same module rather than reimplemented. What the page shows and what the
 * webhook does cannot drift apart, which is the property that matters when
 * someone compares this page to their statement.
 */

/** Pool presets in whole euro, kept coarse — precision here would imply a forecast. */
const POOL_STEPS_MINOR = [
  10_00, 50_00, 100_00, 250_00, 500_00, 1_000_00, 2_500_00, 5_000_00, 10_000_00,
]

export interface RoyaltyExplainerCopy {
  calculatorTitle: string
  calculatorIntro: string
  calculatorPool: string
  calculatorSplit: string
  calculatorYourShare: string
  calculatorOtherShare: string
  calculatorAdminFee: string
  calculatorNetPool: string
  calculatorYouReceive: string
  calculatorOthersReceive: string
  calculatorDisclaimer: string
}

export function RoyaltyExplainer({ copy, locale }: { copy: RoyaltyExplainerCopy; locale: string }) {
  const [poolIndex, setPoolIndex] = useState(4)
  const [yourShareBps, setYourShareBps] = useState(5_000)

  const poolMinor = POOL_STEPS_MINOR[poolIndex]
  const otherShareBps = 10_000 - yourShareBps

  // The same two functions the royalty engine uses. Not a parallel
  // implementation that happens to agree today.
  const { platformFeeMinor, netMinor } = splitPlatformFee(poolMinor, PUBLISHING_FEE_BPS)
  const [yourMinor, othersMinor] = allocateByBps(netMinor, [yourShareBps, otherShareBps])

  const money = (amountMinor: number) => formatMoney(amountMinor, 'EUR', locale)

  return (
    <section
      className="rounded-[var(--radius-card)] border p-5"
      style={{
        borderColor: 'var(--border-subtle)',
        background: 'linear-gradient(160deg, #0B0B0C 0%, #121214 100%)',
      }}
    >
      <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
        {copy.calculatorTitle}
      </h2>
      <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {copy.calculatorIntro}
      </p>

      <div className="mt-5 flex flex-col gap-5">
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="pool" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {copy.calculatorPool}
            </label>
            <output
              htmlFor="pool"
              className="font-mono text-sm tabular-nums"
              style={{ color: 'var(--text-primary)' }}
            >
              {money(poolMinor)}
            </output>
          </div>
          <input
            id="pool"
            type="range"
            min={0}
            max={POOL_STEPS_MINOR.length - 1}
            step={1}
            value={poolIndex}
            onChange={(event) => setPoolIndex(Number(event.target.value))}
            className="mt-2 w-full"
            style={{ accentColor: 'var(--accent)' }}
          />
        </div>

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="share" className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {copy.calculatorSplit}
            </label>
            <output
              htmlFor="share"
              className="font-mono text-sm tabular-nums"
              style={{ color: 'var(--text-primary)' }}
            >
              {(yourShareBps / 100).toFixed(0)}% / {(otherShareBps / 100).toFixed(0)}%
            </output>
          </div>
          <input
            id="share"
            type="range"
            min={0}
            max={10_000}
            // Whole percentage points. Basis-point precision on a slider would
            // imply the arithmetic is more meaningful than it is.
            step={100}
            value={yourShareBps}
            onChange={(event) => setYourShareBps(Number(event.target.value))}
            className="mt-2 w-full"
            style={{ accentColor: 'var(--accent)' }}
          />
          <div className="mt-1 flex justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
            <span>{copy.calculatorYourShare}</span>
            <span>{copy.calculatorOtherShare}</span>
          </div>
        </div>
      </div>

      <dl className="mt-6 flex flex-col gap-px overflow-hidden rounded-[var(--radius-card)]">
        <Row label={copy.calculatorAdminFee} value={`− ${money(platformFeeMinor)}`} muted />
        <Row label={copy.calculatorNetPool} value={money(netMinor)} muted />
        <Row label={copy.calculatorYouReceive} value={money(yourMinor)} emphasis />
        <Row label={copy.calculatorOthersReceive} value={money(othersMinor)} />
      </dl>

      <p className="mt-4 text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {copy.calculatorDisclaimer}
      </p>
    </section>
  )
}

function Row({
  label,
  value,
  emphasis,
  muted,
}: {
  label: string
  value: string
  emphasis?: boolean
  muted?: boolean
}) {
  return (
    <div
      className="flex items-baseline justify-between gap-3 px-3 py-2.5"
      style={{ backgroundColor: emphasis ? 'var(--accent-soft)' : 'var(--surface-raised)' }}
    >
      <dt className="text-xs" style={{ color: muted ? 'var(--text-muted)' : 'var(--text-secondary)' }}>
        {label}
      </dt>
      <dd
        className="font-mono text-sm tabular-nums"
        style={{
          color: emphasis ? 'var(--accent)' : 'var(--text-primary)',
          fontWeight: emphasis ? 600 : 400,
        }}
      >
        {value}
      </dd>
    </div>
  )
}
