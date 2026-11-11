import Link from 'next/link'

export default function ProfileNotFound() {
  return (
    <main id="main" className="shell-read px-4 py-20 text-center sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
        This profile is not available
      </h1>
      <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
        The handle may have changed, or the account may no longer be public.
      </p>
      <Link
        href="/beats"
        className="mt-6 inline-block rounded-[var(--radius-control)] px-4 py-2 text-sm font-semibold"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
      >
        Browse beats
      </Link>
    </main>
  )
}
