import Link from 'next/link'
import { MaskedWordmark, TextWordmark } from '@/components/layout/wordmark'
import { logoExists } from '@/components/layout/logo-present'

/** Narrow, centred shell shared by every auth screen. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const hasLogo = await logoExists()
  return (
    <main id="main" className="shell-read flex flex-1 flex-col justify-center py-12">
      {/* The real wordmark, as in the header. This rendered a hand-built
          lowercase "roro" in plain text — a different mark from the one every
          other page shows, and lowercase besides, which contradicts the brand
          rule that RORO is always set in caps. Sign-in is frequently the first
          page a person sees; showing them a different logo there is the one
          place it matters most. */}
      <Link href="/" className="mb-8 flex justify-center" aria-label="RORO music">
        {hasLogo ? (
          <MaskedWordmark className="w-full max-w-[190px]" />
        ) : (
          <TextWordmark />
        )}
      </Link>
      <div
        className="rounded-[var(--radius-card)] border p-6"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--surface-raised)',
          boxShadow: 'var(--shadow-card)',
        }}
      >
        {children}
      </div>
    </main>
  )
}
