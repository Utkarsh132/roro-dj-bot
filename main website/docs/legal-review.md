# Legal review — what a Fachanwalt needs to check

The legal pages in this repository were **drafted, not reviewed**. They are
structured correctly and reflect what the software actually does, but wording
that governs money, licences and personal data is not something to ship on an
engineer's judgement. RORO-BRAIN.md makes the same point: one wrong statement
about GEMA under RORO's name is an Abmahnung and a credibility hit a new brand
does not recover from.

This file lists what to put in front of a **Fachanwalt für IT-, Urheber- und
Medienrecht**, so the engagement is cheap and specific rather than open-ended.

## Status

| Document | Route | Drafted | Reviewed | Blocking launch |
| --- | --- | --- | --- | --- |
| Impressum | `/impressum` | yes | **no** | **YES — real data missing** |
| Datenschutzerklärung | `/datenschutz` | yes | **no** | yes |
| AGB | `/agb` | yes | **no** | yes |
| Widerrufsbelehrung | `/widerruf` | yes | **no** | yes |

The review banner on each page is rendered by `src/components/legal/legal-page.tsx`.
Pass `reviewed` once a lawyer has signed the wording off — do not remove the
banner because the page "looks finished".

## The hard blocker: Impressum

`/impressum` renders a red notice and no provider details, because § 5 DDG
requires the **real** legal entity and fabricated details would themselves be a
false statement to consumers. Set these on the server (`.env`), then restart:

```
IMPRINT_LEGAL_NAME=          # e.g. "Max Mustermann" or "RORO Musik UG (haftungsbeschränkt)"
IMPRINT_ADDRESS=             # street, postcode, city. No PO box — a summonable address is required.
IMPRINT_EMAIL=
IMPRINT_PHONE=               # or another equally fast second channel
IMPRINT_REPRESENTED_BY=      # for a company: the managing director
IMPRINT_REGISTER=            # e.g. "Amtsgericht Charlottenburg HRB 123456"
IMPRINT_VAT_ID=              # § 27a UStG; omit under the Kleinunternehmerregelung
IMPRINT_CONTENT_RESPONSIBLE= # § 18 Abs. 2 MStV
```

`hasImprintDetails()` in `src/lib/legal.ts` gates the warning. **Keep the site
noindex until it returns true** — `RORO_ALLOW_INDEXING` in `src/app/robots.ts`
is the switch, and it defaults to closed for this reason.

## Questions for the lawyer, in priority order

1. **Marketplace vs. seller.** AGB § 2 states contracts are between users and
   that RORO is not a party. Does the actual flow — RORO collects payment, sets
   the licence templates, issues the documents — survive that characterisation,
   or does it make RORO a seller with the warranty exposure that follows? This
   is the single most expensive question in the document.
2. **GEMA and the licence tracks.** The GEMA-frei / GEMA-pflichtig fork is the
   product's core claim. Is the wording accurate, and is the disclosure enough
   to protect RORO when a GEMA member mislabels a beat?
3. **§ 356 Abs. 5 BGB waiver.** Is the checkout consent worded and timed so the
   withdrawal right actually expires? See `LegalConsent` with kind
   `WITHDRAWAL_WAIVER`. Getting this wrong means buyers keep the files and can
   still cancel.
4. **Custom work.** Does § 312g Abs. 2 Nr. 1 BGB genuinely exclude withdrawal
   for a custom beat or mixdown, and where is the line?
5. **AGB change clause (§ 14).** Is the 30-day notice with deemed acceptance
   enforceable against consumers, or does it need active re-consent?
6. **Liability (§ 12) and indemnity (§ 13)** against § 307 BGB.
7. **PStTG/DAC7 (§ 8).** Are the trigger thresholds and the account-blocking
   duty stated correctly?
8. **Datenschutz.** Legal bases, the 14-day log retention, and whether
   pseudonymised play/profile-view counting is defensible under Art. 6 Abs. 1
   lit. f without consent.
9. **Kleinunternehmer wording** in the FAQ — thresholds are stated as 25.000 € /
   100.000 €; confirm they are current.
10. **Streitbeilegung.** The pages state the EU ODR platform closed on
    20.07.2025 and that RORO does not participate in VSBG proceedings. Confirm
    both, and that a refusal is permissible at this size.

## What is already in place technically

