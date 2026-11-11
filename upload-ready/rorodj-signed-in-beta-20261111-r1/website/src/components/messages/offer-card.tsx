'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { CalendarClock, RefreshCw, Repeat2, ScrollText } from 'lucide-react'
import type { OfferStatus } from '@/generated/prisma'
import { formatMoney, type Currency } from '@/lib/money'
import { Badge, Button, Price, Unavailable, type BadgeTone } from '@/components/ui'
import { sendJson } from '@/components/cart/cart-client'

/**
 * A custom offer, rendered as its own card inside the thread.
 *
 * An offer is a commercial commitment, so it never looks like a chat bubble:
 * price, delivery, revisions, the milestone plan and the expiry are all on the
 * card, because accepting creates a project and its milestones in one
 * transaction and the person clicking Accept must be able to see what they are
 * agreeing to.
 *
 * Accept, Decline and Withdraw call the routes that exist. Countering does not
 * have a route yet, so it is shown as unavailable rather than as a button that
 * would quietly do nothing.
 */

export interface OfferMilestone {
  title: string
  description?: string | null
  amountMinor: number
  dueInDays?: number | null
}

export interface OfferCardData {
  id: string
  title: string
  description: string
  priceMinor: number
  currency: Currency
  deliveryDays: number
  revisions: number
  milestonePlan: OfferMilestone[]
  licensingRequirements: string | null
  status: OfferStatus
  /** Pre-formatted server-side; the card must not depend on the client clock. */
  expiresLabel: string
  expired: boolean
  viewerIsRecipient: boolean
  viewerIsSender: boolean
  senderName: string
}

const STATUS_TONE: Record<OfferStatus, BadgeTone> = {
  SENT: 'accent',
  ACCEPTED: 'success',
  DECLINED: 'danger',
  COUNTERED: 'secondary',
  WITHDRAWN: 'neutral',
  EXPIRED: 'warning',
}

const STATUS_LABEL: Record<OfferStatus, string> = {
  SENT: 'Awaiting response',
  ACCEPTED: 'Accepted',
  DECLINED: 'Declined',
  COUNTERED: 'Countered',
  WITHDRAWN: 'Withdrawn',
  EXPIRED: 'Expired',
}

export function OfferCard({ offer }: { offer: OfferCardData }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const open = offer.status === 'SENT' && !offer.expired
  const planTotal = offer.milestonePlan.reduce((sum, item) => sum + item.amountMinor, 0)

  function run(path: string, body: unknown, label: string) {
    setError(null)
    startTransition(async () => {
      try {
        await sendJson(path, 'POST', body)
        setDone(label)
        router.refresh()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'That did not work. Please try again.')
      }
    })
  }

  return (
    <article
      className="rounded-[var(--radius-card)] border p-4"
      style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--surface-raised)' }}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-wide uppercase" style={{ color: 'var(--accent)' }}>
            Custom offer from {offer.senderName}
          </p>
          <h3 className="mt-1 text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            {offer.title}
          </h3>
        </div>
        <Badge label={STATUS_LABEL[offer.status]} tone={STATUS_TONE[offer.status]} size="sm" />
      </header>

      <p className="mt-2 text-sm break-words whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
        {offer.description}
      </p>

      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Price
          </dt>
          <dd className="mt-0.5">
            <Price amountMinor={offer.priceMinor} currency={offer.currency} size="md" tone="accent" compact />
          </dd>
        </div>
        <div>
          <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Delivery
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {offer.deliveryDays} days
          </dd>
        </div>
        <div>
          <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Revisions
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {offer.revisions}
          </dd>
        </div>
        <div>
          <dt className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Expires
          </dt>
          <dd
            className="mt-0.5 flex items-center gap-1 text-sm font-semibold"
            style={{ color: offer.expired ? 'var(--color-danger-600)' : 'var(--text-primary)' }}
          >
            <CalendarClock aria-hidden="true" className="size-3.5" />
            {offer.expiresLabel}
          </dd>
        </div>
      </dl>

      {offer.milestonePlan.length > 0 ? (
        <section className="mt-4">
          <h4 className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            Milestone plan
          </h4>
          <ol className="mt-2 flex flex-col gap-1.5">
            {offer.milestonePlan.map((item, index) => (
              <li
                key={`${item.title}-${index}`}
                className="flex items-start justify-between gap-3 rounded-[var(--radius-control)] px-3 py-2"
                style={{ backgroundColor: 'var(--surface-inset)' }}
              >
                <span className="min-w-0">
                  <span className="block text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {index + 1}. {item.title}
                  </span>
                  {item.description ? (
                    <span className="mt-0.5 block text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {item.description}
                    </span>
                  ) : null}
                  {item.dueInDays != null ? (
                    <span className="mt-0.5 block text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                      Due {item.dueInDays} days in
                    </span>
                  ) : null}
                </span>
                <Price amountMinor={item.amountMinor} currency={offer.currency} size="sm" compact />
              </li>
            ))}
          </ol>
          <p className="mt-1.5 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            Plan totals {formatMoney(planTotal, offer.currency)} — the same as the offer price.
          </p>
        </section>
      ) : null}

      {offer.licensingRequirements ? (
        <section className="mt-4">
          <h4
            className="flex items-center gap-1.5 text-xs font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            <ScrollText aria-hidden="true" className="size-3.5" />
            Licensing requirements
          </h4>
          <p className="mt-1 text-xs break-words whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
            {offer.licensingRequirements}
          </p>
        </section>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-xs" style={{ color: 'var(--color-danger-600)' }}>
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="mt-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
          {done}
        </p>
      ) : null}

      {open && offer.viewerIsRecipient ? (
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              isLoading={pending}
              onClick={() => run(`/api/offers/${offer.id}/accept`, undefined, 'Offer accepted — the project has been created.')}
            >
              Accept offer
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => run(`/api/offers/${offer.id}/decline`, {}, 'Offer declined.')}
            >
              Decline
            </Button>
          </div>
          <Unavailable
            label="Counter offer"
            reason="Countering needs a route that can send the revised terms back; accepting or declining works today, and you can reply in the thread with what you would change."
            variant="inline"
          >
            <span className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border px-3 text-xs font-semibold">
              <Repeat2 aria-hidden="true" className="size-3.5" />
              Counter
            </span>
          </Unavailable>
        </div>
      ) : null}

      {open && offer.viewerIsSender ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            isLoading={pending}
            leadingIcon={<RefreshCw aria-hidden="true" className="size-3.5" />}
            onClick={() => run(`/api/offers/${offer.id}/withdraw`, undefined, 'Offer withdrawn.')}
          >
            Withdraw offer
          </Button>
        </div>
      ) : null}

      {offer.status === 'ACCEPTED' ? (
        <Link
          href="/app/projects"
          className="mt-4 inline-flex h-9 items-center rounded-[var(--radius-control)] border px-3 text-xs font-semibold"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          Open projects
        </Link>
      ) : null}
    </article>
  )
}
