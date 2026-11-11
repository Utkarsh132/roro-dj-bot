'use client'

import { useState } from 'react'
import { Check, Share2 } from 'lucide-react'

/**
 * Copy a link to this profile.
 *
 * Uses the native share sheet where there is one — on a phone that is the
 * difference between "copied, now go find where to paste it" and actually
 * sending it to someone, which is the whole point of a share button. Falls
 * back to the clipboard on desktop, where no share sheet exists.
 */
export function ShareProfileButton({ handle }: { handle: string }) {
  const [copied, setCopied] = useState(false)

  async function share() {
    const url = `${window.location.origin}/u/${handle}`
    try {
      if (navigator.share) {
        await navigator.share({ title: `@${handle} on RORO`, url })
        return
      }
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // A cancelled share sheet throws. That is the user changing their mind,
      // not a failure worth reporting back to them.
    }
  }

  return (
    <button type="button" onClick={share} className="profile-action flex-1">
      {copied ? <Check className="size-4" /> : <Share2 className="size-4" />}
      {copied ? 'Copied' : 'Share profile'}
    </button>
  )
}
