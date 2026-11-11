import 'server-only'
import type { Cart, CartItemKind, Prisma, PrismaClient, PromoCode } from '@/generated/prisma'
import type { SessionUser } from '@/lib/auth'
import { randomToken, sha256Hex } from '@/lib/crypto'
import { db, type DbClient, type Tx } from '@/lib/db'
import { badRequest, conflict, notFound, preconditionFailed } from '@/lib/errors'
import { getEnv } from '@/lib/env'
import {
  computeDiscount,
  computeOrderTotals,
  isCurrency,
  type Currency,
  type OrderTotals,
} from '@/lib/money'
import { assessTax } from './tax-service'

/**
 * Cart.
 *
 * The cart is server-side for signed-in users and token-keyed for guests. It is
 * a shopping aid, never a price agreement: **the stored `priceMinor` is
 * re-validated against the live tier on every read and again at checkout**, so
 * a cart left open for a week cannot lock in last week's price, and a client
 * cannot post a price at all.
 *
 * Availability is re-checked in the same pass. An exclusive that sold while the
 * cart sat open, a tier the producer deactivated, a track that was unpublished
 * — each becomes an unavailable line with a reason, excluded from the totals,
 * rather than a checkout that fails at the payment step.
 */

function hasTransaction(client: DbClient): client is PrismaClient {
  return typeof (client as PrismaClient).$transaction === 'function'
}

async function inTransaction<T>(client: DbClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (hasTransaction(client)) return client.$transaction(fn)
  return fn(client as Tx)
}

// ---------------------------------------------------------------------------
// Guest carts
// ---------------------------------------------------------------------------

/**
 * A guest cart is addressed by a bearer token in a cookie, so only its SHA-256
 * is stored — a dump of the carts table cannot be replayed to read or edit
 * somebody's basket, exactly as with session tokens.
 */
export function createGuestCartToken(): string {
  return randomToken(32)
}

export function guestCartTokenHash(token: string): string {
  return sha256Hex(`cart:${token}`)
}

function assertGuestToken(token: string | null | undefined): string {
  const trimmed = token?.trim()
  if (!trimmed || trimmed.length < 16) {
    throw badRequest('A cart token is required to use a guest cart.')
  }
  return trimmed
}

// ---------------------------------------------------------------------------
// Resolving the cart
// ---------------------------------------------------------------------------

export interface CartRef {
  guestToken?: string | null
}

async function findCart(
  actor: SessionUser | null,
  ref: CartRef,
  client: DbClient,
): Promise<Cart | null> {
  if (actor) return client.cart.findUnique({ where: { userId: actor.id } })
  const token = assertGuestToken(ref.guestToken)
  return client.cart.findUnique({ where: { guestToken: guestCartTokenHash(token) } })
}

export async function getOrCreateCart(
  actor: SessionUser | null,
  ref: CartRef = {},
  client: DbClient = db,
): Promise<Cart> {
  const existing = await findCart(actor, ref, client)
  if (existing) return existing

  const currency = getEnv().payments.currency
  if (actor) {
    return client.cart.create({ data: { userId: actor.id, currency } })
  }
  const token = assertGuestToken(ref.guestToken)
  return client.cart.create({ data: { guestToken: guestCartTokenHash(token), currency } })
}

async function requireCart(
  actor: SessionUser | null,
  ref: CartRef,
  client: DbClient,
): Promise<Cart> {
  const cart = await findCart(actor, ref, client)
  if (!cart) throw notFound('Your cart is empty.')
  return cart
}

// ---------------------------------------------------------------------------
// Live pricing and availability (pure)
// ---------------------------------------------------------------------------

export type UnavailableReason =
  | 'TIER_WITHDRAWN'
  | 'TRACK_UNAVAILABLE'
  | 'EXCLUSIVE_SOLD'
  | 'OWN_ITEM'
  | 'PACKAGE_WITHDRAWN'
  | 'CURRENCY_MISMATCH'

