import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = {
  title: 'Über RORO',
  description:
    'Warum es RORO gibt: ein deutscher Marktplatz für Beats, Mixing, Features und Studiozeit — mit klaren Lizenzen, Preisen in Euro und einer Rechnung, die das Finanzamt akzeptiert.',
  // The root layout sets `canonical: '/'` and metadata is inherited, so a page
  // without this line tells a crawler it duplicates the home page.
  alternates: { canonical: '/about' },
}

/**
 * Über RORO.
 *
 * German, like /faq, and for the same reason: the audience is German and so
 * are the problems this page describes. Ein englisches „About us" würde genau
 * die Distanz erzeugen, die RORO abbauen will.
 *
 * Three rules held throughout, all from the positioning:
 *
 *   * **Zahlen statt Adjektive.** Nothing here claims RORO is the best, the
 *     leading, or the fastest-growing anything. Superlative sind in diesem
 *     Markt ein Warnsignal, und bei einem Marktplatz, der Geld bewegt, ist
 *     Glaubwürdigkeit das Produkt.
 *   * **Der Stand wird offen benannt.** RORO is young and this page says so.
 *     Ein Startup, das so tut, als wäre es größer, wird genau einmal ertappt.
 *   * **Kein Rechtsrat.** Every legal mechanism named here is described as
 *     what RORO *does*, never as advice about what the reader must do. Die
 *     Grenze steht am Ende auch ausdrücklich da.
 */
