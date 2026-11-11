import Link from 'next/link'
import { getDictionary } from '@/lib/i18n/server'
import type { Metadata } from 'next'
import { AuthField, AuthForm } from '@/components/auth/auth-form'

export const metadata: Metadata = { title: 'Reset your password' }

export default async function ForgotPasswordPage() {
  const t = await getDictionary()
  return (
    <>
      <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
        Reset your password
      </h1>
      <p className="mt-1 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        Enter your email address and we will send a reset link.
      </p>

      <AuthForm
        action="/api/auth/request-password-reset"
        submitLabel={t.auth.forgotSubmit}
        pendingLabel={t.auth.forgotPending}
        // The endpoint answers identically whether or not the address exists,
        // so this confirmation must not imply an account was found.
        successMessage={t.auth.forgotSuccess}
        footer={
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
              Back to sign in
            </Link>
          </p>
        }
      >
        <AuthField name="email" label={t.auth.email} type="email" autoComplete="email" />
      </AuthForm>
    </>
  )
}