export const UNAVAILABLE_MESSAGES: Record<UnavailableReason, string> = {
  TIER_WITHDRAWN: 'This licence tier is no longer offered.',
  TRACK_UNAVAILABLE: 'This track is no longer available.',
  EXCLUSIVE_SOLD: 'The exclusive rights to this track have been sold.',
  OWN_ITEM: 'You cannot buy your own listing.',
  PACKAGE_WITHDRAWN: 'This service package is no longer offered.',
  CURRENCY_MISMATCH: 'This item is priced in another currency and cannot be bought in this order.',
}

/** What the live rows say about an item, independent of what the cart stored. */
export interface LiveItemState {
  kind: CartItemKind
  sellerId: string
  isActive: boolean
  priceMinor: number
  currency: string
  /** Licence items only. */
  trackIsPurchasable?: boolean
  trackExclusiveSoldAt?: Date | null
  optionIsExclusive?: boolean
}

export interface RepricedLine {
  isAvailable: boolean
  unavailableReason: UnavailableReason | null
  unitPriceMinor: number
  currency: string
  priceChanged: boolean
}

/**
 * Decide one line against the live rows.
 *
 * Pure, and the single definition of "can this still be bought, and for how
 * much". Cart display, checkout and the order transaction all call it, which is
 * what stops a cart preview and a charge from disagreeing.
 */
export function repriceLine(
  stored: { priceMinor: number; currency: string },
  live: LiveItemState | null,
  context: { viewerId: string | null; cartCurrency: string },
): RepricedLine {
  const fallback = (reason: UnavailableReason): RepricedLine => ({
    isAvailable: false,
    unavailableReason: reason,
    unitPriceMinor: live?.priceMinor ?? stored.priceMinor,
    currency: live?.currency ?? stored.currency,
    priceChanged: live !== null && live.priceMinor !== stored.priceMinor,
  })

  // The row the line pointed at is gone entirely (a deleted track or package).
  if (!live) return fallback('TIER_WITHDRAWN')
  if (context.viewerId !== null && live.sellerId === context.viewerId) return fallback('OWN_ITEM')
  if (!live.isActive) {
    return fallback(live.kind === 'TRACK_LICENCE' ? 'TIER_WITHDRAWN' : 'PACKAGE_WITHDRAWN')
  }
  if (live.kind === 'TRACK_LICENCE') {
    if (!live.trackIsPurchasable) return fallback('TRACK_UNAVAILABLE')
    // An exclusive that has sold closes the whole track, not just its own tier:
    // every other tier stopped being sellable at the same moment.
    if (live.trackExclusiveSoldAt) return fallback('EXCLUSIVE_SOLD')
  }
  if (live.currency !== context.cartCurrency) return fallback('CURRENCY_MISMATCH')

  return {
    isAvailable: true,
    unavailableReason: null,
    unitPriceMinor: live.priceMinor,
    currency: live.currency,
    priceChanged: live.priceMinor !== stored.priceMinor,
  }
}

// ---------------------------------------------------------------------------
// Promo codes (pure)
// ---------------------------------------------------------------------------

export interface PromoEvaluation {
  isValid: boolean
  reason: string | null
  discountMinor: number
}

/**
 * Evaluate a promo code against a subtotal. Every rejection has a reason the
 * buyer can act on; a code that silently applies nothing is worse than one that
 * says why.
 */
export function evaluatePromo(
  promo: Pick<
    PromoCode,
    | 'code'
    | 'percentOff'
    | 'amountOffMinor'
    | 'currency'
    | 'minSubtotalMinor'
    | 'maxRedemptions'
    | 'redemptionCount'
    | 'startsAt'
    | 'endsAt'
    | 'isActive'
  > | null,
  subtotalMinor: number,
  currency: string,
  now: Date = new Date(),
): PromoEvaluation {
  if (!promo) return { isValid: false, reason: 'That promo code was not recognised.', discountMinor: 0 }
  if (!promo.isActive) return { isValid: false, reason: 'That promo code is no longer active.', discountMinor: 0 }
  if (promo.startsAt && promo.startsAt.getTime() > now.getTime()) {
    return { isValid: false, reason: 'That promo code is not active yet.', discountMinor: 0 }
  }
  if (promo.endsAt && promo.endsAt.getTime() < now.getTime()) {
    return { isValid: false, reason: 'That promo code has expired.', discountMinor: 0 }
  }
  if (promo.maxRedemptions !== null && promo.redemptionCount >= promo.maxRedemptions) {
    return { isValid: false, reason: 'That promo code has been fully redeemed.', discountMinor: 0 }
  }
  if (promo.amountOffMinor !== null && promo.currency !== currency) {
    return {
      isValid: false,
      reason: 'That promo code applies to a different currency.',
      discountMinor: 0,
    }
  }
  if (subtotalMinor < promo.minSubtotalMinor) {
    return {
      isValid: false,
      reason: 'Your basket is below the minimum for that promo code.',
      discountMinor: 0,
    }
  }

  return {
    isValid: true,
    reason: null,
    discountMinor: computeDiscount({
      subtotalMinor,
      percentOff: promo.percentOff,
      amountOffMinor: promo.amountOffMinor,
      minSubtotalMinor: promo.minSubtotalMinor,
    }),
  }
}

