import 'server-only'
import { EmailStatus, type NotificationGroup } from '@/generated/prisma'
import { db, type DbClient } from '@/lib/db'
import {
  TEMPLATE_GROUP,
  createEmailMessage,
  deliverEmail,
  isEssentialTemplate,
  renderEmail,
  type EmailTemplateData,
  type EmailTemplateName,
} from '@/lib/email'
import { DatabaseQueue } from '@/lib/queue/db-queue'

/**
 * Email service — decides whether a message goes out, then queues it.
 *
 * Two rules drive everything here:
 *
 *  1. Essential mail always sends. Verification, password reset, payment
 *     receipts and dispute notices either complete something the user started
 *     or carry an obligation; a preference toggle cannot switch them off.
 *  2. A suppressed message is recorded, not dropped. An `EmailMessage` row with
 *     status SUPPRESSED means support can answer "why did I not get that email"
 *     with an answer instead of a shrug.
 *
 * Sending happens on a worker: rendering and SMTP must never sit inside a
 * request, and a failed send should retry without the user watching.
 */

export type EmailRecipient = string | { userId?: string | null; email: string }

export type EmailOutcome = 'QUEUED' | 'SUPPRESSED'

export interface SendTemplatedEmailResult {
  outcome: EmailOutcome
  emailMessageId: string
  /** Set when the message was queued. */
  jobId?: string
}

interface PreferenceLike {
  email: boolean
}

export interface EmailDecision {
  send: boolean
  reason: 'essential' | 'no-preference-row' | 'opted-in' | 'opted-out' | 'no-account'
}

/**
 * Pure preference rule, kept separate from the database so it can be reasoned
 * about (and tested) on its own. A missing preference row means "not yet
 * chosen", which defaults to sending — the schema's own default is `true`.
 */
export function shouldSendEmail(input: {
  template: EmailTemplateName
  preference: PreferenceLike | null
  hasAccount?: boolean
}): EmailDecision {
  if (isEssentialTemplate(input.template)) return { send: true, reason: 'essential' }
  if (input.hasAccount === false) return { send: true, reason: 'no-account' }
  if (!input.preference) return { send: true, reason: 'no-preference-row' }
  return input.preference.email
    ? { send: true, reason: 'opted-in' }
    : { send: false, reason: 'opted-out' }
}

export function groupForTemplate(template: EmailTemplateName): NotificationGroup {
  return TEMPLATE_GROUP[template]
}

function normaliseRecipient(to: EmailRecipient): { email: string; userId: string | null } {
  if (typeof to === 'string') return { email: to, userId: null }
  return { email: to.email, userId: to.userId ?? null }
}

/**
 * Queue a templated email, honouring the recipient's notification
 * preferences. Returns the recorded `EmailMessage` id in both the queued and
 * the suppressed case.
 */
export async function sendTemplatedEmail<K extends EmailTemplateName>(
  to: EmailRecipient,
  template: K,
  data: EmailTemplateData[K],
  client: DbClient = db,
): Promise<SendTemplatedEmailResult> {
  const recipient = normaliseRecipient(to)
  const rendered = renderEmail(template, data)

  const { preference, hasAccount } = await lookupPreference(
    recipient,
    groupForTemplate(template),
    client,
  )
  const decision = shouldSendEmail({ template, preference, hasAccount })

  if (!decision.send) {
    const row = await createEmailMessage(
      {
        to: recipient.email,
        template,
        subject: rendered.subject,
        status: EmailStatus.SUPPRESSED,
        error: `Suppressed: the recipient turned off ${groupForTemplate(template)} email.`,
      },
      client,
    )
    return { outcome: 'SUPPRESSED', emailMessageId: row.id }
  }

  const commit = async (tx: DbClient): Promise<SendTemplatedEmailResult> => {
    const row = await createEmailMessage(
      { to: recipient.email, template, subject: rendered.subject, status: EmailStatus.QUEUED }, tx,
    )
    const job = await new DatabaseQueue({ client: tx }).enqueue('email.deliver', {
      emailMessageId: row.id, to: recipient.email, template,
      data: data as unknown as Record<string, unknown>,
    }, { jobId: `email-${row.id}` })
    return { outcome: 'QUEUED', emailMessageId: row.id, jobId: job.id }
  }
  return '$transaction' in client ? client.$transaction(commit) : commit(client)

}

async function lookupPreference(
  recipient: { email: string; userId: string | null },
  group: NotificationGroup,
  client: DbClient,
): Promise<{ preference: PreferenceLike | null; hasAccount: boolean }> {
  let userId = recipient.userId
  if (!userId) {
    const user = await client.user.findUnique({
      where: { email: recipient.email },
      select: { id: true },
    })
    // No account: nothing to opt out of (invites, receipts to a guest buyer).
    if (!user) return { preference: null, hasAccount: false }
    userId = user.id
  }

  const preference = await client.notificationPreference.findUnique({
    where: { userId_group: { userId, group } },
    select: { email: true },
  })
  return { preference, hasAccount: true }
}

/**
 * Worker-side counterpart of `sendTemplatedEmail`: renders and hands the
 * message to the driver. Registered as the `email.deliver` handler.
 */
export async function deliverQueuedEmail(
  payload: { emailMessageId: string; to: string; template: string; data: Record<string, unknown> },
  client: DbClient = db,
): Promise<void> {
  await deliverEmail(
    {
      emailMessageId: payload.emailMessageId,
      to: payload.to,
      template: payload.template,
      data: payload.data,
    },
    client,
  )
}
