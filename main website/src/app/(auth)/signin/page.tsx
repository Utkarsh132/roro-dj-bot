import Link from 'next/link'
import { getDictionary } from '@/lib/i18n/server'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { safeRedirect } from '@/lib/validation'
import { AuthField, AuthForm } from '@/components/auth/auth-form'

export const metadata: Metadata = { title: 'Sign in' }

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

export default async function SignInPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const user = await getCurrentUser()
  // Already signed in: straight to the feed, not the sales page. Someone with
  // an account has been converted; showing them the pitch again is the thing
  // that makes a product feel like a brochure.
  if (user) redirect('/feed')

  const params = await searchParams
  const nextParam = Array.isArray(params.next) ? params.next[0] : params.next
  // Never trust `?next=` — an absolute or protocol-relative value here is an
  // open redirect, so it is clamped to a same-site path.
  // Default landing after sign-in is the feed, matching every social product:
  // you land in what the people you follow have made, not on the front door.
  // An explicit ?next= still wins, so a visitor sent to sign in from a
  // specific page returns to it.
  const redirectTo = safeRedirect(nextParam, '/feed')

  return (
    <>
      <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
        {t.auth.signInTitle}
      </h1>
      <p className="mt-1 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.auth.signInBlurb}
      </p>

      <AuthForm
        action="/api/auth/signin"
        submitLabel={t.auth.signInSubmit}
        pendingLabel={t.auth.signInPending}
        redirectTo={redirectTo}
        footer={
          <div className="flex flex-col gap-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
            <Link href="/forgot-password" className="underline" style={{ color: 'var(--accent)' }}>
              {t.auth.forgotLink}
            </Link>
            <p>
              {t.auth.newHere}{' '}
              <Link href="/signup" className="underline" style={{ color: 'var(--accent)' }}>
                {t.auth.createAccount}
              </Link>
            </p>
          </div>
        }
      >
        <AuthField name="email" label={t.auth.email} type="email" autoComplete="email" />
        <AuthField name="password" label={t.auth.password} type="password" autoComplete="current-password" />
      </AuthForm>

    </>
  )
}