// ---------------------------------------------------------------------------
// Loading live state
// ---------------------------------------------------------------------------

/**
 * Exported so checkout re-validates against exactly the same live rows the cart
 * displayed. Two definitions of "what is this line worth right now" is how a
 * preview and a charge end up disagreeing.
 */
export const cartItemInclude = {
  option: {
    select: {
      id: true,
      name: true,
      priceMinor: true,
      currency: true,
      isActive: true,
      isExclusive: true,
    },
  },
  track: {
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      deletedAt: true,
      producerId: true,
      artworkAssetId: true,
      exclusiveSoldAt: true,
      producer: { select: { id: true, handle: true, displayName: true } },
    },
  },
  servicePackage: {
    select: {
      id: true,
      name: true,
      tier: true,
      priceMinor: true,
      currency: true,
      isActive: true,
      service: {
        select: {
          id: true,
          slug: true,
          title: true,
          status: true,
          deletedAt: true,
          providerId: true,
          provider: { select: { id: true, handle: true, displayName: true } },
        },
      },
    },
  },
} satisfies Prisma.CartItemInclude

export type CartItemRow = Prisma.CartItemGetPayload<{ include: typeof cartItemInclude }>

export function liveStateFor(item: CartItemRow): LiveItemState | null {
  if (item.kind === 'TRACK_LICENCE') {
    if (!item.option || !item.track) return null
    return {
      kind: 'TRACK_LICENCE',
      sellerId: item.track.producerId,
      isActive: item.option.isActive,
      priceMinor: item.option.priceMinor,
      currency: item.option.currency,
      trackIsPurchasable: item.track.status === 'PUBLISHED' && item.track.deletedAt === null,
      trackExclusiveSoldAt: item.track.exclusiveSoldAt,
      optionIsExclusive: item.option.isExclusive,
    }
  }
  if (!item.servicePackage) return null
  const service = item.servicePackage.service
  return {
    kind: 'SERVICE_PACKAGE',
    sellerId: service.providerId,
    isActive:
      item.servicePackage.isActive && service.status === 'ACTIVE' && service.deletedAt === null,
    priceMinor: item.servicePackage.priceMinor,
    currency: item.servicePackage.currency,
  }
}

// ---------------------------------------------------------------------------
// Cart view
// ---------------------------------------------------------------------------

export interface CartLine {
  itemId: string
  kind: CartItemKind
  title: string
  subtitle: string | null
  sellerId: string
  sellerHandle: string
  trackId: string | null
  optionId: string | null
  servicePackageId: string | null
  artworkAssetId: string | null
  quantity: number
  unitPriceMinor: number
  lineTotalMinor: number
  currency: string
  /** True when the live tier price differs from what the cart had stored. */
  priceChanged: boolean
  previousPriceMinor: number | null
  isAvailable: boolean
  unavailableReason: UnavailableReason | null
  unavailableMessage: string | null
}

export interface CartView {
  cartId: string
  currency: Currency
  lines: CartLine[]
  /** Lines that cannot be bought right now, kept visible with their reason. */
  unavailableLines: CartLine[]
  promoCode: string | null
  promoMessage: string | null
  promoApplied: boolean
  totals: OrderTotals
  tax: { rateBps: number; label: string; note: string; requiresManualReview: boolean } | null
  /** True when at least one price moved since the item was added. */
  hasPriceChanges: boolean
}

