import type { NotificationGroup } from '@/generated/prisma'
import { formatMoney, type Currency } from '@/lib/money'
import { getEnv } from '@/lib/env'

/**
 * Email templates.
 *
 * Each template is a pure function from typed data to the three renderings we
 * store and send. Every interpolation into HTML goes through `esc`, because a
 * display name or a message preview is attacker-controlled text and an email
 * client renders HTML just as happily as a browser.
 *
 * Templates take ids/labels and amounts in minor units — never pre-formatted
 * money — so the figure in an email is produced by the same code as the figure
 * on the page.
 */

export interface RenderedEmail {
  subject: string
  text: string
  html: string
}

export interface MoneyInput {
  amountMinor: number
  currency: Currency
}

export interface EmailTemplateData {
  welcome: { displayName: string; handle: string }
  verifyEmail: { displayName: string; verifyUrl: string; expiresInHours: number; code?: string }
  passwordReset: { displayName: string; resetUrl: string; expiresInMinutes: number; code?: string }
  newMessage: {
    displayName: string
    senderName: string
    preview: string
    conversationUrl: string
  }
  projectRequest: {
    displayName: string
    requesterName: string
    projectTitle: string
    budget?: MoneyInput
    projectUrl: string
  }
  projectAccepted: {
    displayName: string
    producerName: string
    projectTitle: string
    projectUrl: string
  }
  milestoneSubmitted: {
    displayName: string
    projectTitle: string
    milestoneTitle: string
    dueAt?: string
    projectUrl: string
  }
  milestoneAccepted: {
    displayName: string
    projectTitle: string
    milestoneTitle: string
    released?: MoneyInput
    projectUrl: string
  }
  paymentConfirmation: {
    displayName: string
    orderReference: string
    total: MoneyInput
    itemCount: number
    receiptUrl: string
  }
  rightsRecordReady: {
    displayName: string
    workTitle: string
    recordKind: string
    recordUrl: string
  }
  disputeNotice: {
    displayName: string
    disputeReference: string
    subject: string
    respondByLabel?: string
    disputeUrl: string
  }
  copyrightReportUpdate: {
    displayName: string
    reportReference: string
    status: string
    note?: string
    reportUrl: string
  }
  connectionRequest: {
    displayName: string
    requesterName: string
    requesterHandle: string
    connectionsUrl: string
  }
  producerEnquiry: {
    displayName: string
    enquirerName: string
    serviceTitle?: string
    preview: string
    enquiryUrl: string
  }
}

export type EmailTemplateName = keyof EmailTemplateData

export const EMAIL_TEMPLATE_NAMES = [
  'welcome',
  'verifyEmail',
  'passwordReset',
  'newMessage',
  'projectRequest',
  'projectAccepted',
  'milestoneSubmitted',
  'milestoneAccepted',
  'paymentConfirmation',
  'rightsRecordReady',
  'disputeNotice',
  'copyrightReportUpdate',
  'connectionRequest',
  'producerEnquiry',
] as const

export function isEmailTemplateName(value: string): value is EmailTemplateName {
  return (EMAIL_TEMPLATE_NAMES as readonly string[]).includes(value)
}

/**
 * Essential mail is sent regardless of notification preferences: it either
 * completes a flow the user themselves started, or carries an obligation they
 * cannot opt out of being told about. Everything else is suppressible.
 */
export const ESSENTIAL_TEMPLATES: ReadonlySet<EmailTemplateName> = new Set([
  'verifyEmail',
  'passwordReset',
  'paymentConfirmation',
  'disputeNotice',
])

export function isEssentialTemplate(template: EmailTemplateName): boolean {
  return ESSENTIAL_TEMPLATES.has(template)
}

