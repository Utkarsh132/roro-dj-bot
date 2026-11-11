import Link from 'next/link'
import { getDictionary } from '@/lib/i18n/server'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { EnrolmentWizard } from '@/components/auth/enrolment-wizard'

export const metadata: Metadata = { title: 'Create an account' }

export default async function SignUpPage() {
  const t = await getDictionary()
  const user = await getCurrentUser()
  if (user) redirect('/feed')

  return (
    <>
      <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
        {t.auth.joinTitle}
      </h1>
      <p className="mt-1 mb-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.auth.joinSubtitle}
      </p>

      <EnrolmentWizard t={t.auth} />

      <p className="mt-6 text-sm" style={{ color: 'var(--text-secondary)' }}>
        {t.auth.haveAccount}{' '}
        <Link href="/signin" className="underline" style={{ color: 'var(--accent)' }}>
          {t.auth.signIn}
        </Link>
      </p>
    </>
  )
}
