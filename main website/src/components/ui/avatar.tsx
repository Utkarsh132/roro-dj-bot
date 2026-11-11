'use client'

import { useState } from 'react'
import { cn } from '@/lib/cn'

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'
export type AvatarAvailability = 'available' | 'busy' | 'offline'

export interface AvatarProps {
  /** Used for the alt text and to derive the initials fallback. */
  name: string
  src?: string | null
  size?: AvatarSize
  shape?: 'circle' | 'square'
  availability?: AvatarAvailability
  /** Overrides the default wording announced for the availability dot. */
  availabilityLabel?: string
  className?: string
}

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: 'size-6 text-[0.5625rem]',
  sm: 'size-8 text-[0.6875rem]',
  md: 'size-10 text-sm',
  lg: 'size-12 text-base',
  xl: 'size-16 text-xl',
}

const DOT_CLASSES: Record<AvatarSize, string> = {
  xs: 'size-2 border',
  sm: 'size-2.5 border',
  md: 'size-3 border-2',
  lg: 'size-3.5 border-2',
  xl: 'size-4 border-2',
}

const AVAILABILITY: Record<AvatarAvailability, { color: string; label: string }> = {
  available: { color: 'var(--color-success-500)', label: 'Available' },
  busy: { color: 'var(--color-warning-500)', label: 'Busy' },
  offline: { color: 'var(--text-muted)', label: 'Offline' },
}

/** "Nina Okoro" -> "NO", "roro" -> "RO". Never more than two glyphs. */
function initialsFrom(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase()
  return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase()
}

export function Avatar({
  name,
  src,
  size = 'md',
  shape = 'circle',
  availability,
  availabilityLabel,
  className,
}: AvatarProps) {
  // A broken image URL must fall back to initials rather than a broken-image
  // glyph, so the load failure has to be observed on the client.
  const [failed, setFailed] = useState(false)
  const showImage = Boolean(src) && !failed
  const radius = shape === 'circle' ? 'rounded-full' : 'rounded-[var(--radius-control)]'
  const dot = availability ? AVAILABILITY[availability] : null

  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      <span
        className={cn(
          'inline-flex items-center justify-center overflow-hidden font-semibold select-none',
          'border',
          radius,
          SIZE_CLASSES[size],
        )}
        style={{
          backgroundColor: 'var(--surface-inset)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
        }}
      >
        {showImage ? (
          // Avatars come from arbitrary remote hosts at display size already,
          // so next/image's optimiser would only add a round trip.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src ?? undefined}
            alt={name}
            width={64}
            height={64}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
            onError={() => setFailed(true)}
          />
        ) : (
          <span aria-hidden="true">{initialsFrom(name)}</span>
        )}
        {showImage ? null : <span className="visually-hidden">{name}</span>}
      </span>

      {dot ? (
        <>
          <span
            aria-hidden="true"
            className={cn(
              'absolute right-0 bottom-0 rounded-full',
              DOT_CLASSES[size],
            )}
            style={{ backgroundColor: dot.color, borderColor: 'var(--surface-raised)' }}
          />
          <span className="visually-hidden">{availabilityLabel ?? dot.label}</span>
        </>
      ) : null}
    </span>
  )
}
