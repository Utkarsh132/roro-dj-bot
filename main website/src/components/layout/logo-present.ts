import 'server-only'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { cache } from 'react'
import { LOGO_PATH } from './wordmark'

/**
 * Is the brand logo actually on disk?
 *
 * The masked wordmark takes its shape from the file's alpha channel, so a
 * missing file does not degrade to a broken image — it renders as an invisible
 * box, and the site silently loses its name. Checking first means the type-set
 * fallback is used instead, which is a complete mark in its own right.
 *
 * `cache` keeps this to one stat per request rather than one per render of the
 * nav, and the result is stable for the life of a deploy because the file is
 * part of the build output.
 */
export const logoExists = cache(async (): Promise<boolean> => {
  try {
    await access(path.join(process.cwd(), 'public', LOGO_PATH.replace(/^\//, '')))
    return true
  } catch {
    return false
  }
})
