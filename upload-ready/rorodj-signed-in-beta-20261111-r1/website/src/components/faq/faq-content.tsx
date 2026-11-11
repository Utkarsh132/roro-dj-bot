import Link from 'next/link'
import {
  JsonLd,
  faqJsonLd,
  type FaqEntry as FaqJsonLdEntry,
} from '@/components/seo/json-ld'

/**
 * The FAQ content, as data.
 *
 * The answers live here rather than in JSX because they have to be emitted
 * twice: once as visible prose and once as FAQPage structured data. Keeping a
 * single plain-text source is not tidiness — Google drops FAQ markup whose
 * answer text does not appear on the page, and an AI answer engine that quotes
 * a paraphrase RORO never published is worse than not being quoted at all.
 *
 * Shape of every entry: `answer` is one sentence that stands alone if it is
 * lifted out of context, `body` is the detail. That order is deliberate — an
 * extractor that takes the first sentence and stops should still be right.
 *
 * ACCURACY RULES FOR ANYONE EDITING THIS FILE:
 *  - Every statement about law names its norm or is left vague on purpose.
 *    Vague is allowed here; wrong is not. One wrong sentence about GEMA under
 *    RORO's name is an Abmahnung.
 *  - Anything touching law carries `legal: true`, which renders the standing
 *    disclaimer and — importantly — writes it into the structured data too, so
 *    a machine that quotes the answer carries the caveat with it.
 *  - Never state a figure the platform has not decided (the commission rate is
 *    still open) or a figure the platform cannot prove (user and deal counts).
 *    § 5 UWG is litigated actively in Germany.
 */

export interface FaqLink {
  href: string
  label: string
}

export interface FaqEntry {
  /** Anchor id. Stable — it is linked from the table of contents and from outside. */
  id: string
  /** Phrased the way people actually type it into a search box. */
  question: string
  /** One self-contained sentence. Read on its own by extractors, so it must survive alone. */
  answer: string
  /** The detail, one plain-text paragraph per item. */
  body: string[]
  links?: FaqLink[]
  /** Set on every answer that touches law. Renders and exports the disclaimer. */
  legal?: boolean
}

export interface FaqSection {
  id: string
  title: string
  entries: FaqEntry[]
}

/** Required by RORO-BRAIN § 6 on every legal statement, verbatim. */
export const FAQ_DISCLAIMER = 'Kein Rechtsrat, nur Praxis — für Verbindliches zum Fachanwalt.'

