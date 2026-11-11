/**
 * Destinations for notifications.
 *
 * Every notification that links somewhere builds its URL here, and nowhere
 * else. This module exists because the alternative had already failed: the
 * paths were written as inline template strings at each call site, drifted out
 * of step with the router, and shipped a notification list where most entries
 * led to a 404 — `/@handle` when the route is `/u/[handle]`, `/network/requests`
 * when the page is `/app/connections`, `/messages/:id` when it lives under
 * `/app`. A notification that lands on "page not found" is worse than one that
 * does not link at all: it reads as the product being broken, which it was.
 *
 * notification-links.test.ts checks every builder against the routes actually
 * present in src/app, so a rename that breaks a link fails the suite instead of
 * reaching someone's inbox.
 */

export const notificationLink = {
  /** A person's public profile. */
  profile: (handle: string) => `/u/${handle}`,

  /** Incoming and outgoing connection requests. */
  connectionRequests: () => '/app/connections',

  /** A single message thread. */
  conversation: (conversationId: string) => `/app/messages/${conversationId}`,

  /** A collaboration project. */
  project: (projectId: string) => `/app/projects/${projectId}`,

  /** A single order, readable by its buyer and seller. */
  order: (orderId: string) => `/app/orders/${orderId}`,

  /** The seller's sales overview. */
  sales: () => '/app/dashboard/sales',

  /** A feed post, including one reached from a comment. */
  post: (postId: string) => `/feed/${postId}`,

  /**
   * A track's public page. Keyed by slug, not id — `/beats/[slug]` is the only
   * public track route, and passing an id there produces a not-found.
   */
  track: (slug: string) => `/beats/${slug}`,

  /** Staff-only copyright queue. Never link a reporter or producer here. */
  adminCopyrightReport: (reportId: string) => `/admin/copyright/${reportId}`,

  /** Staff-only dispute queue. Never link a participant here. */
  adminDispute: (disputeId: string) => `/admin/disputes/${disputeId}`,
} as const

/**
 * Some notifications have no page their recipient is allowed to open.
 *
 * Copyright reports and disputes are the current cases: the only detail views
 * are under /admin, and the people being notified are the reporter, the
 * producer and the disputing parties — none of whom are staff. Pointing them at
 * a staff route would render a not-found, so these notifications carry their
 * detail in the title and body and link nowhere.
 *
 * This constant is deliberately named rather than written as a bare `undefined`
 * at the call site, so the absence reads as a decision instead of an oversight.
 * When a user-facing copyright or dispute page exists, replace the uses of this
 * with a real builder above.
 */
export const NO_RECIPIENT_FACING_PAGE = undefined
