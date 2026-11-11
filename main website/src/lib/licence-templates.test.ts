import { describe, expect, it } from 'vitest'
import {
  buildPlaceholders,
  formatLimit,
  formatTerm,
  getSystemLicenceTemplate,
  LEGAL_REVIEW_NOTICE,
  LICENCE_TEMPLATE_KEYS,
  LicenceTemplateError,
  placeholdersUsed,
  renderLicenceBody,
  renderTemplateBody,
  SYSTEM_LICENCE_TEMPLATES,
  type LicenceRenderInput,
} from './licence-templates'

const baseInput: LicenceRenderInput = {
  licenceNumber: 'ROR-L-2026-ABCD2345',
  issuedAt: new Date('2026-08-12T10:30:00.000Z'),
  licensor: { displayName: 'Nova Sound', handle: 'novasound' },
  licensee: { displayName: 'Mara Vale', handle: 'maravale' },
  work: {
    title: 'Blue Hour',
    slug: 'blue-hour',
    bpm: 142,
    musicalKey: 'F minor',
    sampleDeclaration: 'NO_SAMPLES',
  },
  option: {
    name: 'Premium WAV',
    priceMinor: 7900,
    currency: 'EUR',
    fileFormats: ['WAV 24-bit', 'MP3 320kbps'],
    includesStems: false,
    isExclusive: false,
    distributionLimit: 10_000,
    streamLimit: null,
    videoLimit: 0,
    radioStationLimit: 2,
    allowsCommercialUse: true,
    allowsMonetizedVideo: true,
    allowsLivePerformance: true,
    allowsMusicVideo: true,
    allowsRadio: true,
    allowsContentId: false,
    termMonths: 36,
    territory: 'WORLDWIDE',
  },
  templateName: 'Premium WAV',
  templateVersion: 1,
}

describe('limit formatting', () => {
  it('distinguishes unlimited from not permitted', () => {
    // The single most consequential distinction in the whole model: null is
    // "uncapped", 0 is "you may not do this at all".
    expect(formatLimit(null, 'audio streams')).toBe('Unlimited audio streams')
    expect(formatLimit(0, 'audio streams')).toBe('Not permitted')
    expect(formatLimit(0, 'audio streams')).not.toBe(formatLimit(null, 'audio streams'))
  })

  it('formats a finite cap with a thousands separator', () => {
    expect(formatLimit(10_000, 'distributed copies')).toBe('Up to 10,000 distributed copies')
  })

  it('describes a perpetual term without claiming it is unconditional', () => {
    expect(formatTerm(null)).toMatch(/does not expire/i)
    expect(formatTerm(null)).toMatch(/clause 7/)
    expect(formatTerm(24)).toBe(
      '24 months from the issue date, after which the rights in clause 3 end unless renewed',
    )
  })
})

describe('placeholder rendering', () => {
  it('interpolates every commercial term into the body', () => {
    const body = renderLicenceBody(getSystemLicenceTemplate('premium-wav').bodyMarkdown, baseInput)

    expect(body).toContain('ROR-L-2026-ABCD2345')
    expect(body).toContain('Blue Hour')
    expect(body).toContain('Nova Sound')
    expect(body).toContain('Mara Vale')
    expect(body).toContain('Up to 10,000 distributed copies')
    expect(body).toContain('Unlimited audio streams')
    expect(body).toContain('2026-08-12')
    // No unrendered placeholder may ever reach a buyer.
    expect(body).not.toMatch(/\{\{|\}\}/)
  })

  it('throws rather than emitting an unknown placeholder', () => {
    expect(() => renderTemplateBody('Fee: {{price}} and {{mystery}}', { price: '€79.00' })).toThrow(
      LicenceTemplateError,
    )
  })

  it('renders every system template without leaving a placeholder behind', () => {
    for (const template of SYSTEM_LICENCE_TEMPLATES) {
      const body = renderLicenceBody(template.bodyMarkdown, {
        ...baseInput,
        templateName: template.name,
        option: { ...baseInput.option, isExclusive: template.isExclusive },
      })
      expect(body, template.key).not.toMatch(/\{\{|\}\}/)
    }
  })

  it('only uses placeholders the term map actually provides', () => {
    const provided = new Set(Object.keys(buildPlaceholders(baseInput)))
    for (const template of SYSTEM_LICENCE_TEMPLATES) {
      for (const token of placeholdersUsed(template.bodyMarkdown)) {
        expect(provided.has(token), `${template.key} uses {{${token}}}`).toBe(true)
      }
    }
  })
})

describe('legal safety of the templates', () => {
  it('carries the pending-review notice in every stored body', () => {
    for (const template of SYSTEM_LICENCE_TEMPLATES) {
      expect(template.bodyMarkdown, template.key).toContain('TEMPLATE PENDING LEGAL REVIEW')
      expect(template.bodyMarkdown, template.key).toContain('not legal advice')
    }
  })

  it('carries the notice through to the rendered licence', () => {
    const body = renderLicenceBody(getSystemLicenceTemplate('basic-mp3').bodyMarkdown, baseInput)
    expect(body).toContain(LEGAL_REVIEW_NOTICE)
  })

  it('says in every body that the tier name is a label, not a legal conclusion', () => {
    for (const template of SYSTEM_LICENCE_TEMPLATES) {
      expect(template.bodyMarkdown, template.key).toMatch(/product (label|name)/i)
    }
  })

  it('states in the exclusive template that copyright is not assigned', () => {
    const exclusive = getSystemLicenceTemplate('exclusive')
    expect(exclusive.bodyMarkdown).toMatch(/not.*transfer of copyright/i)
    expect(exclusive.bodyMarkdown).toMatch(/Copyright is not assigned/i)
    // Prior non-exclusive buyers keep what they bought — the most common and
    // most expensive misunderstanding about "exclusive".
    expect(exclusive.bodyMarkdown).toMatch(/does \*\*not\*\* cancel licences already sold/i)
  })

  it('states in the unlimited template that it is still non-exclusive', () => {
    expect(getSystemLicenceTemplate('unlimited').bodyMarkdown).toMatch(/is \*\*not\*\* exclusive/i)
  })

  it('marks exclusivity on the template rather than leaving it to pricing', () => {
    const exclusiveKeys = SYSTEM_LICENCE_TEMPLATES.filter((t) => t.isExclusive).map((t) => t.key)
    expect(exclusiveKeys).toEqual(['exclusive'])
  })

  it('offers exactly the documented tier set', () => {
    expect(SYSTEM_LICENCE_TEMPLATES.map((template) => template.key)).toEqual([
      ...LICENCE_TEMPLATE_KEYS,
    ])
  })

  it('rejects an unknown template key', () => {
    expect(() => getSystemLicenceTemplate('platinum')).toThrow(LicenceTemplateError)
  })
})