export const FAQ_SECTIONS: FaqSection[] = [
  {
    id: 'gema-und-lizenzen',
    title: 'GEMA, Lizenzen und Rechte',
    entries: [
      {
        id: 'beats-verkaufen-als-gema-mitglied',
        question: 'Kann ich Beats verkaufen, wenn ich GEMA-Mitglied bin?',
        answer:
          'Verkaufen kannst du, aber du kannst keine gemafreie Lizenz erteilen — die GEMA nimmt die Rechte wahr, die eine solche Lizenz einräumen müsste.',
        body: [
          'Mit dem Berechtigungsvertrag räumst du der GEMA die Wahrnehmung deiner Nutzungsrechte ein, und zwar auch für Werke, die du erst noch machst. Was du weggegeben hast, kannst du nicht ein zweites Mal weitergeben. Genau darauf sind Beat-Marktplätze aber gebaut: auf eine Lizenz, die dem Käufer die Nutzung ohne weitere Abgaben erlaubt.',
          'Praktisch heißt das nicht „geht nicht“, sondern „geht anders“: der Beat ist verkäuflich, der fertige Song bleibt GEMA-pflichtig. Wird er gestreamt, gesendet oder öffentlich aufgeführt, läuft die Abrechnung über die GEMA. Die Folgen trägt überwiegend der Käufer, deshalb muss er es vor dem Kauf wissen und nicht danach.',
          'Auf RORO trägt jedes Profil einen GEMA-Status und jeder Track die Angabe, ob das Werk angemeldet ist. Was dein Berechtigungsvertrag im Einzelfall abdeckt, steht in deinem Vertrag — im Zweifel fragst du das direkt bei der GEMA nach, nicht in einem Forum.',
        ],
        legal: true,
      },
      {
        id: 'gemafreie-beats',
        question: 'Was heißt „gemafrei“ bei Beats?',
        answer:
          'Gemafrei heißt, dass keine Verwertungsgesellschaft das Werk wahrnimmt — nicht, dass es kostenlos oder rechtefrei ist.',
        body: [
          'Der Begriff kommt aus der Produktionsmusik für Video und Werbung und wird dort oft als „darf ich einfach benutzen“ verstanden. Für Beats gilt er enger: du brauchst weiterhin eine Lizenz vom Producer, und der Producer bleibt Urheber. Weg fällt nur die Abrechnung über die GEMA.',
          'Gemafrei ist außerdem eine Aussage über die Person, nicht über die Datei. Wer heute kein Mitglied ist und später beitritt, ändert die Lage für alles, was danach kommt. Ein Screenshot von vor zwei Jahren belegt darum nichts.',
        ],
        legal: true,
      },
      {
        id: 'leasing-oder-exklusiv',
        question: 'Leasing oder exklusiv — was ist der Unterschied?',
        answer:
          'Beim Leasing bekommen mehrere Käufer denselben Beat, bei einer exklusiven Lizenz nur einer; verkauft wird in beiden Fällen ein Nutzungsrecht und nicht der Beat selbst.',
        body: [
          'Das deutsche Urheberrecht kennt keinen Verkauf des Urheberrechts unter Lebenden (§ 29 UrhG). Übertragen werden immer nur Nutzungsrechte (§ 31 UrhG): einfach, dann dürfen mehrere, oder ausschließlich, dann darf einer — je nach Vereinbarung nicht einmal der Urheber selbst.',
          '„Buyout“ und „exklusiv“ sind deshalb Etiketten, keine Rechtsfolge. Was zählt, ist die Aufzählung im Vertrag: welche Nutzungsarten, welches Gebiet, welche Laufzeit, wie viele Streams, ob Musikvideo, ob Radio, ob Content ID.',
          'Dazu kommt die Zweckübertragungsregel (§ 31 Abs. 5 UrhG): Nutzungsarten, die nicht ausdrücklich genannt sind, gelten im Zweifel als nicht eingeräumt. Und was mit bereits verkauften Leasing-Lizenzen passiert, wenn jemand später exklusiv kauft, muss im Vertrag stehen — genau daran hängen die meisten Streitfälle.',
        ],
        legal: true,
      },
      {
        id: 'was-kaufe-ich-beim-beatkauf',
        question: 'Was kaufe ich eigentlich, wenn ich einen Beat kaufe?',
        answer:
          'Ein Nutzungsrecht in dem Umfang, der in der Lizenz steht — nicht das Werk und nicht das Urheberrecht daran.',
        body: [
          'Der Producer bleibt Urheber, auch nach einem exklusiven Verkauf. Was du bekommst, ist die Erlaubnis, den Beat auf bestimmte Arten zu nutzen, und die reicht genau so weit wie das Papier.',
          'Auf RORO steht jede Lizenzstufe mit ihren Grenzen am Track, bevor du kaufst: Preis, enthaltene Dateiformate, Stems ja oder nein, Streaming-, Video- und Radiolimits, Gebiet und Laufzeit. Beim Kauf werden diese Bedingungen eingefroren und als Dokument mit eigener Nummer ausgestellt. Ändert der Producer sein Angebot später, ändert das deine bereits erteilte Lizenz nicht.',
        ],
        legal: true,
      },
      {
        id: 'split-sheet',
        question: 'Brauche ich ein Split-Sheet?',
        answer:
          'Sobald mehr als eine Person am Song beteiligt ist: ja, und am besten am selben Tag.',
        body: [
          'Ein Split-Sheet hält fest, wer welchen Anteil an Komposition und Text hat: Namen, Anteile in Prozent, Datum, Unterschriften. Es ist kein amtliches Formular, sondern ein Beweisstück für den Fall, dass sich später jemand anders erinnert.',
          'Nach § 8 UrhG bilden Miturheber eine Gemeinschaft zur gesamten Hand — verwertet werden kann nur gemeinsam, und die Zustimmung darf niemand wider Treu und Glauben verweigern. Wer erst zwei Jahre später klären will, wer welchen Anteil hatte, klärt es ohne Papier meistens gar nicht.',
        ],
        legal: true,
      },
    ],
  },
  {
    id: 'steuern-und-meldepflichten',
    title: 'Steuern, Rechnungen, Meldepflichten',
    entries: [
      {
        id: 'umsatzsteuer-beats',
        question: 'Muss ich auf verkaufte Beats Umsatzsteuer ausweisen?',
        answer:
          'Nur, wenn du nicht unter die Kleinunternehmerregelung nach § 19 UStG fällst.',
        body: [
          'Die Grenzen, Stand 2026: höchstens 25.000 € Umsatz im Vorjahr und höchstens 100.000 € im laufenden Jahr. Bleibst du darunter, weist du keine Umsatzsteuer aus — ziehst dafür aber auch keine Vorsteuer und musst auf der Rechnung auf die Steuerbefreiung hinweisen.',
          'Die 100.000 € wirken im laufenden Jahr sofort: ab dem Umsatz, mit dem du sie überschreitest, gilt die Regelbesteuerung, nicht erst ab dem nächsten Januar. Wer knapp darunter liegt, sollte das im Blick behalten, statt es am Jahresende zu erfahren.',
          'Verkäufe an Kundschaft außerhalb Deutschlands folgen eigenen Regeln — Ort der Leistung, EU oder Drittland, Verbraucher oder Unternehmen. Kläre das, bevor du den ersten Auslandsverkauf machst, nicht danach.',
          'Ältere Ratgeberseiten nennen noch 17.500 € oder 22.000 €. Diese Zahlen sind überholt; prüf beim Nachlesen immer das Datum der Quelle.',
        ],
        legal: true,
      },
      {
        id: 'psttg-meldepflicht',
        question: 'Meldet RORO meine Verkäufe an das Finanzamt?',
        answer:
          'Ab 30 Transaktionen oder 2.000 € im Kalenderjahr meldet RORO die gesetzlich vorgeschriebenen Angaben an das Bundeszentralamt für Steuern.',
        body: [
          'Grundlage ist das Plattformen-Steuertransparenzgesetz (PStTG), die deutsche Umsetzung der DAC7-Richtlinie, in Kraft seit dem 1. Januar 2023. Wer im Jahr unter 30 relevanten Transaktionen und unter 2.000 € Vergütung bleibt, wird nicht gemeldet.',
          'Gemeldet werden Stammdaten und Vergütungen, unter anderem Name, Anschrift und Steueridentifikationsnummer. Deshalb fragt die Plattform diese Angaben ab; fehlen sie dauerhaft, muss sie Auszahlungen einbehalten oder das Konto sperren. Die über dich gemeldeten Angaben bekommst du ebenfalls.',
          'Eine Meldung ist keine Steuerforderung. Sie bedeutet nur, dass die Zahlen der Finanzverwaltung bekannt sind. Steuerpflichtig sind deine Einnahmen auch unterhalb der Schwelle — die Grenze betrifft die Meldung, nicht die Steuer.',
        ],
        links: [{ href: '/agb', label: 'AGB, Abschnitt 8' }],
        legal: true,
      },
      {
        id: 'rechnung-schreiben',
        question: 'Was muss auf einer Rechnung stehen, die das Finanzamt akzeptiert?',
        answer:
          'Die Pflichtangaben aus § 14 UStG — vor allem beide vollständigen Anschriften, deine Steuernummer oder USt-IdNr., Ausstellungsdatum, eine fortlaufende Rechnungsnummer, Art und Zeitpunkt der Leistung sowie das Entgelt mit Steuersatz und Steuerbetrag.',
        body: [
          'Bist du Kleinunternehmer, tritt an die Stelle von Steuersatz und Steuerbetrag ein Hinweis auf die Steuerbefreiung. Ein Zahlungsbeleg eines Zahlungsdienstleisters ist keine Rechnung — er nennt weder Leistungszeitpunkt noch Rechnungsnummer.',
          'Bis 250 € Bruttobetrag reicht die Kleinbetragsrechnung nach § 33 UStDV mit weniger Angaben. Oberhalb davon nicht.',
          'Im inländischen B2B-Geschäft läuft zusätzlich die E-Rechnung an: empfangen können musst du sie seit dem 1. Januar 2025, die Pflicht zum Ausstellen greift gestaffelt ab 2027. Prüf den aktuellen Stand, bevor du dich auf ein Rechnungsformat festlegst.',
          'RORO stellt zu jeder Bestellung Belege bereit. Sie ersetzen weder Buchhaltung noch Steuerberatung.',
        ],
        legal: true,
      },
      {
        id: 'gewerbe-anmelden',
        question: 'Brauche ich ein Gewerbe, um Beats zu verkaufen?',
        answer:
          'Das entscheidet dein Finanzamt im Einzelfall — pauschal beantworten kann diese Frage niemand, auch RORO nicht.',
        body: [
          'Die Abgrenzung verläuft zwischen freiberuflich-künstlerischer Tätigkeit (§ 18 EStG) und Gewerbe (§ 15 EStG). Wer eigene Werke schafft, argumentiert eher künstlerisch; wer fertige Produkte in Stückzahl vertreibt, eher gewerblich. Mischformen sind der Normalfall, und Forenantworten binden das Finanzamt nicht.',
          'Was sich lohnt: einmal eine Stunde Steuerberatung, bevor du dich falsch einordnest. Die Korrektur im Nachhinein kostet mehr als die Beratung vorher.',
        ],
        legal: true,
      },
    ],
  },
  {
    id: 'widerruf-und-kauf',
    title: 'Widerruf und Kauf',
    entries: [
      {
        id: 'widerruf-digitale-inhalte',
        question: 'Kann ein Käufer einen heruntergeladenen Beat widerrufen?',
        answer:
          'Nein — sofern er vor dem Download ausdrücklich zugestimmt hat, dass sofort geliefert wird, und bestätigt hat, damit sein Widerrufsrecht zu verlieren.',
        body: [
          'Fehlt eine der beiden Erklärungen, bleibt das vierzehntägige Widerrufsrecht bestehen, auch nach dem Download. Die Norm dazu ist § 356 Abs. 5 BGB. Wer sie nicht sauber einholt, verkauft digitale Inhalte praktisch auf Probe.',
          'Auf RORO wird diese Zustimmung im Kaufvorgang gesondert eingeholt und zur Bestellung dokumentiert. Der dokumentierte Vorgang ist im Streitfall der einzige Beleg, den du hast.',
          'Das Widerrufsrecht gilt nur gegenüber Verbrauchern (§ 13 BGB). Kauft jemand für sein Unternehmen, gibt es keins. Für Dienstleistungen wie Mixing oder Mastering gelten eigene Regeln.',
        ],
        links: [
          { href: '/widerruf', label: 'Widerrufsbelehrung' },
          { href: '/agb', label: 'AGB' },
        ],
        legal: true,
      },
      {
        id: 'zahlung-und-auszahlung',
        question: 'Wie laufen Zahlung und Auszahlung ab?',
        answer:
          'Der Käufer zahlt über den Zahlungsdienstleister der Plattform; ausgezahlt wird nach vollständigem Zahlungseingang und nach Ablauf einer etwaigen Widerrufsfrist.',
        body: [
          'Der Vertrag über den Beat oder die Dienstleistung kommt zwischen Käufer und Anbieter zustande. RORO vermittelt, wickelt die Zahlung ab und stellt die Dokumente bereit, wird aber nicht selbst Vertragspartei. Was das im Einzelnen bedeutet, steht in den AGB.',
          'Preise, Provision und Auszahlungen laufen in Euro.',
        ],
        links: [{ href: '/agb', label: 'AGB' }],
        legal: true,
      },
    ],
  },
  {
    id: 'roro-nutzen',
    title: 'RORO nutzen',
    entries: [
      {
        id: 'fuer-wen-ist-roro',
        question: 'Für wen ist RORO?',
        answer:
          'Für Leute in Deutschland, die Musik machen und ihre Arbeit verkaufen oder einkaufen: Producer, Beatmaker, Artists, Mixing- und Mastering-Engineers, Session-Musiker:innen und Studios.',
        body: [
          'Gehandelt werden Beats, Mixing und Mastering, Features und Studiozeit. Die Plattform ist auf Deutsch, die Preise sind in Euro, die Vertrags- und Lizenzdokumente sind für deutsches Recht geschrieben.',
        ],
      },
      {
        id: 'was-kostet-roro',
        question: 'Was kostet RORO?',
        answer:
          'Konto und Einstellen kosten nichts; bei einem erfolgreichen Verkauf behält RORO eine Provision ein.',
        body: [
          'Den Satz siehst du, bevor du ein Angebot veröffentlichst, und noch einmal vor der Bestätigung eines Verkaufs — zusammen mit Bruttobetrag, Provision und dem Betrag, der bei dir ankommt. Es gibt keine Gebühr, die erst auf der Abrechnung auftaucht.',
        ],
        links: [{ href: '/agb', label: 'AGB, Abschnitt 7' }],
      },
      {
        id: 'gema-status-auf-roro',
        question: 'Wofür steht der GEMA-Status auf den Profilen?',
        answer:
          'Er zeigt, ob die Person Mitglied ist — und damit, welche Lizenz sie überhaupt erteilen kann.',
        body: [
          'Es gibt vier Werte: kein Mitglied, Mitglied, Beitritt beantragt, keine Angabe. „Keine Angabe“ ist bewusst ein eigener Wert und nicht dasselbe wie „nein“ — ein Nein ist eine Aussage, eine Leerstelle nicht, und der Unterschied gehört dem Käufer.',
          'Zusätzlich steht an jedem Track, ob das Werk bei der GEMA angemeldet ist, und, falls vorhanden, die Werknummer.',
        ],
      },
      {
        id: 'was-wird-geliefert',
        question: 'Was bekomme ich nach dem Kauf geliefert?',
        answer:
          'Die Dateien, die in der gekauften Lizenzstufe genannt sind, plus das Lizenzdokument.',
        body: [
          'Welche Formate enthalten sind und ob Stems dabei sind, steht an jeder Lizenzstufe, bevor du kaufst. Das Lizenzdokument trägt eine eigene Nummer und den Stand der Bedingungen zum Zeitpunkt des Kaufs.',
        ],
      },
      {
        id: 'beatstars-alternative',
        question: 'Ist RORO eine deutsche Alternative zu BeatStars?',
        answer:
          'RORO ist für den deutschen Markt gebaut: Preise in Euro, Lizenztexte auf Deutsch, GEMA-Status an jedem Angebot, Belege nach deutschen Vorgaben.',
        body: [
          'Ob das für dich einen Unterschied macht, hängt davon ab, ob dich die Fragen auf dieser Seite betreffen. Wenn du überwiegend international verkaufst und die GEMA-Frage für dich keine Rolle spielt, ist der Unterschied klein.',
        ],
      },
      {
        id: 'wie-gross-ist-roro',
        question: 'Wie viele Leute sind schon auf RORO?',
        answer:
          'Wenige — RORO ist neu, und der Katalog ist entsprechend klein.',
        body: [
          'Wir veröffentlichen keine aufgehübschten Nutzer- oder Verkaufszahlen. Was da ist, siehst du im Katalog; das ist die ehrlichere Antwort als eine Zahl, die niemand nachprüfen kann.',
        ],
        links: [{ href: '/beats', label: 'Beats ansehen' }],
      },
    ],
  },
]