- **Consent is provable.** `LegalConsent` stores *which version* of AGB and
  Datenschutzerklärung each account accepted, with timestamp, pseudonymised IP
  and user agent. Art. 7 Abs. 1 DSGVO puts the burden of proof on the operator
  and "a box was ticked" does not discharge it.
- **Consent is active.** The signup checkbox is unticked, is not persisted into
  the restorable draft, and the API rejects anything but `true`
  (`z.literal(true)`), so it cannot be defaulted on.
- **Versioning.** `LEGAL_DOCUMENTS` in `src/lib/legal.ts` carries a version per
  document. **Bump it whenever the text changes materially**, then decide
  whether existing users must re-consent.
- **No cookie banner is needed, and that is deliberate.** The app sets four
  first-party cookies (`roro_session`, `roro_csrf`, `roro_cart`, `roro_locale`),
  all strictly necessary or expressly requested, and no third-party trackers.
  § 25 Abs. 2 TDDDG therefore does not require consent. **If anyone later adds
  analytics, advertising or an embedded third-party script, that changes and a
  consent solution becomes mandatory.**

## Still missing

- Cookie/consent management — only if a tracker is ever added.
- Jugendschutz / age assurance, if explicit content is ever hosted.
- A DSA-shaped notice-and-action procedure, if user numbers grow.
- Auftragsverarbeitungsverträge (Art. 28 DSGVO) on file with DigitalOcean and,
  later, the payment and email providers.

---

## The operator is registered in India — this changes things

Added after the operator confirmed the company will be registered in **India**,
not Germany. Everything above was drafted assuming a German provider. The drafts
are still a useful starting point, but the following are **new, specific issues**
that a German-only template does not cover, and they need a lawyer who handles
non-EU businesses selling into the EU.

1. **GDPR still applies in full.** Art. 3 Abs. 2 lit. a: offering services to
   people in the Union brings the whole regulation into scope regardless of where
   the company sits. Being outside the EU removes nothing.
2. **An Art. 27 EU representative is mandatory** — a natural or legal person
   established in a member state, designated in writing, named in the privacy
   policy and reachable by data subjects and supervisory authorities. The narrow
   exemption in Art. 27 Abs. 2 is unlikely to apply to a marketplace processing
   payment and identity data. **This is a hard blocker for a compliant launch.**
3. **Third-country transfer.** Hosting is in Frankfurt, which is good, but staff
   access from India is a Chapter V transfer. India has **no EU adequacy
   decision**, so Standard Contractual Clauses plus a transfer impact assessment
   are required. `/datenschutz` now says this; confirm the mechanism is actually
   in place rather than merely described.
4. **Consumer law follows the consumer, not the AGB.** Rome I Art. 6: for a
   trader directing activities at Germany, the mandatory consumer protections of
   German law apply whatever the choice-of-law clause says. The Widerrufsrecht,
   the § 356 Abs. 5 waiver and the AGB fairness rules (§§ 305–310 BGB) are not
   avoidable by incorporating abroad. AGB § 16 needs revisiting on this basis.
5. **Anbieterkennzeichnung.** § 5 DDG binds providers established in Germany.
   A non-EU provider is outside its direct scope, but identification obligations
   still arise from consumer law and from § 5a UWG (withholding material
   information is an unfair practice). **Publish full provider details anyway** —
   an anonymous marketplace taking German money is both an Abmahnung risk and
   commercially fatal for trust in this market.
6. **VAT.** Selling digital services to German consumers from outside the EU
   generally means registering for the **OSS/Non-Union scheme** and charging
   German VAT from the first euro — the § 19 UStG Kleinunternehmerregelung is
   for businesses established in Germany and will **not** apply. The FAQ and AGB
   currently explain § 19 UStG as if it might apply to the operator; it applies
   to **German sellers on the platform**, not to RORO itself. Have this checked
   and reworded.
7. **PStTG/DAC7.** Non-Union platform operators with reportable EU sellers can
   still be caught and may have to register in a single member state. Confirm
   whether RORO is a reporting platform operator and where it must register.
8. **Payments.** A German payment provider or acquirer will apply KYC to an
   Indian entity, and some will not onboard one for an EU-facing marketplace at
   all. Check this **before** building the payout flow on a specific provider.

**Practical recommendation:** get one hour with a German lawyer experienced in
non-EU e-commerce before writing more legal text. Items 2, 4 and 6 change what
the pages must say, and rewriting them twice costs more than the consultation.
