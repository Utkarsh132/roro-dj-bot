import Link from 'next/link'
import { getDictionary } from '@/lib/i18n/server'
import type { Metadata } from 'next'
import { AuthField, AuthForm } from '@/components/auth/auth-form'

export const metadata: Metadata = { title: 'Verify your email' }

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function VerifyEmailPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const params = await searchParams
  const token = (Array.isArray(params.token) ? params.token[0] : params.token) ?? ''

  if (token) {
    return (
      <>
        <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
          Verify your email
        </h1>
        <p className="mt-1 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.misc.verifyConfirm}
        </p>
        <AuthForm
          action="/api/auth/verify-email"
          submitLabel="Verify email"
          pendingLabel="Verifying…"
          successMessage="Your email is verified. You can sign in now."
          footer={
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
                Go to sign in
              </Link>
            </p>
          }
        >
          <input type="hidden" name="token" value={token} />
        </AuthForm>
      </>
    )
  }

  return (
    <>
      {/* Code entry first. The link is the fallback here, not the other way
          round: on a phone the mail app and the browser are separate contexts,
          and typing six digits beats round-tripping through a link. Both routes
          consume the same token, so whichever is used first wins and the other
          simply stops working. */}
      <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
        Enter your code
      </h1>
      <p className="mt-1 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.misc.verifyBody}
      </p>

      <AuthForm
        action="/api/auth/verify-email-code"
        submitLabel="Verify"
        pendingLabel="Checking…"
        successMessage="Your email is verified. You can sign in now."
      >
        <AuthField name="email" label="Email" type="email" autoComplete="email" />
        <AuthField
          name="code"
          label="Six-digit code"
          type="text"
          autoComplete="one-time-code"
          hint="From the email we just sent. It expires, and stops working after a few wrong tries."
        />
      </AuthForm>

      <hr className="my-8" style={{ borderColor: 'var(--border-subtle)' }} />

      <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
        Didn&rsquo;t get it?
      </h2>
      <p className="mt-1 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.misc.verifyResend}
      </p>
      <AuthForm
        action="/api/auth/resend-verification"
        submitLabel="Resend email"
        pendingLabel="Sending…"
        successMessage="If that address needs verifying, a new link is on its way."
        footer={
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
              Back to sign in
            </Link>
          </p>
        }
      >
        <AuthField name="email" label="Email" type="email" autoComplete="email" />
      </AuthForm>
    </>
  )
}