/** Flat view, for anything that does not care about the grouping. */
export const FAQ_ENTRIES: FaqEntry[] = FAQ_SECTIONS.flatMap((section) => section.entries)

/**
 * The full answer as one plain string: lead sentence, detail, and — for legal
 * answers — the disclaimer.
 *
 * The disclaimer is part of the exported text on purpose. Structured data gets
 * quoted out of context by answer engines, and a quoted RORO answer about § 19
 * UStG that arrives without the caveat is exactly the risk this page exists to
 * avoid.
 */
export function faqAnswerText(entry: FaqEntry): string {
  const parts = [entry.answer, ...entry.body]
  if (entry.legal) parts.push(FAQ_DISCLAIMER)
  return parts.join(' ')
}

/**
 * The sections flattened into the plain question/answer pairs the shared
 * structured-data helper takes.
 *
 * Grouping is a reading aid for the page and means nothing to a crawler — a
 * FAQPage is one flat list of questions — so the sections collapse here rather
 * than in the helper, which should not have to know how this page is laid out.
 */
export function faqStructuredDataEntries(sections: FaqSection[] = FAQ_SECTIONS): FaqJsonLdEntry[] {
  return sections.flatMap((section) =>
    section.entries.map((entry) => ({
      question: entry.question,
      answer: faqAnswerText(entry),
    })),
  )
}

