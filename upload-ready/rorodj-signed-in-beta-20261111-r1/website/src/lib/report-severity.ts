import type { ReportReason } from '@/generated/prisma'

/**
 * How urgently a report has to be looked at.
 *
 * A single queue ordered by arrival is the failure mode this exists to prevent:
 * a child-safety report filed on a busy afternoon sits behind forty spam
 * reports, and the platform's answer to "how long did that take you" is "we
 * were working through them in order". Order of arrival is a fair rule for
 * complaints and a negligent one for harm.
 *
 * Three tiers, because more would be a taxonomy nobody applies consistently:
 *
 *  - CRITICAL — someone may be in danger, or the platform has a legal duty
 *    that starts running the moment the report is filed. Always first, never
 *    batched, and never auto-closed by a bulk action.
 *  - HIGH — a person is being targeted. Not an emergency, but a queue delay is
 *    experienced by the victim as the platform siding with the person doing it.
 *  - NORMAL — content and commercial disputes. Order of arrival is fine here.
 */
export type ReportSeverity = 'CRITICAL' | 'HIGH' | 'NORMAL'

const CRITICAL: ReportReason[] = [
  // Legal reporting duties attach to these, and the clock starts at receipt.
  'MINOR_SAFETY',
  'NON_CONSENSUAL_IMAGERY',
  'VIOLENT_THREAT',
  // Not an enforcement action at all: the response is support resources and a
  // human, and a delay here is measured in the worst possible units.
  'SELF_HARM',
]

const HIGH: ReportReason[] = [
  'SEXUAL_HARASSMENT',
  'HARASSMENT',
  'HATE_SPEECH',
  'PRIVATE_INFORMATION',
  'ILLEGAL_CONTENT',
  'IMPERSONATION',
]

export function reportSeverity(reason: ReportReason): ReportSeverity {
  if (CRITICAL.includes(reason)) return 'CRITICAL'
  if (HIGH.includes(reason)) return 'HIGH'
  return 'NORMAL'
}

/** Sort key: lower sorts first. */
export function severityRank(reason: ReportReason): number {
  const severity = reportSeverity(reason)
  return severity === 'CRITICAL' ? 0 : severity === 'HIGH' ? 1 : 2
}

/**
 * What the reporter is told, per reason.
 *
 * Two of these say something the others do not, and it matters: a person
 * reporting self-harm needs to know help exists rather than that a ticket was
 * filed, and a person reporting child safety needs to know it is not sitting in
 * an ordinary queue. Everything else gets the same honest, unembellished
 * acknowledgement — promising a specific response time the platform cannot keep
 * is worse than promising nothing.
 */
export function reporterAcknowledgement(reason: ReportReason): string {
  switch (reason) {
    case 'SELF_HARM':
      return 'Thank you for telling us. Someone will look at this as a priority. If you or someone else is in immediate danger, please contact your local emergency services — we cannot provide emergency help ourselves.'
    case 'MINOR_SAFETY':
      return 'Thank you. Reports about the safety of a minor are treated as our highest priority and are reviewed ahead of everything else.'
    case 'NON_CONSENSUAL_IMAGERY':
      return 'Thank you. This is treated as a priority and the content is restricted from view while it is reviewed.'
    case 'VIOLENT_THREAT':
      return 'Thank you. Threats are reviewed as a priority. If you believe you are in immediate danger, please contact your local emergency services.'
    default:
      return 'Thanks — this has been sent to our moderation team.'
  }
}

/** Labels for the report form and the moderation queue. */
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  SPAM: 'Spam or scam',
  HARASSMENT: 'Harassment or bullying',
  SEXUAL_HARASSMENT: 'Unwanted sexual messages or advances',
  HATE_SPEECH: 'Hate speech',
  SEXUAL_CONTENT: 'Sexual content',
  NON_CONSENSUAL_IMAGERY: 'Intimate images shared without consent',
  MINOR_SAFETY: 'Involves someone under 18',
  VIOLENT_THREAT: 'Threat of violence',
  SELF_HARM: 'Self-harm or suicide',
  PRIVATE_INFORMATION: 'Private information posted without permission',
  ILLEGAL_CONTENT: 'Illegal goods or services',
  IMPERSONATION: 'Pretending to be someone else',
  COPYRIGHT: 'Copyright or rights infringement',
  FRAUD: 'Fraud or non-delivery',
  OFF_PLATFORM_PAYMENT: 'Asking to pay outside RORO',
  OTHER: 'Something else',
}
