import type { Metadata } from 'next'
import Link from 'next/link'
import { Clauses, LegalPage, Section } from '@/components/legal/legal-page'
import { LEGAL_DOCUMENTS, imprintDetails } from '@/lib/legal'

export const metadata: Metadata = {
  title: 'Datenschutz',
  description: 'Wie RORO music personenbezogene Daten verarbeitet — Zwecke, Rechtsgrundlagen, Speicherdauer und deine Rechte.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/datenschutz' },
}

/**
 * Datenschutzerklärung (Art. 13/14 DSGVO).
 *
 * Written against what the code actually does, not a template. Every category
 * below maps to a real model in prisma/schema.prisma, and the cookie list is
 * the four cookies the app genuinely sets. If a future change adds a tracker,
 * an external API call or a new cookie, this page is part of that change —
 * a privacy policy that describes a different system than the one running is
 * worse than none, because it is a documented false statement.
 *
 * DRAFT. Not reviewed by a lawyer.
 */
export default function DatenschutzPage() {
  const imprint = imprintDetails()
  const controller = imprint.legalName ?? '[Verantwortlicher — siehe Impressum]'

  return (
    <LegalPage
      title={LEGAL_DOCUMENTS.datenschutz.title}
      version={LEGAL_DOCUMENTS.datenschutz.version}
    >
      <p>
        Wir nehmen den Schutz deiner Daten ernst. Diese Erklärung beschreibt, welche
        personenbezogenen Daten wir bei der Nutzung von RORO music verarbeiten, warum, auf welcher
        Rechtsgrundlage und wie lange.
      </p>

      <Section n={1} title="Verantwortlicher">
        <p>
          Verantwortlich im Sinne der Datenschutz-Grundverordnung (DSGVO) ist {controller}. Die
          vollständigen Kontaktdaten stehen im{' '}
          <Link href={LEGAL_DOCUMENTS.impressum.href} className="underline">
            Impressum
          </Link>
          .
        </p>
        <p>
          Eine Datenschutzbeauftragte oder einen Datenschutzbeauftragten haben wir nicht bestellt;
          eine Bestellpflicht nach § 38 BDSG besteht derzeit nicht. Bei Fragen zum Datenschutz
          wende dich an die im Impressum genannte Adresse.
        </p>
      </Section>

      <Section n={2} title="Hosting und Speicherort">
        <Clauses
          items={[
            'RORO wird auf Servern in Frankfurt am Main (Deutschland) betrieben. Anbieter der Infrastruktur ist DigitalOcean, LLC, mit dem ein Auftragsverarbeitungsvertrag nach Art. 28 DSGVO besteht.',
            'Die Server stehen in der Europäischen Union. Der Verantwortliche selbst hat seinen Sitz außerhalb der EU; Zugriffe auf personenbezogene Daten aus dem Sitzstaat — etwa für Administration und Support — sind daher Übermittlungen in ein Drittland im Sinne des Kapitels V DSGVO. Für Indien besteht kein Angemessenheitsbeschluss der EU-Kommission, weshalb diese Übermittlungen auf Standardvertragsklauseln nach Art. 46 Abs. 2 lit. c DSGVO gestützt werden.',
            'Weil der Verantwortliche nicht in der Union niedergelassen ist, aber Personen in der Union Dienste anbietet, gilt die DSGVO nach Art. 3 Abs. 2 lit. a unmittelbar. Ein Vertreter in der Union nach Art. 27 DSGVO wird benannt; die Kontaktdaten werden hier und im Impressum veröffentlicht, sobald die Benennung erfolgt ist.',
            'Rechtsgrundlage ist unser berechtigtes Interesse an einem sicheren und effizienten Betrieb der Plattform (Art. 6 Abs. 1 lit. f DSGVO) sowie die Erfüllung des Nutzungsvertrags (Art. 6 Abs. 1 lit. b DSGVO).',
          ]}
        />
      </Section>

      <Section n={3} title="Server-Logdaten">
        <p>
          Beim Aufruf der Seite verarbeitet der Webserver technisch notwendige Zugriffsdaten:
          angefragte Adresse, Zeitpunkt, HTTP-Statuscode, übertragene Datenmenge, Referrer und
          User-Agent. Diese Daten sind für die Auslieferung der Seite und für die Erkennung von
          Störungen und Angriffen erforderlich.
        </p>
        <p>
          Rechtsgrundlage: Art. 6 Abs. 1 lit. f DSGVO (Sicherheit und Stabilität des Betriebs).
          Speicherdauer: kurzfristig, in der Regel nicht länger als 14 Tage, danach automatische
          Löschung. Eine Zusammenführung mit anderen Datenquellen zu Profilbildungszwecken findet
          nicht statt.
        </p>
      </Section>

      <Section n={4} title="Nutzerkonto und Profil">
        <Clauses
          items={[
            'Zur Registrierung verarbeiten wir E-Mail-Adresse, Anzeigename, Nutzername (Handle) und ein Passwort. Das Passwort speichern wir ausschließlich als kryptografischen Hash, niemals im Klartext.',
            'Freiwillige Profilangaben — Kurzbeschreibung, Stadt, Sprachen, Genres, Instrumente, Fähigkeiten, Verfügbarkeit, GEMA-Status, Links — verarbeiten wir, weil sie den Zweck des Marktplatzes erfüllen: andere Nutzer sollen dich finden und einschätzen können. Diese Angaben sind öffentlich sichtbar, soweit du sie machst.',
            'Rechtsgrundlage: Art. 6 Abs. 1 lit. b DSGVO (Erfüllung des Nutzungsvertrags).',
            'Speicherdauer: bis zur Löschung des Kontos. Danach werden die Daten gelöscht, soweit keine gesetzliche Aufbewahrungspflicht besteht (siehe Ziffer 11).',
          ]}
        />
      </Section>

      <Section n={5} title="Anmeldung und Sitzungen">
        <p>
          Für die Anmeldung erzeugen wir ein zufälliges Sitzungs-Token. In der Datenbank speichern
          wir davon nur einen SHA-256-Hash — ein Datenbankabzug lässt sich dadurch nicht als
          gültige Anmeldung wiederverwenden. Zusätzlich speichern wir zu jeder Sitzung den
          User-Agent und einen <strong>pseudonymisierten</strong> Wert deiner IP-Adresse. Die
          IP-Adresse selbst wird nicht im Klartext gespeichert.
        </p>
        <p>
          Zweck: Erkennung missbräuchlicher Anmeldungen und Möglichkeit, eigene Sitzungen zu
          widerrufen. Rechtsgrundlage: Art. 6 Abs. 1 lit. b und lit. f DSGVO. Sitzungen laufen
          spätestens nach 30 Tagen Inaktivität ab.
        </p>
      </Section>

      <Section n={6} title="Cookies">
        <p>
          RORO setzt ausschließlich eigene, technisch notwendige beziehungsweise von dir
          ausdrücklich angeforderte Cookies. <strong>Wir setzen keine Tracking-, Werbe- oder
          Analyse-Cookies Dritter.</strong> Aus diesem Grund benötigen wir nach § 25 Abs. 2 TDDDG
          keine Einwilligung und zeigen kein Cookie-Banner.
        </p>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>
            <code>roro_session</code> — hält dich angemeldet. Erforderlich. Laufzeit bis zu 30 Tage,
            httpOnly.
          </li>
          <li>
            <code>roro_csrf</code> — schützt vor Cross-Site-Request-Forgery. Erforderlich.
          </li>
          <li>
            <code>roro_cart</code> — merkt sich den Warenkorb, auch ohne Anmeldung. Von dir durch
            das Hinzufügen eines Artikels angefordert.
          </li>
          <li>
            <code>roro_locale</code> — merkt sich die gewählte Sprache. Von dir durch die
            Sprachauswahl angefordert.
          </li>
        </ul>
      </Section>

      <Section n={7} title="Hochgeladene Inhalte">
        <Clauses
          items={[
            'Lädst du Audiodateien, Bilder oder Projektdateien hoch, speichern wir diese Dateien sowie technische Metadaten (Dateiname, Größe, Format, Dauer, erzeugte Vorschau- und Wellenformdaten).',
            'Nicht öffentliche Dateien — Masters, Stems, Projektlieferungen, Nachrichtenanhänge, Beweismittel in Streitfällen — sind nicht frei abrufbar. Der Zugriff wird pro Datei anhand der Berechtigung geprüft und über zeitlich befristete, signierte Adressen ausgeliefert.',
            'Rechtsgrundlage: Art. 6 Abs. 1 lit. b DSGVO.',
          ]}
        />
      </Section>

      <Section n={8} title="Käufe, Zahlungen und Rechnungen">
        <Clauses
          items={[
            'Bei einem Kauf verarbeiten wir Bestell- und Vertragsdaten, Rechnungsangaben, gegebenenfalls die Umsatzsteuer-Identifikationsnummer sowie den Zahlungsstatus.',
            'Die Zahlungsabwicklung erfolgt über einen Zahlungsdienstleister. Zahlungsdaten wie vollständige Kartennummern werden von diesem verarbeitet und erreichen unsere Server nicht.',
            'Rechtsgrundlage: Art. 6 Abs. 1 lit. b DSGVO (Vertragserfüllung) sowie Art. 6 Abs. 1 lit. c DSGVO (handels- und steuerrechtliche Pflichten).',
          ]}
        />
      </Section>

      <Section n={9} title="Meldung an das Bundeszentralamt für Steuern (PStTG/DAC7)">
        <p>
          Als Betreiber einer digitalen Plattform sind wir nach dem Plattformen-
          Steuertransparenzgesetz verpflichtet, Angaben zu Anbietern und deren Vergütungen an das
          Bundeszentralamt für Steuern zu melden, wenn ein Anbieter in einem Kalenderjahr
          mindestens 30 relevante Transaktionen durchführt oder Vergütungen von mindestens
          2.000 Euro erhält. Übermittelt werden dabei insbesondere Name, Anschrift,
          Steueridentifikationsnummer, Geburtsdatum beziehungsweise Registernummer sowie die Höhe
          der Vergütungen.
        </p>
        <p>Rechtsgrundlage: Art. 6 Abs. 1 lit. c DSGVO (rechtliche Verpflichtung).</p>
      </Section>

      <Section n={10} title="Nachrichten, Benachrichtigungen und E-Mail">
        <Clauses
          items={[
            'Nachrichten zwischen Nutzern speichern wir, damit sie zugestellt und später gelesen werden können. Sie sind für uns technisch einsehbar; wir lesen sie nicht routinemäßig, sondern nur anlassbezogen bei Meldungen, Streitfällen oder rechtlichen Verpflichtungen.',
            'Transaktions-E-Mails — Verifizierung, Passwort-Zurücksetzung, Bestell- und Projektbenachrichtigungen — versenden wir auf Grundlage von Art. 6 Abs. 1 lit. b DSGVO. Benachrichtigungsarten lassen sich in den Kontoeinstellungen abwählen.',
            'Werbliche E-Mails versenden wir nur mit ausdrücklicher, im Double-Opt-in-Verfahren erteilter Einwilligung (Art. 6 Abs. 1 lit. a DSGVO). Diese Einwilligung kannst du jederzeit mit Wirkung für die Zukunft widerrufen.',
          ]}
        />
      </Section>

      <Section n={11} title="Reichweitenmessung">
        <p>
          Wir zählen Wiedergaben von Tracks und Profilaufrufe, um Anbietern eine Statistik über
          ihre eigenen Inhalte zu geben und offensichtliche Manipulation zu erkennen. Die Zählung
          erfolgt <strong>ausschließlich auf unseren eigenen Servern und pseudonymisiert</strong>:
          für nicht angemeldete Besucher wird aus IP-Adresse und User-Agent ein nicht
          rückrechenbarer Schlüssel gebildet, der nur der Entdopplung dient. Ein
          geräteübergreifendes Profil entsteht daraus nicht, und es werden keine Daten an Dritte
          übermittelt.
        </p>
        <p>Rechtsgrundlage: Art. 6 Abs. 1 lit. f DSGVO (berechtigtes Interesse an Reichweitenmessung).</p>
      </Section>

      <Section n={12} title="Speicherdauer">
        <Clauses
          items={[
            'Kontodaten: bis zur Löschung des Kontos.',
            'Rechnungs- und Buchungsbelege: 10 Jahre (§ 147 AO, § 257 HGB).',
            'Lizenz- und Rechtenachweise: für die Dauer der Vertragsbeziehung und darüber hinaus, solange Ansprüche daraus geltend gemacht werden können — diese Dokumente belegen, wer welche Rechte erworben hat.',
            'Einwilligungsnachweise (etwa die Zustimmung zu AGB und dieser Erklärung): für die Dauer der Nutzung und anschließend bis zum Ablauf der Verjährungsfristen, als Nachweis nach Art. 7 Abs. 1 DSGVO.',
            'Server-Logs: in der Regel 14 Tage.',
          ]}
        />
      </Section>

      <Section n={13} title="Empfänger">
        <p>
          Personenbezogene Daten geben wir nur weiter, soweit dies zur Vertragserfüllung
          erforderlich ist, wir gesetzlich dazu verpflichtet sind oder du eingewilligt hast.
          Empfänger sind der Hosting-Anbieter, der Zahlungsdienstleister, der E-Mail-Versanddienst
          sowie Finanz- und Strafverfolgungsbehörden im Rahmen gesetzlicher Pflichten. Mit
          Auftragsverarbeitern bestehen Verträge nach Art. 28 DSGVO. Ein Verkauf von Daten findet
          nicht statt.
        </p>
      </Section>

      <Section n={14} title="Deine Rechte">
        <Clauses
          items={[
            'Auskunft über die zu deiner Person gespeicherten Daten (Art. 15 DSGVO).',
            'Berichtigung unrichtiger Daten (Art. 16 DSGVO).',
            'Löschung (Art. 17 DSGVO), soweit keine Aufbewahrungspflicht entgegensteht.',
            'Einschränkung der Verarbeitung (Art. 18 DSGVO).',
            'Datenübertragbarkeit in einem gängigen, maschinenlesbaren Format (Art. 20 DSGVO).',
            <>
              <strong>Widerspruch</strong> gegen Verarbeitungen, die auf einem berechtigten
              Interesse beruhen (Art. 21 DSGVO).
            </>,
            'Widerruf erteilter Einwilligungen mit Wirkung für die Zukunft (Art. 7 Abs. 3 DSGVO).',
            'Beschwerde bei einer Aufsichtsbehörde (Art. 77 DSGVO). Zuständig ist die Datenschutzaufsichtsbehörde des Bundeslandes unseres Sitzes; du kannst dich auch an die Behörde deines Aufenthaltsorts wenden.',
          ]}
        />
        <p>
          Zur Ausübung genügt eine formlose Nachricht an die im Impressum genannte Adresse. Es
          entstehen dir dadurch keine Kosten.
        </p>
      </Section>

      <Section n={15} title="Keine automatisierte Entscheidungsfindung">
        <p>
          Eine automatisierte Entscheidungsfindung einschließlich Profiling mit rechtlicher Wirkung
          im Sinne des Art. 22 DSGVO findet nicht statt. Empfehlungen und Suchergebnisse auf der
          Plattform sind Vorschläge und haben keine rechtliche Wirkung.
        </p>
      </Section>

      <Section n={16} title="Änderungen dieser Erklärung">
        <p>
          Wir passen diese Erklärung an, wenn sich die Verarbeitung ändert. Die jeweils gültige
          Fassung ist oben mit einem Versionsdatum gekennzeichnet.
        </p>
      </Section>
    </LegalPage>
  )
}
