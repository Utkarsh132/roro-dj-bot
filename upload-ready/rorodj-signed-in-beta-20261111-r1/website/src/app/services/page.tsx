import Link from 'next/link'
import type { Metadata } from 'next'
import { getDictionary } from '@/lib/i18n/server'
import { Store } from 'lucide-react'
import type { Availability } from '@/generated/prisma'
import { getCurrentUser } from '@/lib/auth'
import { resolveAssetUrls } from '@/lib/asset-url'
import { db } from '@/lib/db'
import { isCurrency } from '@/lib/money'
import { listServices, SERVICE_SORTS, type ServiceSort } from '@/server/services/service-service'
import { Avatar, Badge, EmptyState, Price, type AvatarAvailability } from '@/components/ui'

export const metadata: Metadata = {
  title: 'Services',
  description: 'Hire producers, engineers, writers and designers on RORO.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/services' },
}

export const dynamic = 'force-dynamic'

const SORT_LABELS: Record<ServiceSort, string> = {
  recent: 'Newest',
  price_asc: 'Price: low to high',
  price_desc: 'Price: high to low',
  popular: 'Most ordered',
}

const AVAILABILITY_DOT: Record<Availability, AvatarAvailability> = {
  AVAILABLE: 'available',
  LIMITED: 'busy',
  UNAVAILABLE: 'offline',
  VACATION: 'offline',
  CUSTOM: 'busy',
}

const AVAILABILITY_LABEL: Record<Availability, string> = {
  AVAILABLE: 'Available',
  LIMITED: 'Limited availability',
  UNAVAILABLE: 'Not taking work',
  VACATION: 'On vacation',
  CUSTOM: 'By arrangement',
}

