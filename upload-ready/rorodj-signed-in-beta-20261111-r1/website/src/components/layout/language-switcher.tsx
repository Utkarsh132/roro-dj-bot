'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Languages } from 'lucide-react'
import { LOCALES, LOCALE_LABELS, type Locale } from '@/lib/i18n/config'
import { setLocale } from '@/app/actions/set-locale'

/**
 * Language switcher.
 *
 * A real <select> rather than a custom dropdown: it is keyboard accessible,
 * screen-reader labelled and native on mobile for free, and a language picker
 * is not the place to reinvent any of that.
 *
 * The choice is written by a server action and the router refreshed, so the
 * whole tree — including server components that read the dictionary — comes
 * back in the new language rather than only the parts React happens to own.
 */
export function LanguageSwitcher({ locale, label }: { locale: Locale; label: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  function choose(next: string) {
    startTransition(async () => {
      await setLocale(next)
      router.refresh()
    })
  }

  return (
    <div className="relative flex items-center">
      <Languages
        aria-hidden
        className="pointer-events-none absolute left-2 size-3.5"
        style={{ color: 'var(--text-muted)' }}
      />
      <label htmlFor="locale-switcher" className="visually-hidden">
        {label}
      </label>
      <select
        id="locale-switcher"
        value={locale}
        disabled={pending}
        onChange={(event) => choose(event.target.value)}
        className="cursor-pointer appearance-none rounded-[var(--radius-pill)] border py-1.5 pr-2.5 pl-7 text-xs font-medium outline-none"
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: 'var(--surface-inset)',
          color: 'var(--text-secondary)',
          opacity: pending ? 0.6 : 1,
        }}
      >
        {LOCALES.map((value) => (
          <option key={value} value={value}>
            {LOCALE_LABELS[value]}
          </option>
        ))}
      </select>
    </div>
  )
}
