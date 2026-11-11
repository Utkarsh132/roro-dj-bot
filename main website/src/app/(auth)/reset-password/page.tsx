import Link from 'next/link'
import { getDictionary } from '@/lib/i18n/server'
import type { Metadata } from 'next'
import { AuthField, AuthForm } from '@/components/auth/auth-form'

export const metadata: Metadata = { title: 'Choose a new password' }

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function ResetPasswordPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const params = await searchParams
  const token = (Array.isArray(params.token) ? params.token[0] : params.token) ?? ''

  if (!token) {
    return (
      <>
        <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
          This reset link is incomplete
        </h1>
        <p className="mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
          Open the link from your email, or{' '}
          <Link href="/forgot-password" className="underline" style={{ color: 'var(--accent)' }}>
            request a new one
          </Link>
          .
        </p>
      </>
    )
  }

  return (
    <>
      <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
        {t.auth.resetTitle}
      </h1>
      <p className="mt-1 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.auth.resetBlurb}
      </p>

      <AuthForm
        action="/api/auth/reset-password"
        submitLabel={t.auth.resetSubmit}
        pendingLabel={t.auth.resetPending}
        successMessage={t.auth.resetSuccess}
        footer={
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
              {t.auth.backToSignIn}
            </Link>
          </p>
        }
      >
        <input type="hidden" name="token" value={token} />
        <AuthField
          name="newPassword"
          label={t.auth.newPassword}
          type="password"
          autoComplete="new-password"
          hint={t.auth.passwordHint}
        />
      </AuthForm>
    </>
  )
}
