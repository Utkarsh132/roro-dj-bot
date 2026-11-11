# Roro — build status and handover

Last verified: 2026-08-13.

## Verification gate

Every line below was run, not assumed.

| Gate | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | 0 errors |
| Lint | `npm run lint` | 0 errors, 12 warnings |
| Unit + integration | `npm test` | 345 passing, 18 files |
| E2E | `npm run test:e2e` | 13 passing |
| Production build | `npm run build` | succeeds |
| Migration | `npm run db:migrate` | applied, 73 tables |
| Seed | `npm run db:seed` | idempotent — identical counts on re-run |

Seed-time invariants, asserted during seeding and re-checked in SQL:

- Rights-record hash chain verifies end to end — 31 records
- `subtotal − discount + tax == total` — 0 violations
- `platformFee + sellerNet == gross` — 0 violations

## Running it

```bash
npm run infra:up      # Postgres 55432, Redis 56379, MinIO 59000/59001
cp .env.example .env  # then set AUTH_SECRET and PAYMENT_WEBHOOK_SECRET
npm run db:migrate
npm run db:seed
npm run dev
```

Demo accounts (password `RoroDemo!2026`):

| Role | Email |
|---|---|
| Producer | `novasound@demo.roro.example` |
| Artist | `senablue@demo.roro.example` |
| Admin | `roroadmin@demo.roro.example` |
| Support | `rorosupport@demo.roro.example` |

## What is genuinely wired

Signup, login, sessions, profiles, handles, follows, connections, blocks, posts,
comments, reactions, saves, tracks with an ffmpeg audio pipeline and stored
waveforms, eligibility-gated play tracking, licence options and issued licences
with snapshotted terms, cart with server-side re-pricing, checkout, orders,
payments through a simulated provider with signed idempotent webhooks,
hash-chained rights records, collections and library, conversations, custom
offers converting to projects, projects, milestones, deliverables, reviews,
disputes, copyright reports, notifications, search and autocomplete, producer
analytics and dashboards, order management, and staff admin tooling with an
audit trail.

## Deliberately marked unavailable in the UI

These render as visibly disabled controls with an explanation rather than
buttons that appear to work:

- **Counter offer** — `/api/offers/[id]/counter` does not exist
- **Request a payout** — no payout initiation endpoint
- **Refund an order from the UI** — refunds exist in the service, not the UI
- **Resolve dispute with refund** — same
- **Follow / Connect / Message from a storefront** — services exist, no wired flow
- **Licence + rights record detail page** — records exist and are verifiable; there is no page to view one yet

## Still required before this is a real product

### Credentials and accounts
- **Payment provider** — `src/lib/payments/stripe-provider.ts` is a structured adapter that throws a clear error without credentials. The Stripe SDK is deliberately not installed. Wiring it is a contained change; nothing else in the payment path assumes the simulated provider.
- **SMTP credentials** — `EMAIL_DRIVER=smtp` throws a clear "SMTP credentials required" error until configured. Console and file drivers work for local development.
- **Object storage** — MinIO is used locally through the same S3 adapter. Production needs a bucket, keys, and a decision on public vs private serving.
- **Redis** — optional. Without it, rate limiting and the job queue fall back to single-process implementations, which is correct for one server and wrong for several.

### Professional review
- **Licence templates** (`src/lib/licence-templates.ts`) — the mechanism is real: terms are snapshotted at issue time and the wording comes from versioned templates. **The wording itself has not been drafted or reviewed by a lawyer** and must not be used commercially as-is. Tier names are labels, not legal conclusions.
- **German and EU tax** — `tax-service.ts` implements the mechanism (rate by country, computed in integer minor units). It does **not** implement VAT/OSS correctly: no reverse charge, no B2B VAT-ID validation, no OSS registration logic. Every order carries a note saying so.
- **DAC7 reporting** — flagged behind a feature flag, not implemented.
- **Copyright / notice-and-action** — the report and counter-notice flow records a claim as *the reporter's declaration* and never as a platform finding. A production DMCA process needs legal review.

### Production hosting
- A Postgres instance with connection pooling, and `npm run db:deploy` rather than `db:migrate`
- `AUTH_SECRET` and `PAYMENT_WEBHOOK_SECRET` as real secrets
- A webhook endpoint reachable by the payment provider
- The background worker (`src/lib/queue/worker.ts`) running as a separate process
- ffmpeg available on the server, or audio processing moved to a worker image that has it

## Development gotchas

- **Restart the dev server after a migration.** Next holds the Prisma client it
  imported at boot, so new models are `undefined` until it restarts and every
  page touching them 500s. This bit twice, on stories and again on hashtags.
- **MinIO's bucket is provisioned by `docker compose`** (the `minio-init`
  service). Without it every upload fails with a 500 that looks like an app bug.

## Known limitations

- **Audio playback is unverified in this environment.** The generated previews decode correctly via Web Audio in Chrome (24s, 48 kHz, stereo) and serve with correct MIME and range support, but the `<audio>` element never left `readyState 0` in the automation-controlled browser. E2E covers player *state*, not audible output. Test it in a normal browser window.
- **EXIF is stripped on image purposes but not on raster files uploaded as generic message attachments.** A real privacy gap, not yet closed.
- **Detail pages under a `loading.tsx` boundary render an in-page refusal rather than a 404 status**, because the Suspense boundary flushes a 200 shell before `notFound()` can set the status. `/beats/[slug]` and `/u/[handle]` genuinely 404 — their loading files were removed for exactly this reason.
- **Demo media is generated, not photographic.** No photographs of real people are used anywhere: attaching a real face to a fictional producer profile is an impersonation problem regardless of the photo's licence. See `data/demo-media-attribution.json`.
- **`SEED_DEMO_PASSWORD` is shared across all demo accounts.** Fine for a demo, unacceptable anywhere real.
