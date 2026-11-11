import type { CopyrightStatus } from '@/generated/prisma'

/**
 * The copyright case workflow.
 *
 * Kept out of `admin/actions.ts` because that file is a `'use server'` module,
 * where every export must be an async server action — a shared constant cannot
 * live there. The server action and the screen that renders the buttons import
 * the same map, so the options a reviewer is offered and the transitions the
 * server will accept can never drift apart.
 */

export const COPYRIGHT_TRANSITIONS: Record<CopyrightStatus, readonly CopyrightStatus[]> = {
  SUBMITTED: ['UNDER_REVIEW', 'REJECTED', 'WITHDRAWN'],
  UNDER_REVIEW: ['AWAITING_COUNTER', 'UPHELD', 'REJECTED', 'WITHDRAWN'],
  AWAITING_COUNTER: ['UNDER_REVIEW', 'UPHELD', 'REJECTED', 'WITHDRAWN'],
  // A decided case is not re-decided in place. If new facts arrive, the
  // claimant files again and the new notice carries its own number, so the
  // history of what was decided and when stays readable.
  UPHELD: [],
  REJECTED: [],
  WITHDRAWN: [],
}

export const COPYRIGHT_STATUS_MEANING: Record<CopyrightStatus, string> = {
  SUBMITTED: 'Received. No one has looked at it yet.',
  UNDER_REVIEW: 'A staff reviewer is working through the notice.',
  AWAITING_COUNTER: 'The uploader has been asked to respond before a decision is made.',
  UPHELD: 'Roro accepted the claim. The track may have been taken down.',
  REJECTED: 'Roro did not accept the claim. Nothing was removed on the strength of it.',
  WITHDRAWN: 'The claimant withdrew the notice before it was decided.',
}

export const COPYRIGHT_OPEN_STATUSES: readonly CopyrightStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'AWAITING_COUNTER',
]

export function isCopyrightResolution(status: CopyrightStatus): boolean {
  return COPYRIGHT_TRANSITIONS[status].length === 0
}