export interface CartViewInput extends CartRef {
  /** Optional, for a tax-inclusive preview before the billing step. */
  countryCode?: string | null
  vatId?: string | null
}

function toLine(item: CartItemRow, live: LiveItemState | null, repriced: RepricedLine): CartLine {
  const isLicence = item.kind === 'TRACK_LICENCE'
  const seller = isLicence ? item.track?.producer : item.servicePackage?.service.provider
  return {
    itemId: item.id,
    kind: item.kind,
    title: isLicence ? (item.track?.title ?? 'Track') : (item.servicePackage?.service.title ?? 'Service'),
    subtitle: isLicence ? (item.option?.name ?? null) : (item.servicePackage?.name ?? null),
    sellerId: live?.sellerId ?? seller?.id ?? '',
    sellerHandle: seller?.handle ?? '',
    trackId: item.trackId,
    optionId: item.optionId,
    servicePackageId: item.servicePackageId,
    artworkAssetId: isLicence ? (item.track?.artworkAssetId ?? null) : null,
    quantity: item.quantity,
    unitPriceMinor: repriced.unitPriceMinor,
    lineTotalMinor: repriced.unitPriceMinor * item.quantity,
    currency: repriced.currency,
    priceChanged: repriced.priceChanged,
    previousPriceMinor: repriced.priceChanged ? item.priceMinor : null,
    isAvailable: repriced.isAvailable,
    unavailableReason: repriced.unavailableReason,
    unavailableMessage: repriced.unavailableReason
      ? UNAVAILABLE_MESSAGES[repriced.unavailableReason]
      : null,
  }
}

/**
 * The cart as the buyer should see it, priced from the live rows.
 *
 * Totals always come from `computeOrderTotals`, so this preview and the order
 * created from it are the same arithmetic — there is no second implementation
 * to drift.
 */
