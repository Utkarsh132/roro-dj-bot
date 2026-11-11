import 'server-only'
import { EmailStatus } from '@/generated/prisma'
import { db, type DbClient } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { getEnv } from '@/lib/env'
import { getEmailDriver, type OutgoingEmail } from './drivers'
import {
  isEmailTemplateName,
  renderEmail,
  type EmailTemplateData,
  type EmailTemplateName,
} from './templates'

export * from './templates'
export {
  getEmailDriver,
  parseSmtpUrl,
  resetEmailDriverCache,
  toEml,
  type DeliveryResult,
  type EmailDriver,
  type OutgoingEmail,
} from './drivers'

/**
 * Low-level email delivery.
 *
 * Every attempt is anchored to an `EmailMessage` row so a queued, sent,
 * failed or suppressed message is always visible in the database — a mail
 * nobody can account for is a support problem later. The row is created before
 * the send and updated after it, never the other way round.
 *
 * Whether a message *should* be sent (preferences, essential mail) belongs in
 * `email-service`, not here.
 */

export interface CreateEmailMessageInput {
  to: string
  template: EmailTemplateName
  subject: string
  status?: EmailStatus
  error?: string
}

export async function createEmailMessage(
  input: CreateEmailMessageInput,
  client: DbClient = db,
): Promise<{ id: string }> {
  const row = await client.emailMessage.create({
    data: {
      to: input.to,
      template: input.template,
      subject: input.subject,
      status: input.status ?? EmailStatus.QUEUED,
      error: input.error ?? null,
    },
    select: { id: true },
  })
  return row
}

export interface DeliverEmailInput {
  /** Existing row to update. One is created when omitted. */
  emailMessageId?: string
  to: string
  template: string
  data: unknown
}

/**
 * Render and hand a message to the configured driver, then record the outcome.
 * Throws on delivery failure so the queue can retry; the row is marked FAILED
 * first, so a dead-lettered job still leaves an explanation behind.
 */
export async function deliverEmail(
  input: DeliverEmailInput,
  client: DbClient = db,
): Promise<{ emailMessageId: string; messageId: string }> {
  if (!isEmailTemplateName(input.template)) {
    throw new AppError('INTERNAL', `Unknown email template "${input.template}".`)
  }
  const template: EmailTemplateName = input.template
  const rendered = renderEmail(
    template,
    input.data as EmailTemplateData[EmailTemplateName] as never,
  )

  const emailMessageId =
    input.emailMessageId ??
    (await createEmailMessage({ to: input.to, template, subject: rendered.subject }, client)).id

  const env = getEnv()
  const message: OutgoingEmail = {
    to: input.to,
    from: env.email.from,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    headers: {
      // Lets a mail client offer one-click unsubscribe for non-essential mail.
      'List-Unsubscribe': `<${env.appUrl}/settings/notifications>`,
    },
  }

  try {
    const result = await getEmailDriver().send(message)
    await client.emailMessage.update({
      where: { id: emailMessageId },
      data: { status: EmailStatus.SENT, sentAt: new Date(), error: null },
    })
    return { emailMessageId, messageId: result.messageId }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await client.emailMessage.update({
      where: { id: emailMessageId },
      data: { status: EmailStatus.FAILED, error: reason.slice(0, 1_000) },
    })
    throw error
  }
}
