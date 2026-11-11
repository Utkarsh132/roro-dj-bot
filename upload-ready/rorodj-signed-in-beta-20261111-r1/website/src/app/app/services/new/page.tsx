import type { Metadata } from 'next'
import { canSell, getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { AccessNotice, PageHeader, Shell } from '@/components/dashboard/shell'
import { ServiceForm } from './service-form'

export const metadata: Metadata = {
  title: 'Offer a service',
  description: 'Create a service listing with packages and put it on sale.',
}

export const dynamic = 'force-dynamic'

/**
 * Categories offered by the picker.
 *
 * `Service.category` is a free string in the schema, so the list is read from
 * what providers already use rather than hard-coded here — a second copy of the
 * taxonomy would drift from the one buyers filter on. The fallbacks only apply
 * to an empty marketplace.
 */
const FALLBACK_CATEGORIES = [
  'Mixing',
  'Mastering',
  'Beat production',
  'Vocal production',
  'Recording',
  'Sound design',
  'Arrangement',
  'Topline writing',
] as const

export default async function NewServicePage() {
  const actor = await getCurrentUser()

  if (!actor) {
    return (
      <Shell>
        <PageHeader title="Offer a service" />
        <AccessNotice
          title="Sign in to create a listing"
          description="A service listing belongs to the account that provides it, so this page needs a signed-in owner."
          primaryHref="/signin?next=/app/services/new"
          primaryLabel="Sign in"
          secondaryHref="/services"
          secondaryLabel="Browse services"
        />
      </Shell>
    )
  }

  if (!canSell(actor)) {
    return (
      <Shell>
        <PageHeader title="Offer a service" />
        <AccessNotice
          title="This needs a seller account"
          description="Selling a service means taking orders and delivering work through RORO, which your account cannot do yet. You can switch in your account settings; nothing you have already bought is affected."
          primaryHref="/app/settings"
          primaryLabel="Open account settings"
          secondaryHref="/services"
          secondaryLabel="Browse services"
        />
      </Shell>
    )
  }

  const rows = await db.service.findMany({
    where: { status: 'ACTIVE', deletedAt: null },
    select: { category: true },
    distinct: ['category'],
    orderBy: { category: 'asc' },
  })

  const categories = rows.length > 0 ? rows.map((row) => row.category) : [...FALLBACK_CATEGORIES]

  return (
    <Shell>
      <PageHeader
        title="Offer a service"
        description="Describe the work, price the packages, and it goes on sale. The listing starts as a draft and is only published once at least one package has a price."
      />
      <ServiceForm categories={categories} currency="EUR" />
    </Shell>
  )
}