export async function getCartWithTotals(
  actor: SessionUser | null,
  input: CartViewInput = {},
  client: DbClient = db,
): Promise<CartView> {
  const cart = await findCart(actor, input, client)
  const currency: Currency = isCurrency(cart?.currency ?? '')
    ? (cart!.currency as Currency)
    : 'EUR'

  if (!cart) {
    return {
      cartId: '',
      currency,
      lines: [],
      unavailableLines: [],
      promoCode: null,
      promoMessage: null,
      promoApplied: false,
      totals: computeOrderTotals({
        lineTotalsMinor: [],
        platformFeeBps: getEnv().payments.platformFeeBps,
        currency,
      }),
      tax: null,
      hasPriceChanges: false,
    }
  }

  const items = await client.cartItem.findMany({
    where: { cartId: cart.id },
    include: cartItemInclude,
    orderBy: { createdAt: 'asc' },
  })

  const available: CartLine[] = []
  const unavailable: CartLine[] = []
  const staleUpdates: Array<{ id: string; priceMinor: number; currency: string }> = []

  for (const item of items) {
    const live = liveStateFor(item)
    const repriced = repriceLine(
      { priceMinor: item.priceMinor, currency: item.currency },
      live,
      { viewerId: actor?.id ?? null, cartCurrency: cart.currency },
    )
    const line = toLine(item, live, repriced)
    if (repriced.priceChanged && live) {
      staleUpdates.push({ id: item.id, priceMinor: live.priceMinor, currency: live.currency })
    }
    ;(repriced.isAvailable ? available : unavailable).push(line)
  }

  // Write the live price back so the stored row can never be the source of a
  // charge that disagrees with the listing, whatever reads it next.
  for (const update of staleUpdates) {
    await client.cartItem.update({
      where: { id: update.id },
      data: { priceMinor: update.priceMinor, currency: update.currency },
    })
  }

  const lineTotalsMinor = available.map((line) => line.lineTotalMinor)
  const subtotalMinor = lineTotalsMinor.reduce((total, value) => total + value, 0)

  let promoMessage: string | null = null
  let discountMinor = 0
  if (cart.promoCode) {
    const promo = await client.promoCode.findUnique({ where: { code: cart.promoCode } })
    const evaluation = evaluatePromo(promo, subtotalMinor, cart.currency)
    discountMinor = evaluation.discountMinor
    promoMessage = evaluation.reason
  }

  let tax: CartView['tax'] = null
  let taxRateBps = 0
  if (input.countryCode) {
    const assessment = await assessTax(
      {
        taxableMinor: Math.max(subtotalMinor - discountMinor, 0),
        countryCode: input.countryCode,
        vatId: input.vatId ?? null,
      },
      client,
    )
    taxRateBps = assessment.rateBps
    tax = {
      rateBps: assessment.rateBps,
      label: assessment.label,
      note: assessment.note,
      requiresManualReview: assessment.requiresManualReview,
    }
  }

  return {
    cartId: cart.id,
    currency,
    lines: available,
    unavailableLines: unavailable,
    promoCode: cart.promoCode,
    promoMessage,
    promoApplied: discountMinor > 0,
    totals: computeOrderTotals({
      lineTotalsMinor,
      discountMinor,
      taxRateBps,
      platformFeeBps: getEnv().payments.platformFeeBps,
      currency,
    }),
    tax,
    hasPriceChanges: [...available, ...unavailable].some((line) => line.priceChanged),
  }
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export interface AddItemInput extends CartRef {
  kind: CartItemKind
  trackId?: string
  optionId?: string
  servicePackageId?: string
  quantity?: number
}

const MAX_SERVICE_QUANTITY = 5
const MAX_CART_ITEMS = 40

/**
 * Add a line.
 *
 * Everything that makes an item unbuyable is checked here as well as at
 * checkout: a buyer should be told at the moment they click, not after they
 * have entered a card.
 */
export async function addItem(
  actor: SessionUser | null,
  input: AddItemInput,
  client: DbClient = db,
): Promise<CartView> {
  const cart = await getOrCreateCart(actor, input, client)

  const count = await client.cartItem.count({ where: { cartId: cart.id } })
  if (count >= MAX_CART_ITEMS) throw badRequest('Your cart is full. Check out or remove an item.')

  if (input.kind === 'TRACK_LICENCE') {
    if (!input.trackId || !input.optionId) {
      throw badRequest('Choose a licence tier before adding this track to the cart.')
    }

    const option = await client.trackLicenceOption.findFirst({
      where: { id: input.optionId, trackId: input.trackId },
      include: {
        track: { select: { id: true, status: true, deletedAt: true, producerId: true, exclusiveSoldAt: true } },
      },
    })
    if (!option) throw notFound('That licence tier is no longer available.')
    if (actor && option.track.producerId === actor.id) {
      throw badRequest(UNAVAILABLE_MESSAGES.OWN_ITEM)
    }
    if (!option.isActive) throw preconditionFailed(UNAVAILABLE_MESSAGES.TIER_WITHDRAWN)
    if (option.track.status !== 'PUBLISHED' || option.track.deletedAt) {
      throw preconditionFailed(UNAVAILABLE_MESSAGES.TRACK_UNAVAILABLE)
    }
    if (option.track.exclusiveSoldAt) throw conflict(UNAVAILABLE_MESSAGES.EXCLUSIVE_SOLD)
    if (option.currency !== cart.currency) {
      if (count > 0) throw conflict(UNAVAILABLE_MESSAGES.CURRENCY_MISMATCH)
      await client.cart.update({ where: { id: cart.id }, data: { currency: option.currency } })
    }

    // A licence is granted to one holder: quantity is always one, whatever the
    // caller asked for.
    await client.cartItem.upsert({
      where: {
        cartId_trackId_optionId: {
          cartId: cart.id,
          trackId: option.track.id,
          optionId: option.id,
        },
      },
      create: {
        cartId: cart.id,
        kind: 'TRACK_LICENCE',
        trackId: option.track.id,
        optionId: option.id,
        quantity: 1,
        priceMinor: option.priceMinor,
        currency: option.currency,
      },
      update: { priceMinor: option.priceMinor, currency: option.currency, quantity: 1 },
    })

    return getCartWithTotals(actor, input, client)
  }

  if (!input.servicePackageId) throw badRequest('Choose a package before adding it to the cart.')

  const servicePackage = await client.servicePackage.findFirst({
    where: { id: input.servicePackageId },
    include: {
      service: { select: { id: true, status: true, deletedAt: true, providerId: true } },
    },
  })
  if (!servicePackage) throw notFound('That package is no longer available.')
  if (actor && servicePackage.service.providerId === actor.id) {
    throw badRequest(UNAVAILABLE_MESSAGES.OWN_ITEM)
  }
  if (
    !servicePackage.isActive ||
    servicePackage.service.status !== 'ACTIVE' ||
    servicePackage.service.deletedAt
  ) {
    throw preconditionFailed(UNAVAILABLE_MESSAGES.PACKAGE_WITHDRAWN)
  }
  if (servicePackage.currency !== cart.currency) {
    if (count > 0) throw conflict(UNAVAILABLE_MESSAGES.CURRENCY_MISMATCH)
    await client.cart.update({ where: { id: cart.id }, data: { currency: servicePackage.currency } })
  }

  const quantity = Math.min(Math.max(Math.trunc(input.quantity ?? 1), 1), MAX_SERVICE_QUANTITY)
  const existing = await client.cartItem.findFirst({
    where: { cartId: cart.id, servicePackageId: servicePackage.id },
    select: { id: true, quantity: true },
  })

  if (existing) {
    await client.cartItem.update({
      where: { id: existing.id },
      data: {
        quantity: Math.min(existing.quantity + quantity, MAX_SERVICE_QUANTITY),
        priceMinor: servicePackage.priceMinor,
        currency: servicePackage.currency,
      },
    })
  } else {
    await client.cartItem.create({
      data: {
        cartId: cart.id,
        kind: 'SERVICE_PACKAGE',
        servicePackageId: servicePackage.id,
        quantity,
        priceMinor: servicePackage.priceMinor,
        currency: servicePackage.currency,
      },
    })
  }

  return getCartWithTotals(actor, input, client)
}

export async function removeItem(
  actor: SessionUser | null,
  input: CartRef & { itemId: string },
  client: DbClient = db,
): Promise<CartView> {
  const cart = await requireCart(actor, input, client)
  // Scoped by cartId, so an item id from someone else's cart matches nothing.
  const deleted = await client.cartItem.deleteMany({
    where: { id: input.itemId, cartId: cart.id },
  })
  if (deleted.count === 0) throw notFound('That item is not in your cart.')
  return getCartWithTotals(actor, input, client)
}

export async function updateQuantity(
  actor: SessionUser | null,
  input: CartRef & { itemId: string; quantity: number },
  client: DbClient = db,
): Promise<CartView> {
  const cart = await requireCart(actor, input, client)
  const item = await client.cartItem.findFirst({
    where: { id: input.itemId, cartId: cart.id },
    select: { id: true, kind: true },
  })
  if (!item) throw notFound('That item is not in your cart.')

  if (item.kind === 'TRACK_LICENCE') {
    throw badRequest('A licence is issued to one holder, so its quantity is always one.')
  }
  const quantity = Math.trunc(input.quantity)
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_SERVICE_QUANTITY) {
    throw badRequest(`Choose a quantity between 1 and ${MAX_SERVICE_QUANTITY}.`)
  }

  await client.cartItem.update({ where: { id: item.id }, data: { quantity } })
  return getCartWithTotals(actor, input, client)
}

