import Link from 'next/link'
import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import type { OrderStatus } from '@/generated/prisma'
import { canSell, getCurrentUser } from '@/lib/auth'
import { isCurrency, type Currency } from '@/lib/money'
import { listOrdersForBuyer, listSalesForSeller } from '@/server/services/order-service'
import { EmptyState, Price } from '@/components/ui'
import { StatusBadge } from '@/components/dashboard/status-badge'
import {
  AccessNotice,
  Chip,
  PageHeader,
  Panel,
  PrivacyNote,
  SectionNav,
  Shell,
  first,
  hrefWith,
} from '@/components/dashboard/shell'

export const metadata: Metadata = {
  title: 'Orders',
  description: 'Manage the orders you have sold and the purchases you have made.',
}

export const dynamic = 'force-dynamic'

/** The statuses worth filtering on. Cancelled and failed orders are noise here. */
const STATUSES: OrderStatus[] = ['NEW', 'PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED', 'DISPUTED', 'REFUNDED']

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function parseStatus(value: string | undefined): OrderStatus | undefined {
  return STATUSES.includes(value as OrderStatus) ? (value as OrderStatus) : undefined
}

function dateLabel(value: Date | null): string {
  return value
    ? value.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—'
}

function currencyOf(value: string): Currency {
  return isCurrency(value) ? value : 'EUR'
}

