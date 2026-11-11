import 'server-only'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getEnv } from '@/lib/env'
import type { Transporter } from 'nodemailer'
import { AppError } from '@/lib/errors'

/**
 * Email delivery drivers.
 *
 * The driver's only job is to hand a rendered message to a transport. Nothing
 * here decides whether a message *should* be sent — that is the email
 * service's job — and nothing here pretends to have sent something it did not:
 * the SMTP driver refuses loudly rather than dropping mail into a void.
 */

export interface OutgoingEmail {
  to: string
  from: string
  subject: string
  text: string
  html: string
  replyTo?: string
  headers?: Record<string, string>
}

export interface DeliveryResult {
  /** Stable id from the transport, when it provides one. */
  messageId: string
  /** Where the message went, for logs and for the dev mailbox UI. */
  detail?: string
}

export interface EmailDriver {
  readonly name: 'console' | 'file' | 'smtp'
  send(message: OutgoingEmail): Promise<DeliveryResult>
}

const MAIL_DIR = '.mail'

function messageId(): string {
  const host = new URL(getEnv().appUrl).hostname
  return `${Date.now()}.${randomUUID()}@${host}`
}

/** RFC 2822-ish message with both alternatives, readable in any mail client. */
export function toEml(message: OutgoingEmail, id: string): string {
  const boundary = `roro-${id.split('@')[0]}`
  const headers: Record<string, string> = {
    'Message-ID': `<${id}>`,
    Date: new Date().toUTCString(),
    From: message.from,
    To: message.to,
    Subject: encodeHeader(message.subject),
    'MIME-Version': '1.0',
    'Content-Type': `multipart/alternative; boundary="${boundary}"`,
    ...(message.replyTo ? { 'Reply-To': message.replyTo } : {}),
    ...(message.headers ?? {}),
  }

  const head = Object.entries(headers)
    .map(([key, value]) => `${key}: ${sanitiseHeaderValue(value)}`)
    .join('\r\n')

  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.text,
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.html,
    `--${boundary}--`,
    '',
  ].join('\r\n')

  return `${head}\r\n\r\n${body}`
}

/** Header injection guard: a newline in a subject would forge headers. */
function sanitiseHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

function encodeHeader(value: string): string {
  // Non-ASCII subjects need MIME encoded-words to survive transport.
   
  if (!/[^\x00-\x7F]/.test(value)) return sanitiseHeaderValue(value)
  return `=?UTF-8?B?${Buffer.from(sanitiseHeaderValue(value), 'utf8').toString('base64')}?=`
}

class ConsoleDriver implements EmailDriver {
  readonly name = 'console' as const

  async send(message: OutgoingEmail): Promise<DeliveryResult> {
    const id = messageId()
    console.info(
      [
        '',
        '──────── email ────────',
        `to:      ${message.to}`,
        `from:    ${message.from}`,
        `subject: ${message.subject}`,
        '',
        message.text,
        '───────────────────────',
        '',
      ].join('\n'),
    )
    return { messageId: id, detail: 'console' }
  }
}

class FileDriver implements EmailDriver {
  readonly name = 'file' as const

  async send(message: OutgoingEmail): Promise<DeliveryResult> {
    const id = messageId()
    const dir = resolve(process.cwd(), MAIL_DIR)
    await mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const safeTo = message.to.replace(/[^a-z0-9@._-]/gi, '_')
    const path = join(dir, `${stamp}-${safeTo}.eml`)
    await writeFile(path, toEml(message, id), 'utf8')
    return { messageId: id, detail: path }
  }
}

/**
 * SMTP delivery via nodemailer.
 *
 * The transport is created once and reused: nodemailer pools connections, and
 * opening a fresh TLS session per message is both slow and a good way to get
 * rate-limited by a provider that counts connections rather than messages.
 *
 * Credentials come from SMTP_URL and are parsed by `parseSmtpUrl`, which is
 * also what validates them — note that a username containing an `@`, which is
 * the normal shape for Brevo and several others, must be percent-encoded in the
 * URL or the parser cannot tell where the credentials end.
 *
 * Errors are rethrown with the provider's own message attached, because
 * "delivery failed" without the reason turns a five-minute fix (wrong key,
 * unverified sender, blocked port) into an afternoon.
 */
class SmtpDriver implements EmailDriver {
  readonly name = 'smtp' as const

  private transport: Transporter | null = null

  private async getTransport(): Promise<Transporter> {
    if (this.transport) return this.transport

    const url = getEnv().email.smtpUrl
    if (!url) {
      throw new AppError(
        'INTERNAL',
        'SMTP credentials required: set SMTP_URL to send mail with EMAIL_DRIVER=smtp.',
      )
    }

    const parsed = parseSmtpUrl(url)
    const { createTransport } = await import('nodemailer')

    this.transport = createTransport({
      host: parsed.host,
      port: parsed.port,
      // Implicit TLS on 465; 587 and 25 start plaintext and upgrade.
      secure: parsed.secure,
      auth:
        parsed.username !== undefined
          ? { user: parsed.username, pass: parsed.password ?? '' }
          : undefined,
      pool: true,
      maxConnections: 2,
      // A hung provider must not hold a queue worker open indefinitely.
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    })

    return this.transport
  }

  async send(message: OutgoingEmail): Promise<DeliveryResult> {
    const transport = await this.getTransport()
    const id = messageId()

    try {
      const info = await transport.sendMail({
        from: message.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        messageId: `<${id}>`,
      })

      // The provider's id is what support will ask for, so prefer it.
      return { messageId: info.messageId ?? id, detail: `smtp:${info.response ?? 'accepted'}` }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const parsed = parseSmtpUrl(getEnv().email.smtpUrl ?? '')
      throw new AppError('INTERNAL', `SMTP delivery failed: ${reason}`, {
        logDetail: { host: parsed.host, port: parsed.port, secure: parsed.secure },
      })
    }
  }
}

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  username?: string
  password?: string
}

/** Parsed for validation and logging — the password is never logged. */
export function parseSmtpUrl(url: string): SmtpConfig {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new AppError('INTERNAL', 'SMTP_URL is not a valid URL.')
  }

  const secure = parsed.protocol === 'smtps:'
  if (!secure && parsed.protocol !== 'smtp:') {
    throw new AppError('INTERNAL', 'SMTP_URL must use the smtp: or smtps: scheme.')
  }

  return {
    host: parsed.hostname,
    port: parsed.port ? Number.parseInt(parsed.port, 10) : secure ? 465 : 587,
    secure,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
  }
}

let cached: EmailDriver | null = null

export function getEmailDriver(): EmailDriver {
  if (cached) return cached
  const driver = getEnv().email.driver
  cached = driver === 'file' ? new FileDriver() : driver === 'smtp' ? new SmtpDriver() : new ConsoleDriver()
  return cached
}

/** Test-only: drop the cached driver so a changed env takes effect. */
export function resetEmailDriverCache(): void {
  cached = null
}
