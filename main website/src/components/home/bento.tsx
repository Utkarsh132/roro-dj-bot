'use client'

import Link from 'next/link'
import { FileCheck2, Handshake, Radio, Receipt, Scale, Waves } from 'lucide-react'
import { TiltCard } from '@/components/feed/pointer-glow'

/**
 * What RORO actually does, as a bento grid.
 *
 * Every claim here maps to something that exists in the product — the rights
 * record really is hash-chained, the terms really are snapshotted. Marketing
 * copy that overstates the build is the same failure as a button that does
 * nothing, just further from the code.
 */

interface Tile {
  title: string
  body: string
  /** The consequence, in the reader's terms. Every tile has one. */
  takeaway: string
  icon: React.ComponentType<{ className?: string }>
  href: string
  span?: string
  tone?: 'accent' | 'secondary'
}

const TILES: Tile[] = [
  {
    title: 'Licence terms that are fixed at the moment you buy',
    body:
      'Every issued licence snapshots its own terms. A producer editing a tier next month cannot change an agreement you already executed.',
    takeaway: 'Your agreement cannot be edited after the fact',
    icon: Scale,
    href: '/beats',
    span: 'sm:col-span-2 sm:row-span-2',
    tone: 'accent',
  },
  {
    title: 'Rights records, hash-chained',
    body: 'Each record commits to the one before it, so the chain is tamper-evident.',
    takeaway: 'Tampering shows',
    icon: FileCheck2,
    href: '/app/library',
  },
  {
    title: 'Plays that mean something',
    body: 'A play counts after real listening time, deduplicated per listener. A refresh is not a play.',
    takeaway: 'The number means listening',
    icon: Radio,
    href: '/beats?sort=most_played',
  },
  {
    title: 'A conversation becomes a project',
    body:
      'Send a custom offer in a DM. Accepting it creates the project, its members and its milestones in one transaction.',
    takeaway: 'No setup step to forget',
    icon: Handshake,
    href: '/app/messages',
    span: 'sm:col-span-2',
    tone: 'secondary',
  },
  {
    span: 'sm:col-span-2',
    title: 'Stems, splits and credits',
    body: 'Declared shares are basis points that must total exactly 10000 — no drifting percentages.',
    takeaway: 'Splits always total 100%',
    icon: Waves,
    href: '/app/projects',
  },
  {
    span: 'sm:col-span-2',
    title: 'Money that reconciles',
    body: 'Platform fee plus seller net always equals gross. Asserted at write time, not hoped for.',
    takeaway: 'The books balance by construction',
    icon: Receipt,
    href: '/app/dashboard/sales',
  },
]

export function Bento() {
  return (
    <section className="my-16">
      <div className="heading-rule mb-6">
        <span className="index-numeral">01</span>
        <h2 className="display-lg" style={{ color: 'var(--text-primary)' }}>
          How it holds up
        </h2>
      </div>

      <div className="grid auto-rows-[minmax(9rem,auto)] grid-cols-1 gap-3 sm:grid-cols-4">
        {TILES.map((tile, index) => {
          // The first tile spans 2x2 and was mostly empty air: justify-between
          // pushed its icon to the top and its text to the bottom of a box twice
          // as tall as the rest. It becomes the feature instead — filled in the
          // accent, set in the banner face, so the section has somewhere for the
          // eye to land first.
          const featured = index === 0
          return (
            <TiltCard key={tile.title} className={tile.span}>
              <Link
                href={tile.href}
                className={`bento-tile flex h-full flex-col p-5 ${featured ? 'bento-tile--feature justify-end' : 'justify-between'}`}
              >
                {/* Numbered, so the section reads as a set of claims rather than
                    as a wall of equal boxes. */}
                <span className="bento-index" aria-hidden>
                  {String(index + 1).padStart(2, '0')}
                </span>

                <span
                  className="bento-icon"
                  style={
                    featured
                      ? undefined
                      : { color: tile.tone === 'secondary' ? 'var(--secondary)' : 'var(--accent)' }
                  }
                >
                  <tile.icon className={featured ? 'size-7' : 'size-5'} />
                </span>

                <div className={featured ? 'mt-5' : 'mt-6'}>
                  <h3 className={featured ? 'bento-feature-title' : 'text-base leading-snug font-semibold text-balance'}>
                    {tile.title}
                  </h3>
                  <p className={`mt-2 text-sm ${featured ? 'bento-feature-body' : ''}`}>
                    {tile.body}
                  </p>
                  {/* The consequence, set apart by a rule. A tile that only
                      states a mechanism leaves the reader to work out why it
                      matters; this says it. */}
                  <p className="bento-takeaway">
                    <span aria-hidden>→</span>
                    {tile.takeaway}
                  </p>
                </div>
              </Link>
            </TiltCard>
          )
        })}
      </div>
    </section>
  )
}
