/**
 * Idempotency for the commercial and collaboration stages.
 *
 * Orders, projects, messages and rights records have no natural key that a
 * demo dataset can upsert on (an order number is generated, not chosen), so the
 * stages that create them own their rows outright and clear them first.
 * Deleting is scoped to the seeded demo accounts: a re-seed must never touch a
 * row that belongs to anyone else, even in a shared database.
 *
 * The order below is the reverse of the creation order. Several foreign keys
 * are `SetNull` rather than `Cascade` (a rights record deliberately outlives the
 * licence it documents), so relying on cascades alone would leave detached rows
 * behind and the second run's counts would not match the first's.
 */

import type { Db } from './context'

export async function clearCommercialData(db: Db, userIds: string[]): Promise<void> {
  const owned = { in: userIds }

  // Rights first: RightsRecord.licenceId/projectId are SetNull, so deleting the
  // licence or project would orphan the record instead of removing it.
  await db.rightsRecord.deleteMany({ where: { number: { startsWith: 'RR-2026-' } } })
  await db.rightsHolder.deleteMany({ where: { declaredById: owned } })

  await db.review.deleteMany({ where: { authorId: owned } })
  await db.dispute.deleteMany({ where: { raisedById: owned } })
  await db.copyrightReport.deleteMany({ where: { reporterId: owned } })

  // Licences before order items, and both before projects.
  await db.licence.deleteMany({ where: { issuerId: owned } })
  // Cascades ProjectMember, Milestone, Deliverable, ProjectFile and the
  // milestone-funding Payments hanging off them.
  await db.project.deleteMany({ where: { clientId: owned } })
  // Cascades OrderItem and the order's Payment.
  await db.order.deleteMany({ where: { buyerId: owned } })

  // Cascades ConversationMember, Message, MessageAttachment and CustomOffer.
  await db.conversation.deleteMany({ where: { members: { some: { userId: owned } } } })
  await db.customOffer.deleteMany({ where: { senderId: owned } })

  await db.notification.deleteMany({ where: { userId: owned } })
  await db.analyticsEvent.deleteMany({ where: { userId: owned } })
  await db.dailyStat.deleteMany({ where: { userId: owned } })
  await db.profileView.deleteMany({ where: { visitorKey: { startsWith: 'seed:' } } })
}