interface PageProps {
  // Category, genre and sort live in the URL so a filtered marketplace view is
  // shareable and the back button behaves.
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

export default async function ServicesPage({ searchParams }: PageProps) {
  const t = await getDictionary()
  const params = await searchParams
  await getCurrentUser()

  const category = first(params.category)
  const genre = first(params.genre)
  const sortParam = first(params.sort)
  const sort: ServiceSort = SERVICE_SORTS.includes(sortParam as ServiceSort)
    ? (sortParam as ServiceSort)
    : 'recent'

  const page = await listServices({
    ...(category ? { category } : {}),
    ...(genre ? { genres: [genre] } : {}),
    sort,
    limit: 24,
    ...(first(params.cursor) ? { cursor: first(params.cursor) } : {}),
  })

  // Facets come from the listings themselves, so a filter can never point at an
  // empty result set that only exists in a hard-coded list.
  const facets = await db.service.findMany({
    where: { status: 'ACTIVE', deletedAt: null },
    select: { category: true, genres: true },
  })
  const categories = [...new Set(facets.map((row) => row.category))].sort()
  const genres = [...new Set(facets.flatMap((row) => row.genres))].sort()

  const profiles = await db.profile.findMany({
    where: { userId: { in: page.items.map((service) => service.providerId) } },
    select: { userId: true, avatarAssetId: true, availability: true, responseTimeHours: true },
  })
  const profileByUser = new Map(profiles.map((profile) => [profile.userId, profile]))

  const urls = await resolveAssetUrls([
    ...profiles.map((profile) => profile.avatarAssetId),
    ...page.items.map((service) => service.images[0]?.assetId),
  ])

  const buildHref = (overrides: Record<string, string | undefined>): string => {
    const next = new URLSearchParams()
    for (const [key, value] of Object.entries({ category, genre, sort, ...overrides })) {
      if (value && value !== 'recent') next.set(key, value)
    }
    const qs = next.toString()
    return qs ? `/services?${qs}` : '/services'
  }

  return (
    <main id="main" className="shell-wide py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl" style={{ color: 'var(--text-primary)' }}>
          {t.browse.servicesTitle}
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
          {t.browse.servicesBlurb}
        </p>
      </header>

      <div className="scroll-x mb-3 flex gap-2 pb-1">
        <FilterChip href={buildHref({ category: undefined, cursor: undefined })} active={!category}>
          All categories
        </FilterChip>
        {categories.map((value) => (
          <FilterChip
            key={value}
            href={buildHref({ category: value, cursor: undefined })}
            active={category === value}
          >
            {value}
          </FilterChip>
        ))}
      </div>

      <div className="scroll-x mb-3 flex gap-2 pb-1">
        <FilterChip href={buildHref({ genre: undefined, cursor: undefined })} active={!genre}>
          All genres
        </FilterChip>
        {genres.map((value) => (
          <FilterChip key={value} href={buildHref({ genre: value, cursor: undefined })} active={genre === value}>
            {value}
          </FilterChip>
        ))}
      </div>

      <div className="scroll-x mb-6 flex gap-2 pb-1">
        {SERVICE_SORTS.map((value) => (
          <FilterChip key={value} href={buildHref({ sort: value, cursor: undefined })} active={sort === value}>
            {SORT_LABELS[value]}
          </FilterChip>
        ))}
      </div>

      {page.items.length === 0 ? (
        <div
          className="rounded-[var(--radius-card)] border"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
        >
          <EmptyState
            icon={<Store aria-hidden="true" className="size-6" style={{ color: 'var(--text-muted)' }} />}
            title={t.browse.noServicesTitle}
            description="Try another category or clear the genre filter."
            action={
              <Link
                href="/services"
                className="inline-flex h-10 items-center rounded-[var(--radius-control)] px-4 text-sm font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
              >
                Clear filters
              </Link>
            }
          />
        </div>
      ) : (
        <ul className="card-grid gap-4" style={{ ["--card-min" as string]: "20rem" }}>
          {page.items.map((service) => {
            const profile = profileByUser.get(service.providerId)
            const availability = profile?.availability ?? 'AVAILABLE'
            const imageAssetId = service.images[0]?.assetId
            const imageUrl = imageAssetId ? urls.get(imageAssetId) : undefined
            const currency = isCurrency(service.currency) ? service.currency : 'EUR'

            return (
              <li
                key={service.id}
                className="flex flex-col overflow-hidden rounded-[var(--radius-card)] border"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface-raised)' }}
              >
                <div className="aspect-[16/9] w-full" style={{ backgroundColor: 'var(--surface-inset)' }}>
                  {imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- demo imagery is local and already sized
                    <img src={imageUrl} alt="" className="size-full object-cover" loading="lazy" />
                  ) : null}
                </div>

                <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
                  <div className="min-w-0">
                    <Badge label={service.category} tone="neutral" size="sm" />
                    <h2 className="mt-2 text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      <Link href={`/u/${service.provider.handle}`} className="line-clamp-2">
                        {service.title}
                      </Link>
                    </h2>
                    <p className="mt-1 line-clamp-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                      {service.description}
                    </p>
                  </div>

                  <Link href={`/u/${service.provider.handle}`} className="flex min-w-0 items-center gap-2">
                    <Avatar
                      name={service.provider.displayName}
                      src={profile?.avatarAssetId ? (urls.get(profile.avatarAssetId) ?? null) : null}
                      size="sm"
                      availability={AVAILABILITY_DOT[availability]}
                      availabilityLabel={AVAILABILITY_LABEL[availability]}
                    />
                    <span className="min-w-0">
                      <span
                        className="block truncate text-xs font-medium"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {service.provider.displayName}
                      </span>
                      <span className="block truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {AVAILABILITY_LABEL[availability]}
                        {profile?.responseTimeHours ? ` · replies in ~${profile.responseTimeHours}h` : ''}
                      </span>
                    </span>
                  </Link>

                  {service.genres.length > 0 ? (
                    <ul className="flex flex-wrap gap-1.5">
                      {service.genres.slice(0, 3).map((value) => (
                        <li key={value}>
                          <span
                            className="inline-flex rounded-full px-2 py-0.5 text-[11px]"
                            style={{ backgroundColor: 'var(--surface-inset)', color: 'var(--text-muted)' }}
                          >
                            {value}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {service.packages.length > 0 ? (
                    <ul className="flex flex-col gap-1.5">
                      {service.packages.map((tier) => (
                        <li
                          key={tier.id}
                          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs"
                          style={{ backgroundColor: 'var(--surface-inset)' }}
                        >
                          <span className="min-w-0 truncate" style={{ color: 'var(--text-secondary)' }}>
                            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                              {tier.tier}
                            </span>{' '}
                            {tier.name} · {tier.deliveryDays}d · {tier.revisions} revisions
                          </span>
                          <Price
                            amountMinor={tier.priceMinor}
                            currency={isCurrency(tier.currency) ? tier.currency : 'EUR'}
                            size="sm"
                            compact
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  <div className="mt-auto flex items-end justify-between gap-2 pt-1">
                    <span>
                      <span className="block text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        From
                      </span>
                      <Price amountMinor={service.fromPriceMinor} currency={currency} size="lg" compact tone="accent" />
                    </span>
                    <Link
                      href={`/u/${service.provider.handle}`}
                      className="inline-flex h-9 items-center rounded-[var(--radius-control)] px-3 text-xs font-semibold"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
                    >
                      View storefront
                    </Link>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {page.nextCursor ? (
        <nav className="mt-8 flex justify-center" aria-label="Pagination">
          <Link
            href={buildHref({ cursor: page.nextCursor })}
            className="rounded-[var(--radius-control)] border px-4 py-2 text-sm"
            style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
          >
            More services
          </Link>
        </nav>
      ) : null}
    </main>
  )
}

function FilterChip({
  href,
  active,
  children,
}: {
  href: string
  active: boolean
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-xs font-medium whitespace-nowrap"
      style={{
        borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
        backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      {children}
    </Link>
  )
}