/**
 * FAQPage JSON-LD for this page.
 *
 * The node and the `<script>` come from `@/components/seo/json-ld`, which is
 * where every graph on the site is built and escaped. This file used to carry
 * its own copy because that module did not exist yet; keeping two serialisers
 * would mean two escaping rules, and the weaker one decides how bad the worst
 * case is.
 *
 * Only the questions go in the graph. The `Organization` and `WebSite` nodes
 * are emitted once by the root layout, and repeating them per page is how a
 * crawler ends up resolving two descriptions of the same entity.
 */
export function FaqJsonLd({ sections = FAQ_SECTIONS }: { sections?: FaqSection[] }) {
  return <JsonLd data={faqJsonLd(faqStructuredDataEntries(sections))} />
}

/** Jump list. Long pages get skimmed, and an anchor per question is also what an answer engine cites. */
export function FaqIndex({ sections = FAQ_SECTIONS }: { sections?: FaqSection[] }) {
  return (
    <nav aria-label="Fragen auf dieser Seite" className="mt-8 flex flex-col gap-4">
      {sections.map((section) => (
        <div key={section.id} className="flex flex-col gap-1">
          <p className="font-mono text-xs uppercase" style={{ color: 'var(--text-muted)' }}>
            {section.title}
          </p>
          <ul className="flex flex-col gap-1">
            {section.entries.map((entry) => (
              <li key={entry.id}>
                <Link
                  href={`#${entry.id}`}
                  className="text-sm underline underline-offset-2"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {entry.question}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

function FaqAnswer({ entry }: { entry: FaqEntry }) {
  return (
    <article id={entry.id} className="flex scroll-mt-24 flex-col gap-3">
      <h3 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
        {entry.question}
      </h3>
      {/* The lead sentence is set apart because it is the part that gets
          extracted — by a snippet, by an answer engine, by someone skimming. */}
      <p className="text-sm leading-relaxed font-medium" style={{ color: 'var(--text-primary)' }}>
        {entry.answer}
      </p>
      {entry.body.map((paragraph, index) => (
        <p key={index} className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {paragraph}
        </p>
      ))}
      {entry.links && entry.links.length > 0 && (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {entry.links.map((link, index) => (
            <span key={link.href}>
              {index > 0 && ' · '}
              <Link href={link.href} className="underline underline-offset-2">
                {link.label}
              </Link>
            </span>
          ))}
        </p>
      )}
      {entry.legal && (
        <p className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
          {FAQ_DISCLAIMER}
        </p>
      )}
    </article>
  )
}

/** All sections, rendered open. Nothing is collapsed: hidden text is skimmed past and quoted less. */
export function FaqSections({ sections = FAQ_SECTIONS }: { sections?: FaqSection[] }) {
  return (
    <div className="mt-12 flex flex-col gap-12">
      {sections.map((section) => (
        <section key={section.id} id={section.id} className="flex scroll-mt-24 flex-col gap-6">
          <h2
            className="text-lg font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            {section.title}
          </h2>
          {section.entries.map((entry) => (
            <FaqAnswer key={entry.id} entry={entry} />
          ))}
        </section>
      ))}
    </div>
  )
}
