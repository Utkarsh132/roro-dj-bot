import type { Metadata } from 'next'
import { LegalPage, Section } from '@/components/legal/legal-page'
import { LEGAL_DOCUMENTS, hasImprintDetails, imprintDetails } from '@/lib/legal'

export const metadata: Metadata = {
  title: 'Impressum',
  description: 'Anbieterkennzeichnung nach § 5 DDG.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/impressum' },
}

/**
 * Impressum — § 5 DDG (formerly § 5 TMG) and § 18 Abs. 2 MStV.
 *
 * Legally required, must be reachable from every page in at most two clicks,
 * and must be complete. A missing or incomplete Impressum is the single most
 * commonly abgemahnt defect on German commercial sites, and it is also the one
 * thing here that cannot be written by an agent: the details must be the real
 * legal entity, address and contact of the operator.
 *
 * Rather than inventing plausible-looking values, this page reads them from the
 * environment and renders a blocking notice when they are absent. Fabricated
 * company details would be worse than none — they are themselves a false
 * statement to consumers.
 */
export default function ImpressumPage() {
  const d = imprintDetails()
  const configured = hasImprintDetails()

  return (
    <LegalPage title={LEGAL_DOCUMENTS.impressum.title} version={LEGAL_DOCUMENTS.impressum.version}>
      {!configured && (
        <div
          className="rounded-lg border p-4 text-sm"
          style={{
            borderColor: 'color-mix(in oklab, #e5484d 55%, var(--border-subtle))',
            background: 'color-mix(in oklab, #e5484d 10%, transparent)',
            color: 'var(--text-primary)',
          }}
        >
          <p>
            <strong>Diese Seite ist noch nicht ausgefüllt.</strong>
          </p>
          <p className="mt-2" style={{ color: 'var(--text-secondary)' }}>
            Die Anbieterkennzeichnung nach § 5 DDG ist gesetzlich vorgeschrieben. Sie muss die
            echten Angaben des Betreibers enthalten und wurde bewusst nicht mit Platzhaltern
            gefüllt. Setze die Umgebungsvariablen <code>IMPRINT_LEGAL_NAME</code>,{' '}
            <code>IMPRINT_ADDRESS</code> und <code>IMPRINT_EMAIL</code> (optional{' '}
            <code>IMPRINT_REPRESENTED_BY</code>, <code>IMPRINT_PHONE</code>,{' '}
            <code>IMPRINT_VAT_ID</code>, <code>IMPRINT_REGISTER</code>,{' '}
            <code>IMPRINT_CONTENT_RESPONSIBLE</code>).
          </p>
          <p className="mt-2" style={{ color: 'var(--text-secondary)' }}>
            Bis dahin darf die Seite nicht öffentlich beworben und nicht für Suchmaschinen
            freigegeben werden.
          </p>
        </div>
      )}

      <Section n={1} title="Angaben gemäß § 5 DDG">
        <dl className="flex flex-col gap-2">
          <Row label="Anbieter" value={d.legalName} />
          <Row label="Anschrift" value={d.address} multiline />
          <Row label="Vertreten durch" value={d.represented} />
          <Row label="Handelsregister" value={d.register} />
          <Row label="Umsatzsteuer-ID" value={d.vatId} />
        </dl>
        {d.vatId === null && configured && (
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Ohne Umsatzsteuer-Identifikationsnummer nach § 27a UStG entfällt diese Angabe — etwa bei
            Anwendung der Kleinunternehmerregelung nach § 19 UStG.
          </p>
        )}
      </Section>

      <Section n={2} title="Kontakt">
        <dl className="flex flex-col gap-2">
          <Row label="E-Mail" value={d.email} />
          <Row label="Telefon" value={d.phone} />
        </dl>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          § 5 DDG verlangt Angaben, die eine schnelle elektronische Kontaktaufnahme und unmittelbare
          Kommunikation ermöglichen. Eine E-Mail-Adresse allein genügt nach der Rechtsprechung nur,
          wenn zusätzlich ein zweiter, ebenso schneller Kommunikationsweg angeboten wird — etwa
          Telefon oder ein Kontaktformular mit zugesagter kurzer Reaktionszeit.
        </p>
      </Section>

      <Section n={3} title="Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV">
        <dl className="flex flex-col gap-2">
          <Row label="Verantwortlich" value={d.contentResponsible ?? d.represented} />
        </dl>
      </Section>

      <Section n={4} title="Verbraucherstreitbeilegung">
        <p>
          Die Europäische Kommission hat ihre Plattform zur Online-Streitbeilegung zum 20. Juli 2025
          eingestellt; ein Link darauf entfällt daher. Zur Teilnahme an einem
          Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle sind wir nicht
          verpflichtet und nicht bereit.
        </p>
      </Section>

      <Section n={5} title="Haftung für Inhalte und Links">
        <p>
          Als Diensteanbieter sind wir für eigene Inhalte auf diesen Seiten nach den allgemeinen
          Gesetzen verantwortlich. Für von Nutzern eingestellte Inhalte sind wir nicht verpflichtet,
          übermittelte oder gespeicherte fremde Informationen zu überwachen oder nach Umständen zu
          forschen, die auf eine rechtswidrige Tätigkeit hinweisen. Verpflichtungen zur Entfernung
          oder Sperrung der Nutzung von Informationen nach den allgemeinen Gesetzen bleiben davon
          unberührt; eine diesbezügliche Haftung ist erst ab dem Zeitpunkt der Kenntnis einer
          konkreten Rechtsverletzung möglich. Bei Bekanntwerden entsprechender Rechtsverletzungen
          entfernen wir diese Inhalte umgehend.
        </p>
        <p>
          Unser Angebot enthält Links zu externen Websites Dritter, auf deren Inhalte wir keinen
          Einfluss haben. Für diese fremden Inhalte ist stets der jeweilige Anbieter oder Betreiber
          verantwortlich.
        </p>
      </Section>
    </LegalPage>
  )
}

function Row({
  label,
  value,
  multiline = false,
}: {
  label: string
  value: string | null
  multiline?: boolean
}) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="min-w-[10rem] font-mono text-xs tracking-wide uppercase" style={{ color: 'var(--text-muted)' }}>
        {label}
      </dt>
      <dd style={{ color: value ? 'var(--text-primary)' : 'var(--text-muted)' }}>
        {value ? (
          multiline ? (
            <span className="whitespace-pre-line">{value}</span>
          ) : (
            value
          )
        ) : (
          <em>nicht angegeben</em>
        )}
      </dd>
    </div>
  )
}
