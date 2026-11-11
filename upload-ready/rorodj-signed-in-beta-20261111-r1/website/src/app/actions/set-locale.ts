'use server'

import { cookies } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { isLocale, LOCALE_COOKIE } from '@/lib/i18n/config'

/**
 * Persist a language choice.
 *
 * A server action rather than an API route because the whole page has to
 * re-render in the new language, and an action already gives us that: the
 * cookie is set and the tree revalidated in one round trip.
 *
 * The value is validated against the supported set rather than trusted. It ends
 * up in a cookie read on every request and used to index a dictionary, so an
 * unchecked string is an unchecked key on a server-side lookup.
 *
 * Not httpOnly: it carries no authority, and leaving it readable lets the
 * client mark the active language without a round trip. `lax` is correct — a
 * language preference should survive following a link in from elsewhere.
 */
export async function setLocale(value: string): Promise<void> {
  if (!isLocale(value)) return

  const store = await cookies()
  store.set(LOCALE_COOKIE, value, {
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
    sameSite: 'lax',
    httpOnly: false,
  })

  revalidatePath('/', 'layout')
}