export async function clearCart(
  actor: SessionUser | null,
  input: CartRef = {},
  client: DbClient = db,
): Promise<void> {
  const cart = await findCart(actor, input, client)
  if (!cart) return
  await inTransaction(client, async (tx) => {
    await tx.cartItem.deleteMany({ where: { cartId: cart.id } })
    await tx.cart.update({ where: { id: cart.id }, data: { promoCode: null } })
  })
}

/**
 * Attach a promo code. Storing it is not the same as honouring it: the discount
 * is recomputed from the live code on every read and again inside the checkout
 * transaction, so a code that expires between here and payment is simply not
 * applied.
 */
export async function applyPromoCode(
  actor: SessionUser | null,
  input: CartRef & { code: string },
  client: DbClient = db,
): Promise<CartView> {
  const cart = await getOrCreateCart(actor, input, client)
  const code = input.code.trim().toUpperCase()
  if (code.length === 0 || code.length > 40) throw badRequest('Enter a valid promo code.')

  const promo = await client.promoCode.findUnique({ where: { code } })
  const view = await getCartWithTotals(actor, input, client)
  const evaluation = evaluatePromo(promo, view.totals.subtotalMinor, cart.currency)
  if (!evaluation.isValid) throw badRequest(evaluation.reason ?? 'That promo code cannot be used.')

  await client.cart.update({ where: { id: cart.id }, data: { promoCode: code } })
  return getCartWithTotals(actor, input, client)
}

