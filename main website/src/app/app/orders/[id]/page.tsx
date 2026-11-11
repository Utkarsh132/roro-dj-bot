import Link from 'next/link'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth'
import { isCurrency, type Currency } from '@/lib/money'
import { canTransition, getOrder, type OrderDetail } from '@/server/services/order-service'
import { Price, Unavailable } from '@/components/ui'
import { StatusBadge } from '@/components/dashboard/status-badge'
import {
  AccessNotice,
  ActionNotice,
  DefinitionRow,
  PageHeader,
  Panel,
  PrivacyNote,
  Shell,
  first,
} from '@/components/dashboard/shell'
import { setOrderStatusAction } from '../actions'

export const metadata: Metadata = {
  title: 'Order',
  description: 'One order: its lines, payments and status.',
}

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function dateTimeLabel(value: Date | null): string {
  return value
    ? value.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—'
}

function currencyOf(value: string): Currency {
  return isCurrency(value) ? value : 'EUR'
}

export default async function OrderDetailPage({ params, searchParams }: PageProps) {
  const { id } = await params
  const search = await searchParams
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <PageHeader title="Order" />
        <AccessNotice
          title="Sign in to see this order"
          description="An order is readable only by its buyer, by a seller of one of its lines, and by RORO support."
          primaryHref="/signin"
          primaryLabel="Sign in"
        />
      </Shell>
    )
  }

  let detail: OrderDetail
  try {
    detail = await getOrder(actor, id)
  } catch {
    return (
      <Shell>
        <PageHeader title="Order" />
        <AccessNotice
          title="Order not found"
          description="This order does not exist, or it is not one of yours. Orders are only visible to their buyer, to a seller of one of their lines, and to RORO support."
          primaryHref="/app/orders"
          primaryLabel="Back to orders"
        />
      </Shell>
    )
  }

  const { order, items, payments, isSellerView } = detail
  const currency = currencyOf(order.currency)
  const isBuyer = order.buyerId === actor.id
  const notice = first(search.notice)

  const canDeliver = isSellerView && canTransition(order.status, 'DELIVERED')
  const canComplete = isBuyer && canTransition(order.status, 'COMPLETED')
  const sellerNet = items.reduce((total, item) => total + item.sellerNetMinor, 0)

  return (
    <Shell>
      <PageHeader
        title={`Order ${order.number}`}
        description={
          isSellerView
            ? 'Your lines on this order. Another seller’s lines and the buyer’s payment details are not loaded.'
            : 'Everything on this order, as recorded at checkout.'
        }
        actions={<StatusBadge status={order.status} size="md" />}
      />

      <ActionNotice notice={notice} />

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Panel title="Line items" description={`${items.length} line${items.length === 1 ? '' : 's'} on this order.`}>
          <ul className="grid gap-3">
            {items.map((item) => (
              <li
                key={item.id}
                className="rounded-[var(--radius-control)] border p-3"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                      {item.track ? (
                        <Link href={`/beats/${item.track.slug}`} className="underline">
                          {item.titleSnapshot}
                        </Link>
                      ) : (
                        item.titleSnapshot
                      )}
                    </p>
                    <p className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                      {item.option ? `${item.option.name}${item.option.includesStems ? ' · stems included' : ''}` : null}
                      {item.servicePackage ? `${item.servicePackage.service.title} · ${item.servicePackage.name}` : null}
                      {item.quantity > 1 ? ` · ×${item.quantity}` : ''}
                      {!isSellerView ? ` · sold by ${item.seller.displayName}` : ''}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {item.licence ? (
                        <span className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                          Licence {item.licence.number} <StatusBadge status={item.licence.status} />
                        </span>
                      ) : null}
                      {item.project ? (
                        <span className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                          Project {item.project.number} <StatusBadge status={item.project.status} />
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="text-right">
                    <Price amountMinor={item.totalMinor} currency={currencyOf(item.currency)} freeLabel={null} />
                    {isSellerView ? (
                      <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
                        Your net <Price amountMinor={item.sellerNetMinor} currency={currencyOf(item.currency)} size="sm" freeLabel={null} />
                      </p>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>

          {isSellerView ? (
            <PrivacyNote>
              Seller view: only your own lines are queried, so another seller’s prices never reach this page. Buyer
              payment details are not shown to sellers.
            </PrivacyNote>
          ) : null}
        </Panel>

        <div className="grid gap-4">
          <Panel title="Totals" description="As recorded on the order row.">
            <dl>
              {isSellerView ? (
                <>
                  <DefinitionRow label="Your lines, gross">
                    <Price amountMinor={items.reduce((t, i) => t + i.totalMinor, 0)} currency={currency} size="sm" freeLabel={null} />
                  </DefinitionRow>
                  <DefinitionRow label="Your net">
                    <Price amountMinor={sellerNet} currency={currency} size="sm" freeLabel={null} />
                  </DefinitionRow>
                </>
              ) : (
                <>
                  <DefinitionRow label="Subtotal">
                    <Price amountMinor={order.subtotalMinor} currency={currency} size="sm" freeLabel={null} />
                  </DefinitionRow>
                  <DefinitionRow label="Discount">
                    <Price amountMinor={-order.discountMinor} currency={currency} size="sm" freeLabel={null} />
                  </DefinitionRow>
                  <DefinitionRow label={`Tax${order.taxRateBps ? ` (${(order.taxRateBps / 100).toFixed(2)}%)` : ''}`}>
                    <Price amountMinor={order.taxMinor} currency={currency} size="sm" freeLabel={null} />
                  </DefinitionRow>
                  <DefinitionRow label="Total">
                    <Price amountMinor={order.totalMinor} currency={currency} freeLabel={null} />
                  </DefinitionRow>
                </>
              )}
            </dl>
          </Panel>

          <Panel title="Timeline" description="Timestamps from the order row.">
            <dl>
              <DefinitionRow label="Placed">{dateTimeLabel(order.placedAt ?? order.createdAt)}</DefinitionRow>
              <DefinitionRow label="Paid">{dateTimeLabel(order.paidAt)}</DefinitionRow>
              <DefinitionRow label="Completed">{dateTimeLabel(order.completedAt)}</DefinitionRow>
              <DefinitionRow label="Refunded">{dateTimeLabel(order.refundedAt)}</DefinitionRow>
            </dl>
          </Panel>

          {payments.length > 0 ? (
            <Panel title="Payments" description="Amounts recorded against this order.">
              <ul className="grid gap-2">
                {payments.map((payment) => (
                  <li key={payment.id} className="flex items-center justify-between gap-3 text-sm">
                    <StatusBadge status={payment.status} />
                    <span className="flex items-center gap-2">
                      <Price amountMinor={payment.amountMinor} currency={currencyOf(payment.currency)} size="sm" freeLabel={null} />
                      {payment.refundedMinor > 0 ? (
                        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          refunded <Price amountMinor={payment.refundedMinor} currency={currencyOf(payment.currency)} size="sm" freeLabel={null} />
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}

          <Panel title="Actions" description="Only transitions this account is actually allowed to make.">
            <div className="grid gap-3">
              {canDeliver ? (
                <form action={setOrderStatusAction} className="grid gap-2">
                  <input type="hidden" name="orderId" value={order.id} />
                  <input type="hidden" name="status" value="DELIVERED" />
                  <label className="text-xs" style={{ color: 'var(--text-muted)' }} htmlFor="deliver-note">
                    Note for the record (optional)
                  </label>
                  <input
                    id="deliver-note"
                    name="note"
                    className="h-9 rounded-[var(--radius-control)] border px-3 text-sm"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-base)', color: 'var(--text-primary)' }}
                  />
                  <button
                    type="submit"
                    className="inline-flex h-9 items-center justify-center rounded-[var(--radius-control)] px-3 text-sm font-semibold"
                    style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                  >
                    Mark delivered
                  </button>
                </form>
              ) : null}

              {canComplete ? (
                <form action={setOrderStatusAction} className="grid gap-2">
                  <input type="hidden" name="orderId" value={order.id} />
                  <input type="hidden" name="status" value="COMPLETED" />
                  <button
                    type="submit"
                    className="inline-flex h-9 items-center justify-center rounded-[var(--radius-control)] border px-3 text-sm font-semibold"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                  >
                    Mark completed
                  </button>
                </form>
              ) : null}

              {!canDeliver && !canComplete ? (
                <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                  There is no transition this account may make from {order.status.toLowerCase()}.
                </p>
              ) : null}

              <Unavailable
                label="Refund this order"
                reason="Refunds are issued by RORO support through the payment provider. No self-service refund endpoint exists, so this control would be a dead button."
                variant="inline"
              />

              {isBuyer ? (
                <Link href="/app/library?section=licences" className="text-sm underline" style={{ color: 'var(--accent)' }}>
                  Downloads and licences live in your library
                </Link>
              ) : null}
            </div>
          </Panel>
        </div>
      </div>
    </Shell>
  )
}