export default async function OrdersPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const params = await searchParams
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <PageHeader title={t.account.ordersTitle} />
        <AccessNotice
          title={t.account.signInOrders}
          description="Orders are tied to an account: what you sold, and what you bought. Nothing is readable signed out."
          primaryHref="/signin"
          primaryLabel="Sign in"
          secondaryHref="/beats"
          secondaryLabel="Browse beats"
        />
      </Shell>
    )
  }

  const seller = canSell(actor)
  const requestedView = first(params.view)
  const view = requestedView === 'purchases' || !seller ? 'purchases' : 'sales'
  const status = parseStatus(first(params.status))
  const cursor = first(params.cursor)

  const base = { view: view === 'sales' ? undefined : view, status }
  const nav = [
    ...(seller ? [{ id: 'sales', label: 'Orders you sold', href: hrefWith('/app/orders', { status }) }] : []),
    { id: 'purchases', label: 'Your purchases', href: hrefWith('/app/orders', { view: 'purchases', status }) },
    ...(seller ? [{ id: 'dashboard', label: 'Dashboard', href: '/app/dashboard' }] : []),
  ]

  const filters = (
    <nav aria-label={t.account.orderStatus} className="scroll-x mb-6 flex gap-2 pb-1">
      <Chip href={hrefWith('/app/orders', base, { status: undefined, cursor: undefined })} active={!status}>
        All statuses
      </Chip>
      {STATUSES.map((value) => (
        <Chip
          key={value}
          href={hrefWith('/app/orders', base, { status: value, cursor: undefined })}
          active={status === value}
        >
          {value.charAt(0) + value.slice(1).toLowerCase()}
        </Chip>
      ))}
    </nav>
  )

  if (view === 'purchases') {
    const page = await listOrdersForBuyer(actor, { ...(status ? { status } : {}), ...(cursor ? { cursor } : {}), limit: 20 })

    return (
      <Shell wide>
        <PageHeader
          title="Orders"
          description="Every order placed on your account, newest first. Open one to see its lines, payments and downloads."
        />
        <SectionNav items={nav} current="purchases" />
        {filters}

        {page.items.length === 0 ? (
          <div
            className="rounded-[var(--radius-card)] border"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
          >
            <EmptyState
              title={status ? `No ${status.toLowerCase()} purchases` : 'No purchases yet'}
              description={
                status
                  ? 'No order on your account is in that status right now.'
                  : 'Orders appear here as soon as you check out.'
              }
              action={
                <Link
                  href="/beats"
                  className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                >
                  Browse beats
                </Link>
              }
            />
          </div>
        ) : (
          <Panel title={t.account.purchases} description={`${page.items.length} order${page.items.length === 1 ? '' : 's'} on this page.`}>
            <div className="scroll-x">
              <table className="w-full min-w-[42rem] text-left text-sm">
                <thead>
                  <tr style={{ color: 'var(--text-muted)' }}>
                    <th scope="col" className="pb-2 text-xs font-medium">Order</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Placed</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Items</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Total</th>
                    <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((order) => (
                    <tr key={order.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      <th scope="row" className="py-2 pr-4 font-normal">
                        <Link href={`/app/orders/${order.id}`} className="underline" style={{ color: 'var(--text-primary)' }}>
                          {order.number}
                        </Link>
                      </th>
                      <td className="py-2 pr-4 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                        {dateLabel(order.placedAt ?? order.createdAt)}
                      </td>
                      <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                        {order.items.length} · {order.items.map((item) => item.titleSnapshot).slice(0, 2).join(', ')}
                        {order.items.length > 2 ? '…' : ''}
                      </td>
                      <td className="py-2 pr-4">
                        <Price amountMinor={order.totalMinor} currency={currencyOf(order.currency)} size="sm" freeLabel={null} />
                      </td>
                      <td className="py-2"><StatusBadge status={order.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {page.nextCursor ? (
              <div className="mt-4">
                <Link
                  href={hrefWith('/app/orders', base, { cursor: page.nextCursor })}
                  className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-sm"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                >
                  Older orders
                </Link>
              </div>
            ) : null}
          </Panel>
        )}
      </Shell>
    )
  }

  const page = await listSalesForSeller(actor, { ...(status ? { status } : {}), ...(cursor ? { cursor } : {}), limit: 20 })

  return (
    <Shell wide>
      <PageHeader
        title="Orders"
        description="Line items sold from your catalogue. You see your own lines only — another seller's rows on a shared order are never loaded."
      />
      <SectionNav items={nav} current="sales" />
      {filters}

      {page.items.length === 0 ? (
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            title={status ? `No ${status.toLowerCase()} orders` : 'No sales yet'}
            description={
              status
                ? 'None of your sold lines sit on an order in that status right now.'
                : 'Sold line items appear here once a buyer pays. Unpaid orders are not counted as sales.'
            }
            action={
              <Link href="/app/dashboard" className="text-sm underline" style={{ color: 'var(--accent)' }}>
                Back to the dashboard
              </Link>
            }
          />
        </div>
      ) : (
        <Panel
          title={t.account.sold}
          description={`${page.items.length} line item${page.items.length === 1 ? '' : 's'} on this page.`}
        >
          <div className="scroll-x">
            <table className="w-full min-w-[48rem] text-left text-sm">
              <thead>
                <tr style={{ color: 'var(--text-muted)' }}>
                  <th scope="col" className="pb-2 text-xs font-medium">Order</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Item</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Placed</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Paid</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Gross</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Your net</th>
                  <th scope="col" className="pb-2 text-xs font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((sale) => (
                  <tr key={sale.item.id} className="border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <th scope="row" className="py-2 pr-4 font-normal">
                      <Link href={`/app/orders/${sale.orderId}`} className="underline" style={{ color: 'var(--text-primary)' }}>
                        {sale.orderNumber}
                      </Link>
                    </th>
                    <td className="py-2 pr-4" style={{ color: 'var(--text-secondary)' }}>
                      {sale.item.titleSnapshot}
                      {sale.item.option ? ` · ${sale.item.option.name}` : ''}
                    </td>
                    <td className="py-2 pr-4 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{dateLabel(sale.placedAt)}</td>
                    <td className="py-2 pr-4 tabular-nums" style={{ color: 'var(--text-secondary)' }}>{dateLabel(sale.paidAt)}</td>
                    <td className="py-2 pr-4">
                      <Price amountMinor={sale.item.totalMinor} currency={currencyOf(sale.item.currency)} size="sm" freeLabel={null} />
                    </td>
                    <td className="py-2 pr-4">
                      <Price amountMinor={sale.item.sellerNetMinor} currency={currencyOf(sale.item.currency)} size="sm" freeLabel={null} />
                    </td>
                    <td className="py-2"><StatusBadge status={sale.orderStatus} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <PrivacyNote>
            Page totals only: gross and net above are per line. Buyer contact details and message threads are not part of
            order management.
          </PrivacyNote>

          {page.nextCursor ? (
            <div className="mt-4">
              <Link
                href={hrefWith('/app/orders', base, { cursor: page.nextCursor })}
                className="inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-sm"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
              >
                Older sales
              </Link>
            </div>
          ) : null}
        </Panel>
      )}
    </Shell>
  )
}