/** Which preference group governs a non-essential template. */
export const TEMPLATE_GROUP: Record<EmailTemplateName, NotificationGroup> = {
  welcome: 'PLATFORM',
  verifyEmail: 'PLATFORM',
  passwordReset: 'PLATFORM',
  newMessage: 'MESSAGES',
  projectRequest: 'PROJECTS',
  projectAccepted: 'PROJECTS',
  milestoneSubmitted: 'PROJECTS',
  milestoneAccepted: 'PROJECTS',
  paymentConfirmation: 'PAYMENTS',
  rightsRecordReady: 'RIGHTS',
  disputeNotice: 'SUPPORT',
  copyrightReportUpdate: 'SUPPORT',
  connectionRequest: 'SOCIAL',
  producerEnquiry: 'SOCIAL',
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Resolve a link for an email. Relative paths become absolute against APP_URL;
 * anything already absolute is kept but must be http(s) — a `javascript:` or
 * `data:` URL in a mail button is a phishing primitive.
 */
export function emailUrl(pathOrUrl: string): string {
  const base = getEnv().appUrl
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl
  if (/^[a-z][a-z0-9+.-]*:/i.test(pathOrUrl)) return base
  return `${base}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`
}

function preview(value: string, max = 240): string {
  const collapsed = value.replace(/\s+/g, ' ').trim()
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed
}

function money(input: MoneyInput): string {
  return formatMoney(input.amountMinor, input.currency)
}

interface LayoutInput {
  heading: string
  intro: string
  /** Body paragraphs, already plain text. */
  paragraphs?: string[]
  /** Optional quoted block — a message preview, a note from staff. */
  quote?: string
  action?: { label: string; url: string }
  outro?: string
}

const FONT = 'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif'

function renderHtml(input: LayoutInput): string {
  const appName = getEnv().appName
  const parts: string[] = []

  parts.push(
    `<div style="${FONT};background:#f5f5f4;padding:24px 0;">`,
    `<div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e7e5e4;border-radius:12px;padding:32px;">`,
    `<p style="margin:0 0 24px;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#78716c;">${esc(appName)}</p>`,
    `<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:#1c1917;">${esc(input.heading)}</h1>`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#44403c;">${esc(input.intro)}</p>`,
  )

  for (const paragraph of input.paragraphs ?? []) {
    parts.push(
      `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#44403c;">${esc(paragraph)}</p>`,
    )
  }

  if (input.quote) {
    parts.push(
      `<blockquote style="margin:0 0 20px;padding:12px 16px;border-left:3px solid #d6d3d1;background:#fafaf9;font-size:15px;line-height:1.6;color:#57534e;">${esc(input.quote)}</blockquote>`,
    )
  }

  if (input.action) {
    const url = emailUrl(input.action.url)
    parts.push(
      `<p style="margin:24px 0;"><a href="${esc(url)}" style="display:inline-block;background:#1c1917;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:15px;">${esc(input.action.label)}</a></p>`,
      `<p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#78716c;">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all;">${esc(url)}</span></p>`,
    )
  }

  if (input.outro) {
    parts.push(
      `<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#78716c;">${esc(input.outro)}</p>`,
    )
  }

  parts.push(
    `<hr style="border:none;border-top:1px solid #e7e5e4;margin:24px 0 16px;">`,
    `<p style="margin:0;font-size:12px;line-height:1.6;color:#a8a29e;">${esc(appName)} · <a href="${esc(emailUrl('/settings/notifications'))}" style="color:#a8a29e;">Email preferences</a></p>`,
    `</div></div>`,
  )

  return parts.join('')
}

function renderText(input: LayoutInput): string {
  const appName = getEnv().appName
  const lines: string[] = [input.heading, '', input.intro]

  for (const paragraph of input.paragraphs ?? []) lines.push('', paragraph)
  if (input.quote) {
    lines.push('', ...input.quote.split('\n').map((line) => `> ${line}`))
  }
  if (input.action) lines.push('', `${input.action.label}: ${emailUrl(input.action.url)}`)
  if (input.outro) lines.push('', input.outro)

  lines.push('', '—', `${appName} · Email preferences: ${emailUrl('/settings/notifications')}`)
  return lines.join('\n')
}

function build(subject: string, layout: LayoutInput): RenderedEmail {
  return { subject, text: renderText(layout), html: renderHtml(layout) }
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

type TemplateFns = {
  [K in EmailTemplateName]: (data: EmailTemplateData[K]) => RenderedEmail
}

export const emailTemplates: TemplateFns = {
  welcome: (data) =>
    build(`Welcome to ${getEnv().appName}, ${data.displayName}`, {
      heading: `Welcome, ${data.displayName}`,
      intro: `Your account is ready. Your handle is @${data.handle} — it is how other producers and artists find you.`,
      paragraphs: [
        'Add a few tracks or a service to your profile so people know what you do. You can change any of it later.',
      ],
      action: { label: 'Finish your profile', url: `/@${data.handle}` },
    }),

  verifyEmail: (data) =>
    build('Confirm your email address', {
      heading: 'Confirm your email address',
      // The code is stated before the button. On a phone the link opens a
      // different app from the one holding the message, so the code is usually
      // the shorter path — and it is the part someone will scroll back to look
      // for, which makes burying it under the button the wrong order.
      intro: data.code
        ? `Hi ${data.displayName}, your confirmation code is ${data.code} — or use the button below.`
        : `Hi ${data.displayName}, confirm this address to finish setting up your account.`,
      action: { label: 'Confirm email address', url: data.verifyUrl },
      outro: `This expires in ${data.expiresInHours} hours. If you did not create an account, ignore this email.`,
    }),

  passwordReset: (data) =>
    build('Reset your password', {
      heading: 'Reset your password',
      intro: data.code
        ? `Hi ${data.displayName}, your reset code is ${data.code} — or use the button below.`
        : `Hi ${data.displayName}, use the link below to choose a new password.`,
      action: { label: 'Choose a new password', url: data.resetUrl },
      outro: `This link expires in ${data.expiresInMinutes} minutes and can be used once. If you did not ask for a reset, your password is unchanged and no action is needed.`,
    }),

  newMessage: (data) =>
    build(`New message from ${data.senderName}`, {
      heading: `${data.senderName} sent you a message`,
      intro: `Hi ${data.displayName}, you have a new message.`,
      quote: preview(data.preview),
      action: { label: 'Read and reply', url: data.conversationUrl },
    }),

  projectRequest: (data) =>
    build(`New project request: ${data.projectTitle}`, {
      heading: 'You have a new project request',
      intro: `Hi ${data.displayName}, ${data.requesterName} would like to work with you on “${data.projectTitle}”.`,
      paragraphs: data.budget ? [`Proposed budget: ${money(data.budget)}.`] : [],
      action: { label: 'Review the request', url: data.projectUrl },
    }),

  projectAccepted: (data) =>
    build(`${data.producerName} accepted your project`, {
      heading: 'Your project was accepted',
      intro: `Hi ${data.displayName}, ${data.producerName} accepted “${data.projectTitle}”.`,
      paragraphs: ['Agree the milestones and fund the first one to get started.'],
      action: { label: 'Open the project', url: data.projectUrl },
    }),

  milestoneSubmitted: (data) =>
    build(`Milestone submitted: ${data.milestoneTitle}`, {
      heading: 'A milestone is ready for review',
      intro: `Hi ${data.displayName}, “${data.milestoneTitle}” on “${data.projectTitle}” has been submitted for your review.`,
      paragraphs: data.dueAt ? [`Please review by ${data.dueAt}.`] : [],
      action: { label: 'Review the milestone', url: data.projectUrl },
    }),

  milestoneAccepted: (data) =>
    build(`Milestone accepted: ${data.milestoneTitle}`, {
      heading: 'Your milestone was accepted',
      intro: `Hi ${data.displayName}, “${data.milestoneTitle}” on “${data.projectTitle}” was accepted.`,
      paragraphs: data.released ? [`${money(data.released)} has been released to your balance.`] : [],
      action: { label: 'Open the project', url: data.projectUrl },
    }),

  paymentConfirmation: (data) =>
    build(`Your ${getEnv().appName} receipt (${data.orderReference})`, {
      heading: 'Payment confirmed',
      intro: `Hi ${data.displayName}, thank you — your payment of ${money(data.total)} went through.`,
      paragraphs: [
        `Order ${data.orderReference} · ${data.itemCount} ${data.itemCount === 1 ? 'item' : 'items'}.`,
        'Your downloads and licences are available in your account.',
      ],
      action: { label: 'View your receipt', url: data.receiptUrl },
    }),

  rightsRecordReady: (data) =>
    build(`Your rights record for “${data.workTitle}” is ready`, {
      heading: 'Your rights record is ready',
      intro: `Hi ${data.displayName}, the ${data.recordKind} record for “${data.workTitle}” has been generated.`,
      paragraphs: [
        'It lists the contributors, splits and evidence recorded at the time it was issued. Keep a copy with your own files.',
      ],
      action: { label: 'Open the record', url: data.recordUrl },
    }),

  disputeNotice: (data) =>
    build(`Dispute opened: ${data.disputeReference}`, {
      heading: 'A dispute has been opened',
      intro: `Hi ${data.displayName}, a dispute was opened about ${data.subject}.`,
      paragraphs: [
        data.respondByLabel
          ? `Add your side and any evidence by ${data.respondByLabel}. If we hear nothing, the case is decided on the information we already have.`
          : 'Add your side and any evidence so the case can be reviewed.',
      ],
      action: { label: 'Open the dispute', url: data.disputeUrl },
      outro: 'You receive this email because it concerns money or rights on your account.',
    }),

  copyrightReportUpdate: (data) =>
    build(`Copyright report ${data.reportReference}: ${data.status}`, {
      heading: 'Update on your copyright report',
      intro: `Hi ${data.displayName}, report ${data.reportReference} is now ${data.status}.`,
      quote: data.note ? preview(data.note, 600) : undefined,
      action: { label: 'View the report', url: data.reportUrl },
    }),

  connectionRequest: (data) =>
    build(`${data.requesterName} wants to connect`, {
      heading: 'New connection request',
      intro: `Hi ${data.displayName}, ${data.requesterName} (@${data.requesterHandle}) would like to connect with you.`,
      action: { label: 'Review the request', url: data.connectionsUrl },
    }),

  producerEnquiry: (data) =>
    build(
      data.serviceTitle
        ? `Enquiry about ${data.serviceTitle}`
        : `${data.enquirerName} sent you an enquiry`,
      {
        heading: 'You have a new enquiry',
        intro: data.serviceTitle
          ? `Hi ${data.displayName}, ${data.enquirerName} asked about “${data.serviceTitle}”.`
          : `Hi ${data.displayName}, ${data.enquirerName} sent you an enquiry.`,
        quote: preview(data.preview),
        action: { label: 'Read the enquiry', url: data.enquiryUrl },
      },
    ),
}

export function renderEmail<K extends EmailTemplateName>(
  template: K,
  data: EmailTemplateData[K],
): RenderedEmail {
  return emailTemplates[template](data)
}
