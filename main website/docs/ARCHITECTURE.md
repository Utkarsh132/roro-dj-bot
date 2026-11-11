# Roro — architecture and conventions

Read this before writing code. Every agent working on this repo must follow it,
so the codebase reads as one system rather than a pile of styles.

## Ownership rules

**Do not modify these — they are owned by the lead agent:**

- `prisma/schema.prisma`, `prisma/migrations/**`
- `src/lib/env.ts`, `db.ts`, `errors.ts`, `crypto.ts`, `auth.ts`, `money.ts`,
  `handles.ts`, `validation.ts`, `rate-limit.ts`, `redis.ts`
- `package.json`, `next.config.ts`, `docker-compose.yml`, `.env*`

If you need a change in one of those, say so in your report instead of editing.
Only create files inside the paths you were explicitly assigned.

## Layers

```
app/ (React)  →  server actions & route handlers  →  services  →  Prisma
                 ↑ auth + validation happen here     ↑ business rules live here
```

- **React components contain no business logic.** No pricing maths, no
  authorization decisions, no direct Prisma calls in a component.
- **Route handlers / server actions** authenticate, validate input, enforce
  CSRF and rate limits, then delegate to a service.
- **Services** hold the rules. They are plain async functions that take an
  explicit actor and a typed input, and they enforce authorization themselves —
  never trust the caller to have done it.

## Service conventions

Services live in `src/server/services/<name>-service.ts` and export named
functions, not classes.

```ts
export async function publishTrack(
  actor: SessionUser,
  input: PublishTrackInput,
  client: DbClient = db,
): Promise<Track> { … }
```

- First parameter is the acting user (or `null` for genuinely public reads).
- Last parameter is an optional `DbClient` so a service composes inside a
  caller's transaction. Default it to `db`.
- Throw `AppError` from `@/lib/errors` for every expected failure. Never return
  `{ error }` shapes and never throw bare strings.
- Re-check authorization inside the service even when the route already did.

## Authorization

Ownership and membership are enforced with a database predicate, not by loading
a row and comparing in JavaScript afterwards:

```ts
// Right: the query itself cannot return someone else's conversation.
const convo = await db.conversation.findFirst({
  where: { id, members: { some: { userId: actor.id } } },
})
if (!convo) throw notFound()
```

Return `404` rather than `403` when confirming existence would leak that a
private resource exists.

## Money

Use `@/lib/money`. Integer minor units plus a currency code, always. Never
`number` euros, never floats, never `toFixed` for arithmetic. Order totals come
from `computeOrderTotals` so the displayed total and the charged total cannot
diverge.

## Transactions

Anything financial or contractual runs in one `db.$transaction`: checkout,
milestone funding, offer acceptance, licence issue, rights-record generation,
refunds, payouts. Denormalised counters are updated in the same transaction as
the rows they count.

## Validation

Every external input is parsed with a Zod schema from `@/lib/validation` before
it reaches a service. Use `strictObject` so unknown keys are rejected — that is
what closes off mass assignment. Never spread a request body into a Prisma
`data` object.

## Assets

Never store URLs on domain models. Store an `Asset` id and resolve it through
the storage layer. Private files (masters, stems, deliverables, evidence) are
served only via short-lived signed URLs backed by a `DownloadGrant` row.

## Honesty rules

These are product requirements, not style preferences:

- A control that has no backend yet must be visibly disabled and labelled
  unavailable. Never wire a button to a no-op that looks like it worked.
- Numbers shown in dashboards come from the database. No hardcoded metrics.
- Badges come from `src/lib/badges.ts` criteria. Never label something
  "verified" that was only self-declared.
- Demo content is clearly identifiable as demo content.

## Naming

- Files: `kebab-case.ts`. React components: `PascalCase.tsx`.
- Prefer `licence` (noun, the issued document) consistently — the schema uses
  `Licence`/`LicenceTemplate`.
- Booleans read as assertions: `isExclusive`, `allowsRadio`, `hasVocals`.

## Comments

Comment the *why*, never the *what*. Explain a non-obvious constraint, a
trade-off, or a rule that would otherwise look arbitrary. Do not narrate code
that already says what it does, and do not leave "changed X" or "as requested"
notes — the code is read fresh by people who never saw the request.

## Testing

Unit-test pure logic (pricing, splits, licence terms, handle normalisation,
play eligibility). Integration-test transactional flows against the real
database. Put unit tests next to the code as `*.test.ts`.
