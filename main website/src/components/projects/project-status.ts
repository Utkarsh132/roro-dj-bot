import type { MilestoneStatus, ProjectStatus } from '@/generated/prisma'
import type { BadgeTone } from '@/components/ui'

/**
 * Status vocabulary shared by the project list and the project detail page.
 *
 * Both screens name a status the same way, because a project that reads
 * "In review" in one place and "Submitted" in another is two different stories
 * about the same row.
 */

export const PROJECT_STATUS_TONE: Record<ProjectStatus, BadgeTone> = {
  REQUESTED: 'neutral',
  ACCEPTED: 'secondary',
  ACTIVE: 'accent',
  IN_REVIEW: 'warning',
  DELIVERED: 'secondary',
  COMPLETED: 'success',
  CANCELLED: 'neutral',
  DISPUTED: 'danger',
}

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  REQUESTED: 'Requested',
  ACCEPTED: 'Accepted',
  ACTIVE: 'Active',
  IN_REVIEW: 'In review',
  DELIVERED: 'Delivered',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  DISPUTED: 'Disputed',
}

export const MILESTONE_STATUS_TONE: Record<MilestoneStatus, BadgeTone> = {
  PLANNED: 'neutral',
  FUNDED: 'secondary',
  IN_PROGRESS: 'accent',
  SUBMITTED: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  RELEASED: 'success',
  CANCELLED: 'neutral',
}

export const MILESTONE_STATUS_LABEL: Record<MilestoneStatus, string> = {
  PLANNED: 'Planned',
  FUNDED: 'Funded',
  IN_PROGRESS: 'In progress',
  SUBMITTED: 'Submitted',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  RELEASED: 'Released',
  CANCELLED: 'Cancelled',
}
