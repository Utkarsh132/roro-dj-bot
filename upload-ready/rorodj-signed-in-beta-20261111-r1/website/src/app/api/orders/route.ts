import { json, readQuery, requireAuthed, route } from '@/lib/api'
import { strictObject, z } from '@/lib/validation'
import { listOrdersForBuyer, listSalesForSeller } from '@/server/services/order-service'

const ORDER_STATUSES = [
  'NEW',
  'AWAITING_PAYMENT',
  'PAID',
  'PROCESSING',
  'DELIVERED',
  'COMPLETED',
  'DISPUTED',
  'REFUNDED',
  'CANCELLED',
  'FAILED',
] as const

const querySchema = strictObject({
  /** `purchases` (default) lists what you bought; `sales` what you sold. */
  view: z.enum(['purchases', 'sales']).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  cursor: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
})

export const GET = route(async (request) => {
  const query = readQuery(request, querySchema)
  const actor = await requireAuthed()

  // Both listings are scoped to the session's own id inside the service; the
  // `view` flag chooses a side of the marketplace, not whose orders to read.
  const input = { status: query.status, cursor: query.cursor, limit: query.limit }
  return json(
    query.view === 'sales'
      ? await listSalesForSeller(actor, input)
      : await listOrdersForBuyer(actor, input),
  )
})
