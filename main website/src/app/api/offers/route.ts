import { created, mutation, readJson, requireAuthed, withRateLimit } from '@/lib/api'
import {
  amountMinorSchema,
  currencySchema,
  cuid,
  optionalText,
  strictObject,
  text,
  z,
} from '@/lib/validation'
import { sendCustomOffer } from '@/server/services/offer-service'

/**
 * Send a custom offer into a conversation.
 *
 * A price *is* legitimately client-supplied here — it is the seller quoting
 * their own work, not a buyer naming what they will pay. What is not accepted
 * is `status`, `buyerId`, `sellerId` or a project id: the sender comes from the
 * session, the counterparty from the conversation, and the status is always
 * `SENT`. The milestone plan is re-validated against `priceMinor` by the
 * service, so a plan cannot sum to something other than the offer.
 */
const milestoneSchema = strictObject({
  title: text(120, 2),
  description: optionalText(2_000),
  amountMinor: amountMinorSchema,
  dueInDays: z.number().int().min(1).max(365).nullable().optional(),
})

const bodySchema = strictObject({
  conversationId: cuid,
  title: text(120, 2),
  description: text(5_000, 2),
  priceMinor: amountMinorSchema,
  currency: currencySchema,
  deliveryDays: z.number().int().min(1).max(365),
  revisions: z.number().int().min(0).max(20).optional(),
  serviceId: cuid.nullable().optional(),
  milestonePlan: z.array(milestoneSchema).max(12).optional(),
  licensingRequirements: optionalText(2_000),
  expiresAt: z.coerce
    .date()
    // Evaluated per request, not at module load, so a long-lived process cannot
    // drift into accepting an expiry that has already passed.
    .refine((value) => value.getTime() > Date.now(), 'Choose an expiry in the future.')
    .refine(
      (value) => value.getTime() < Date.now() + 365 * 24 * 60 * 60 * 1000,
      'An offer can stay open for at most a year.',
    ),
})

export const POST = mutation(async (request) => {
  const actor = await requireAuthed()
  await withRateLimit('offer:create', actor.id)

  const { conversationId, ...input } = await readJson(request, bodySchema)
  return created(
    await sendCustomOffer(actor, conversationId, {
      ...input,
      milestonePlan: input.milestonePlan?.map((item) => ({
        title: item.title,
        description: item.description ?? null,
        amountMinor: item.amountMinor,
        dueInDays: item.dueInDays ?? null,
      })),
    }),
  )
})