export async function removePromoCode(
  actor: SessionUser | null,
  input: CartRef = {},
  client: DbClient = db,
): Promise<CartView> {
  const cart = await requireCart(actor, input, client)
  await client.cart.update({ where: { id: cart.id }, data: { promoCode: null } })
  return getCartWithTotals(actor, input, client)
}

// ---------------------------------------------------------------------------
// Merge on login
// ---------------------------------------------------------------------------

export interface MergeResult {
  merged: number
  skipped: number
}

/**
 * Fold a guest cart into the user's cart at login.
 *
 * Takes a user id rather than a `SessionUser` because the caller is the sign-in
 * flow acting immediately after it authenticated that user. Items the buyer
 * cannot own — their own listings, sold exclusives, withdrawn tiers — are
 * skipped rather than carried over as broken lines, and the guest cart is
 * deleted so the token in the old cookie stops addressing anything.
 */
export async function mergeGuestCart(
  userId: string,
  guestToken: string,
  client: DbClient = db,
): Promise<MergeResult> {
  const tokenHash = guestCartTokenHash(assertGuestToken(guestToken))

  return inTransaction(client, async (tx) => {
    const guestCart = await tx.cart.findUnique({
      where: { guestToken: tokenHash },
      include: { items: { include: cartItemInclude } },
    })
    if (!guestCart) return { merged: 0, skipped: 0 }

    const userCart =
      (await tx.cart.findUnique({ where: { userId } })) ??
      (await tx.cart.create({ data: { userId, currency: guestCart.currency } }))

    let merged = 0
    let skipped = 0

    for (const item of guestCart.items) {
      const live = liveStateFor(item)
      const repriced = repriceLine(
        { priceMinor: item.priceMinor, currency: item.currency },
        live,
        { viewerId: userId, cartCurrency: userCart.currency },
      )
      if (!repriced.isAvailable || !live) {
        skipped += 1
        continue
      }

      if (item.kind === 'TRACK_LICENCE' && item.trackId && item.optionId) {
        await tx.cartItem.upsert({
          where: {
            cartId_trackId_optionId: {
              cartId: userCart.id,
              trackId: item.trackId,
              optionId: item.optionId,
            },
          },
          create: {
            cartId: userCart.id,
            kind: 'TRACK_LICENCE',
            trackId: item.trackId,
            optionId: item.optionId,
            quantity: 1,
            priceMinor: repriced.unitPriceMinor,
            currency: repriced.currency,
          },
          update: { priceMinor: repriced.unitPriceMinor, currency: repriced.currency },
        })
        merged += 1
        continue
      }

      if (item.servicePackageId) {
        const existing = await tx.cartItem.findFirst({
          where: { cartId: userCart.id, servicePackageId: item.servicePackageId },
          select: { id: true, quantity: true },
        })
        if (existing) {
          await tx.cartItem.update({
            where: { id: existing.id },
            data: {
              quantity: Math.min(existing.quantity + item.quantity, MAX_SERVICE_QUANTITY),
              priceMinor: repriced.unitPriceMinor,
            },
          })
        } else {
          await tx.cartItem.create({
            data: {
              cartId: userCart.id,
              kind: 'SERVICE_PACKAGE',
              servicePackageId: item.servicePackageId,
              quantity: item.quantity,
              priceMinor: repriced.unitPriceMinor,
              currency: repriced.currency,
            },
          })
        }
        merged += 1
      }
    }

    // The guest's promo code carries over only if the user has none of their own.
    if (guestCart.promoCode && !userCart.promoCode) {
      await tx.cart.update({ where: { id: userCart.id }, data: { promoCode: guestCart.promoCode } })
    }

    await tx.cart.delete({ where: { id: guestCart.id } })
    return { merged, skipped }
  })
}
