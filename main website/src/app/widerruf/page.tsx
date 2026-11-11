import type { Metadata } from 'next'
import { LegalPage, Section } from '@/components/legal/legal-page'
import { LEGAL_DOCUMENTS, imprintDetails } from '@/lib/legal'

export const metadata: Metadata = {
  title: 'Widerrufsbelehrung',
  description: 'Widerrufsrecht für Verbraucher, Muster-Widerrufsformular und das vorzeitige Erlöschen bei digitalen Inhalten.',
  // The root layout sets `canonical: '/'`, and metadata is inherited, so a
  // page without this line tells a crawler it is a duplicate of the home
  // page — while the sitemap simultaneously recommends this URL. Every route
  // listed in `app/sitemap.ts` needs its own.
  alternates: { canonical: '/widerruf' },
}

/**
 * Widerrufsbelehrung + Muster-Widerrufsformular.
 *
 * Based on the statutory model instruction (Anlage 1 zu Art. 246a § 1 Abs. 2
 * EGBGB). The deviation from a generic template is § 356 Abs. 5 BGB, which is
 * the clause that actually matters for this platform: for digital content, the
 * withdrawal right expires early only if the buyer expressly consented to
 * immediate performance AND acknowledged losing the right. Without both, a
 * buyer can download a beat and still withdraw fourteen days later.
 *
 * The consent itself is collected at checkout and stored as a LegalConsent row
 * with kind WITHDRAWAL_WAIVER tied to the order — the record is the defence.
 *
 * DRAFT. Not reviewed by a lawyer.
 */
export default function WiderrufPage() {
  const d = imprintDetails()
  const operator = d.legalName ?? '[Betreiber — siehe Impressum]'
  const address = d.address ?? '[Anschrift — siehe Impressum]'
  const email = d.email ?? '[E-Mail — siehe Impressum]'

  return (
    <LegalPage title={LEGAL_DOCUMENTS.widerruf.title} version={LEGAL_DOCUMENTS.widerruf.version}>
      <p>
        Diese Belehrung gilt für Verbraucher im Sinne des § 13 BGB. Verbraucher ist jede natürliche
        Person, die ein Rechtsgeschäft zu Zwecken abschließt, die überwiegend weder ihrer
        gewerblichen noch ihrer selbständigen beruflichen Tätigkeit zugerechnet werden können.
      </p>

      <Section n={1} title="Widerrufsrecht">
        <p>
          Du hast das Recht, binnen vierzehn Tagen ohne Angabe von Gründen diesen Vertrag zu
          widerrufen. Die Widerrufsfrist beträgt vierzehn Tage ab dem Tag des Vertragsabschlusses.
        </p>
        <p>
          Um dein Widerrufsrecht auszuüben, musst du uns ({operator}, {address}, {email}) mittels
          einer eindeutigen Erklärung — zum Beispiel per Brief oder E-Mail — über deinen Entschluss,
          diesen Vertrag zu widerrufen, informieren. Du kannst dafür das unten stehende
          Muster-Widerrufsformular verwenden, das aber nicht vorgeschrieben ist.
        </p>
        <p>
          Zur Wahrung der Widerrufsfrist reicht es aus, dass du die Mitteilung über die Ausübung des
          Widerrufsrechts vor Ablauf der Widerrufsfrist absendest.
        </p>
      </Section>

      <Section n={2} title="Folgen des Widerrufs">
        <p>
          Wenn du diesen Vertrag widerrufst, haben wir dir alle Zahlungen, die wir von dir erhalten
          haben, einschließlich der Lieferkosten (mit Ausnahme der zusätzlichen Kosten, die sich
          daraus ergeben, dass du eine andere Art der Lieferung als die von uns angebotene, günstigste
          Standardlieferung gewählt hast), unverzüglich und spätestens binnen vierzehn Tagen ab dem
          Tag zurückzuzahlen, an dem die Mitteilung über deinen Widerruf dieses Vertrags bei uns
          eingegangen ist.
        </p>
        <p>
          Für diese Rückzahlung verwenden wir dasselbe Zahlungsmittel, das du bei der ursprünglichen
          Transaktion eingesetzt hast, es sei denn, mit dir wurde ausdrücklich etwas anderes
          vereinbart; in keinem Fall werden dir wegen dieser Rückzahlung Entgelte berechnet.
        </p>
      </Section>

      <Section n={3} title="Vorzeitiges Erlöschen bei digitalen Inhalten">
        <p>
          Beats, Lizenzen, Stems und andere Dateien sind digitale Inhalte, die nicht auf einem
          körperlichen Datenträger geliefert werden. Für sie gilt eine Besonderheit:
        </p>
        <p>
          <strong>
            Das Widerrufsrecht erlischt vorzeitig, wenn wir mit der Ausführung des Vertrags begonnen
            haben, nachdem du ausdrücklich zugestimmt hast, dass wir vor Ablauf der Widerrufsfrist
            mit der Ausführung beginnen, und du deine Kenntnis davon bestätigt hast, dass du durch
            diese Zustimmung mit Beginn der Ausführung dein Widerrufsrecht verlierst
          </strong>{' '}
          (§ 356 Abs. 5 BGB).
        </p>
        <p>
          Diese Zustimmung wird im Bestellvorgang gesondert und ausdrücklich eingeholt — sie ist
          nicht vorangekreuzt und nicht in die Zustimmung zu den AGB eingebettet. Erteilst du sie
          nicht, wird die Datei erst nach Ablauf der Widerrufsfrist bereitgestellt. Deine Zustimmung
          wird zusammen mit dem Zeitpunkt und der zugehörigen Bestellung gespeichert, damit beide
          Seiten später nachweisen können, was vereinbart wurde.
        </p>
      </Section>

      <Section n={4} title="Ausschluss bei Dienstleistungen nach Kundenspezifikation">
        <p>
          Bei individuell für dich erbrachten Leistungen — etwa einem Custom Beat, einem Mixdown
          oder einem Feature nach deinen Vorgaben — kann das Widerrufsrecht nach § 312g Abs. 2 Nr. 1
          BGB ausgeschlossen sein, wenn die Ware nach Kundenspezifikation angefertigt oder eindeutig
          auf persönliche Bedürfnisse zugeschnitten ist. Bei Dienstleistungen erlischt das
          Widerrufsrecht zudem, wenn die Leistung vollständig erbracht wurde und du vor Beginn
          ausdrücklich zugestimmt und deine Kenntnis vom Verlust des Widerrufsrechts bestätigt hast
          (§ 356 Abs. 4 BGB).
        </p>
      </Section>

      <Section n={5} title="Muster-Widerrufsformular">
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          (Wenn du den Vertrag widerrufen willst, fülle dieses Formular aus und sende es zurück.)
        </p>
        <div
          className="rounded-lg border p-4 font-mono text-xs leading-relaxed whitespace-pre-line"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          {`An
${operator}
${address}
${email}

Hiermit widerrufe(n) ich/wir (*) den von mir/uns (*) abgeschlossenen Vertrag
über den Kauf der folgenden Waren (*) / die Erbringung der folgenden
Dienstleistung (*):

_________________________________________________

Bestellt am (*) / erhalten am (*): _______________

Name des/der Verbraucher(s): _____________________

Anschrift des/der Verbraucher(s): ________________

_________________________________________________

Unterschrift des/der Verbraucher(s)
(nur bei Mitteilung auf Papier)

Datum: ___________

(*) Unzutreffendes streichen.`}
        </div>
      </Section>
    </LegalPage>
  )
}
