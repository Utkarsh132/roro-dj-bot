import Link from 'next/link'
import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { SessionList } from '@/components/settings/session-list'
import { ProfileImages } from '@/components/settings/profile-images'
import { PrivacyToggle } from '@/components/settings/privacy-toggle'
import { resolveAssetUrls } from '@/lib/asset-url'
import { ProfileForm, NotificationForm, PasswordForm, DeactivationForm } from '@/components/settings/account-forms'
import { getPreferences } from '@/server/services/notification-service'

export const metadata: Metadata = { title: 'Settings' }
export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
  const t = await getDictionary()
  const user = await getCurrentUser()

  if (!user) {
    return (
      <main id="main" className="mx-auto w-full max-w-2xl px-4 py-12 sm:px-6">
        <h1 className="text-2xl font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          Settings
        </h1>
        <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
          <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
            Sign in
          </Link>{' '}
          to manage your account.
        </p>
      </main>
    )
  }

  const [profile, preferences, sessions] = await Promise.all([
    db.profile.findUnique({
      where: { userId: user.id },
      select: {
        tagline: true,
        bio: true,
        timezone: true,
        instruments: true,
        skills: true,
        languages: true,
        responseTimeHours: true,
        availabilityNote: true,
        city: true,
        country: true,
        availability: true,
        genres: true,
        avatarAssetId: true,
        bannerAssetId: true,
        isPrivate: true,
      },
    }),
    getPreferences(user),
    db.session.findMany({
      where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { id: true, userAgent: true, createdAt: true, lastUsedAt: true },
    }),
  ])

  const imageUrls = await resolveAssetUrls([profile?.avatarAssetId, profile?.bannerAssetId])

  return (
    <main id="main" className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
        Settings
      </h1>
      <p className="mt-1 mb-8 text-sm" style={{ color: 'var(--text-secondary)' }}>
        Signed in as {user.displayName} (@{user.handle}).
      </p>

      <Panel title={t.account.accountPanel}>
        <Row label={t.account.displayName} value={user.displayName} />
        <Row label={t.account.handle} value={`@${user.handle}`} />
        <Row label={t.account.email} value={user.email} />
        <Row
          label={t.account.emailVerified}
          value={user.emailVerifiedAt ? user.emailVerifiedAt.toLocaleDateString('en-GB') : 'Not verified'}
        />
        <Row label={t.account.accountType} value={user.role.toLowerCase()} />
        {user.staffRole ? <Row label={t.account.staffRole} value={user.staffRole.toLowerCase()} /> : null}
      </Panel>

      <Panel title={t.account.privacyPanel}>
        <PrivacyToggle initial={profile?.isPrivate ?? false} />
      </Panel>

      <Panel title={t.account.imagesPanel}>
        <ProfileImages
          avatarUrl={profile?.avatarAssetId ? (imageUrls.get(profile.avatarAssetId) ?? null) : null}
          coverUrl={profile?.bannerAssetId ? (imageUrls.get(profile.bannerAssetId) ?? null) : null}
        />
      </Panel>

      <Panel title="Profile">
        <ProfileForm initial={{
          displayName: user.displayName, handle: user.handleDisplay,
          tagline: profile?.tagline ?? null, bio: profile?.bio ?? null,
          city: profile?.city ?? null, country: profile?.country ?? null, timezone: profile?.timezone ?? null,
          genres: profile?.genres ?? [], instruments: profile?.instruments ?? [], skills: profile?.skills ?? [], languages: profile?.languages ?? [],
          responseTimeHours: profile?.responseTimeHours ?? null, availability: profile?.availability ?? 'AVAILABLE', availabilityNote: profile?.availabilityNote ?? null,
        }} />
      </Panel>

      <Panel title="Notifications">
        <p className="pb-3 text-xs" style={{ color: 'var(--text-muted)' }}>
          Essential mail — verification, password resets, payment confirmations and dispute notices —
          is always sent and cannot be switched off.
        </p>
        <NotificationForm initial={preferences} />
      </Panel>

      <Panel title="Password">
        <PasswordForm />
      </Panel>

      <Panel title="Active sessions">
        <p className="pb-3 text-xs" style={{ color: 'var(--text-muted)' }}>
          Signing out of a session revokes it immediately — the next request it makes is rejected.
        </p>
        <SessionList sessions={sessions.map((s) => ({
          id: s.id,
          userAgent: s.userAgent,
          createdAt: s.createdAt.toISOString(),
          lastUsedAt: s.lastUsedAt.toISOString(),
        }))} />
      </Panel>

      <Panel title="Deactivate account">
        <DeactivationForm />
      </Panel>
    </main>
  )
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section
      className="mb-6 rounded-[var(--radius-card)] border p-4"
      style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
    >
      <h2 className="mb-3 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
        {title}
      </h2>
      {children}
    </section>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t py-2 first:border-t-0" style={{ borderColor: 'var(--border-subtle)' }}>
      <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
        {label}
      </span>
      <span className="text-right text-sm" style={{ color: 'var(--text-primary)' }}>
        {value}
      </span>
    </div>
  )
}
