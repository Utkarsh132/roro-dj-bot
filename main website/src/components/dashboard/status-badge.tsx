import { Badge, type BadgeTone } from '@/components/ui'

/**
 * Status tones in one place, so the same order status never reads as a warning
 * on one screen and a success on another.
 */
const TONES: Record<string, BadgeTone> = {
  // Orders
  NEW: 'neutral',
  AWAITING_PAYMENT: 'warning',
  PAID: 'success',
  PROCESSING: 'accent',
  DELIVERED: 'accent',
  COMPLETED: 'success',
  DISPUTED: 'danger',
  REFUNDED: 'warning',
  CANCELLED: 'neutral',
  FAILED: 'danger',
  // Moderation reports
  OPEN: 'warning',
  REVIEWING: 'accent',
  ACTIONED: 'success',
  DISMISSED: 'neutral',
  // Disputes
  UNDER_REVIEW: 'accent',
  AWAITING_RESPONSE: 'warning',
  RESOLVED_BUYER: 'success',
  RESOLVED_SELLER: 'success',
  RESOLVED_SPLIT: 'success',
  WITHDRAWN: 'neutral',
  // Payouts
  PENDING: 'warning',
  ON_HOLD: 'warning',
  // Accounts
  PENDING_VERIFICATION: 'warning',
  ACTIVE: 'success',
  RESTRICTED: 'warning',
  SUSPENDED: 'danger',
  DEACTIVATED: 'neutral',
  // Licences / projects
  REVOKED: 'danger',
  EXPIRED: 'neutral',
  SUPERSEDED: 'neutral',
  REQUESTED: 'warning',
  ACCEPTED: 'accent',
  IN_REVIEW: 'accent',
  // Payments
  REQUIRES_PAYMENT: 'warning',
  SUCCEEDED: 'success',
  PARTIALLY_REFUNDED: 'warning',
}

export function humaniseStatus(status: string): string {
  const lower = status.toLowerCase().replace(/_/g, ' ')
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

export function StatusBadge({ status, size = 'sm' }: { status: string; size?: 'sm' | 'md' }) {
  return <Badge label={humaniseStatus(status)} tone={TONES[status] ?? 'neutral'} size={size} />
}
