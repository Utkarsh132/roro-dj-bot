import 'server-only'
import { cookies, headers } from 'next/headers'
import { cache } from 'react'
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, negotiateLocale, type Locale } from './config'
import { en, type Dictionary } from './dictionaries/en'
import { de } from './dictionaries/de'
import { tr } from './dictionaries/tr'

/**
 * Server-side locale resolution.
 *
 * Order: an explicit choice wins, then the browser's Accept-Language, then
 * English. A visitor who has picked a language must keep it even if their
 * browser disagrees — overriding a stated preference with a header is the kind
 * of "helpfulness" that makes a site feel broken.
 *
 * `cache` keeps this to one resolution per request, so the nav, the footer and
 * the page body cannot disagree about the language mid-render.
 */

const DICTIONARIES: Record<Locale, Dictionary> = { en, de, tr }

export const getLocale = cache(async (): Promise<Locale> => {
  const store = await cookies()
  const chosen = store.get(LOCALE_COOKIE)?.value
  if (isLocale(chosen)) return chosen

  const headerList = await headers()
  return negotiateLocale(headerList.get('accept-language'))
})

export const getDictionary = cache(async (): Promise<Dictionary> => {
  const locale = await getLocale()
  return DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE]
})

/** For callers that already know the locale — avoids a second cookie read. */
export function dictionaryFor(locale: Locale): Dictionary {
  return DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE]
}
