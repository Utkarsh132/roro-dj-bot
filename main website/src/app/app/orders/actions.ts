'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { requireUser } from '@/lib/auth'
import { toAppError } from '@/lib/errors'
import { updateOrderStatus } from '@/server/services/order-service'
import type { OrderStatus } from '@/generated/prisma'

/**
 * The two order transitions a party may make by hand.
 *
 * Everything else — payment, refunds, dispute outcomes — belongs to the payment
 * webhook or to staff, and `updateOrderStatus` refuses it. The action re-checks
 * authorization in the service rather than trusting the form that was rendered.
 */
const ALLOWED: OrderStatus[] = ['DELIVERED', 'COMPLETED']

export async function setOrderStatusAction(formData: FormData): Promise<void> {
  const orderId = String(formData.get('orderId') ?? '')
  const status = String(formData.get('status') ?? '') as OrderStatus
  const note = String(formData.get('note') ?? '').trim()

  let notice: string
  try {
    const actor = await requireUser()
    if (!ALLOWED.includes(status)) {
      throw new Error('That status cannot be set from here.')
    }
    await updateOrderStatus(actor, {
      orderId,
      status,
      ...(note ? { reason: note } : {}),
    })
    notice = `ok:Order marked ${status.toLowerCase()}.`
  } catch (error) {
    notice = `err:${toAppError(error).message}`
  }

  revalidatePath(`/app/orders/${orderId}`)
  redirect(`/app/orders/${orderId}?notice=${encodeURIComponent(notice)}`)
}