export default function AboutPage() {
  return (
    <main id="main" className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <h1 className="feed-title shout">Über RORO</h1>

      <p className="mt-4 max-w-2xl text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
        RORO ist ein Marktplatz für Leute, die Musik machen: Producer, Beatmaker, Artists,
        Mixing- und Mastering-Engineers, Session-Musiker:innen, Studios, Bands. Hier werden
        Beats, Mixing, Features und Studiozeit gekauft und verkauft — in Euro, mit schriftlicher
        Lizenz und mit einer Rechnung, die dein Finanzamt annimmt.
      </p>

      <Section title="Warum es RORO gibt">
        <P>
          Deutschland ist einer der vier größten Musikmärkte der Welt und hat keinen eigenen
          Marktplatz in relevanter Größe. Die Plattformen, auf denen deutsche Producer verkaufen,
          sind amerikanisch: Sie rechnen in Dollar, unterstellen US-Lizenzrecht und haben auf die
          GEMA-Frage keine Antwort.
        </P>
        <P>
          Das Problem ist kein Feature-Problem. Es ist ein Problem der rechtlichen Klarheit. Fünf
          Punkte stehen einem deutschen Producer beim Verkaufen im Weg, und keine der großen
          Plattformen löst einen davon:
        </P>
        <ul className="mt-3 flex flex-col gap-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          <Li>
            <strong>GEMA und „royalty-free“ passen strukturell nicht zusammen.</strong> Wer GEMA-Mitglied
            ist, hat Verwertungsrechte an die GEMA abgetreten — und kann die lizenzfreie
            Rechteeinräumung, auf der Beat-Marktplätze aufgebaut sind, so nicht sauber erteilen.
          </Li>
          <Li>
            <strong>Umsatzsteuer.</strong> Kleinunternehmerregelung nach § 19 UStG, aktuell 25.000 €
            Vorjahr und 100.000 € laufendes Jahr. Viele wissen schlicht nicht, wo sie stehen.
          </Li>
          <Li>
            <strong>Meldepflicht.</strong> Plattformen müssen Verkäufer:innen nach PStTG/DAC7 ab
            30 Transaktionen oder 2.000 € im Jahr an das Bundeszentralamt für Steuern melden.
          </Li>
          <Li>
            <strong>Widerrufsrecht.</strong> Bei digitalen Inhalten gilt die 14-Tage-Frist, solange
            nicht ausdrücklich darauf verzichtet wurde.
          </Li>
          <Li>
            <strong>Rechnung.</strong> Ein PayPal-Beleg in Dollar ist kein Dokument, mit dem das
            Finanzamt gern arbeitet.
          </Li>
        </ul>
        <P>
          RORO ist für genau diesen Markt gebaut. Das ist Arbeit, die eine US-Plattform für
          Deutschland nie machen wird — und deshalb ist sie der Punkt, an dem RORO ansetzt.
        </P>
      </Section>

      <Section title="Wie das konkret aussieht">
        <P>
          Die Punkte oben sind keine Absichtserklärung, sondern beschreiben, was die Plattform
          tatsächlich tut:
        </P>
        <ul className="mt-3 flex flex-col gap-2 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          <Li>
            <strong>GEMA-Status steht dran.</strong> Jedes Profil und jedes Angebot zeigt, ob
            GEMA-frei oder GEMA-pflichtig — vor dem Kauf, nicht danach.
          </Li>
          <Li>
            <strong>Bedingungen frieren beim Kauf ein.</strong> Die Lizenz wird im Moment der
            Zahlung als Fassung festgehalten. Eine bereits geschlossene Vereinbarung kann
            nachträglich nicht mehr geändert werden.
          </Li>
          <Li>
            <strong>Splits in Basispunkten.</strong> Beteiligungen werden so angegeben, dass sie auf
            100 % aufgehen und niemand hinterher über den Rest streitet.
          </Li>
          <Li>
            <strong>Rechte-Einträge sind verkettet.</strong> Jeder Eintrag hängt kryptografisch am
            vorherigen, sodass später nachweisbar bleibt, was wann vereinbart wurde.
          </Li>
          <Li>
            <strong>Preise in Euro, Rechnung auf Deutsch.</strong> Ohne Umrechnungskurs und ohne
            Beleg, den man erst erklären muss.
          </Li>
        </ul>
      </Section>

      <Section title="Events">
        <P>
          Neben dem Marktplatz gibt es eine Liste mit Clubnächten, Konzerten, Open Decks und
          Showcases — unsere eigenen und die von allen anderen. Eintragen kann sie jede:r mit
          einem Konto, kostenlos; wir lesen jede Einreichung, bevor sie öffentlich wird.
        </P>
        <P>
          Wichtig, weil es oft anders vermutet wird: <strong>RORO verkauft keine Tickets.</strong> Wir
          listen den Abend und verlinken auf die Stelle, die tatsächlich verkauft. Veranstalter
          bleibt, wer den Abend macht — wir sind weder Veranstalter noch Vorverkaufsstelle.
        </P>
      </Section>

      <Section title="Wo RORO gerade steht">
        <P>
          RORO ist jung. Die Plattform läuft, der Katalog ist klein, und wir sagen das lieber
          hier, als es mit Wachstumsversprechen zu überdecken. Was gebaut ist, ist gebaut, damit
          es auch bei mehr Leuten noch stimmt — nicht, damit es heute größer aussieht.
        </P>
        <P>
          Wir entwickeln offen: Was nicht funktioniert, wird benannt statt kaschiert. Wenn dir
          etwas auffällt — ein falscher Betrag, eine unklare Lizenz, ein Ablauf, der nicht zu
          deiner Praxis passt — schreib uns. Das ist die schnellste Art, hier etwas zu verändern.
        </P>
      </Section>

      <Section title="Was RORO nicht ist">
        <P>
          Wir sind keine Anwaltskanzlei und keine Steuerberatung. Alles auf dieser Seite und in
          den <Link href="/faq" className="underline">Häufigen Fragen</Link> beschreibt, wie die
          Plattform arbeitet und wie die Regeln in der Praxis greifen.{' '}
          <strong>Das ist kein Rechtsrat.</strong> Für eine verbindliche Auskunft zu deinem Fall
          geh zu einer Fachanwältin oder einem Fachanwalt für Urheber- und Medienrecht,
          steuerlich zur Steuerberatung.
        </P>
        <P>
          Wer RORO betreibt und wie du uns erreichst, steht im{' '}
          <Link href="/impressum" className="underline">Impressum</Link>. Was mit deinen Daten
          passiert, steht in der{' '}
          <Link href="/datenschutz" className="underline">Datenschutzerklärung</Link>.
        </P>
      </Section>

      <div className="mt-10 flex flex-wrap gap-3">
        <Link
          href="/beats"
          className="rounded-[var(--radius-pill)] px-5 py-2.5 text-sm font-semibold"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-contrast)' }}
        >
          Beats ansehen
        </Link>
        <Link
          href="/events"
          className="rounded-[var(--radius-pill)] border px-5 py-2.5 text-sm font-semibold"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          Events
        </Link>
      </div>
    </main>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="display-lg" style={{ color: 'var(--text-primary)' }}>
        {title}
      </h2>
      {children}
    </section>
  )
}

function P({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-3 max-w-2xl text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
      {children}
    </p>
  )
}

function Li({ children }: { children: React.ReactNode }) {
  return (
    <li className="border-l-2 pl-3" style={{ borderColor: 'var(--border-subtle)' }}>
      {children}
    </li>
  )
}
