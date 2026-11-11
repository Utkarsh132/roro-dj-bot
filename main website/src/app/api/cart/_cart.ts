import { cookies } from 'next/headers'
import { GUEST_CART_COOKIE, type SessionUser } from '@/lib/auth'
import { getEnv } from '@/lib/env'
import { createGuestCartToken } from '@/server/services/cart-service'

/**
 * Guest carts.
 *
 * A signed-out basket is addressed by a bearer token in an httpOnly cookie; the
 * database stores only its hash. The token is minted on the first write, never
 * on a read, so a crawler cannot spray cart rows by fetching `GET /api/cart`.
 */

const GUEST_CART_TTL_SECONDS = 30 * 24 * 60 * 60

export async function readGuestToken(): Promise<string | null> {
  return (await cookies()).get(GUEST_CART_COOKIE)?.value ?? null
}

/** The cart reference for a read. Null token means "no basket yet". */
export async function cartRefFor(actor: SessionUser | null): Promise<{ guestToken: string | null }> {
  return { guestToken: actor ? null : await readGuestToken() }
}

/** The cart reference for a write, minting and setting the cookie if needed. */
export async function ensureCartRef(
  actor: SessionUser | null,
): Promise<{ guestToken: string | null }> {
  if (actor) return { guestToken: null }

  const jar = await cookies()
  const existing = jar.get(GUEST_CART_COOKIE)?.value
  if (existing) return { guestToken: existing }

  const token = createGuestCartToken()
  jar.set(GUEST_CART_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: getEnv().isProduction,
    path: '/',
    maxAge: GUEST_CART_TTL_SECONDS,
  })
  return { guestToken: token }
}

/** What a caller with no basket at all sees, without creating one. */
export const EMPTY_CART_VIEW = {
  items: [],
  unavailable: [],
  promoCode: null,
  totals: null,
} as const
