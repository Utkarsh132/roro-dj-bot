# Live search and publisher evidence — 8 October 2026

Search discovers pages; it does not verify their claims. The existing chat runner
uses `retrieve_web` and receives a `RetrievalReport`. The legacy `search_web`
wrapper returns the same result list. Search credentials remain on the server.
The app does not train on current search results or install a new model adapter.

## Providers and actual availability

**Default local preview: `ddgs:duckduckgo`.** The installed DDGS package is 9.16.0.
One named `duckduckgo` backend replaces automatic multi-engine fallback. This is
an open-source metasearch adapter, not an official Google or DuckDuckGo API and
not a production availability guarantee. The author's documentation identifies
an MIT licence and an educational-use disclaimer. Engine/service terms are
separate from the library licence. [DDGS author documentation](https://github.com/deedy5/ddgs).

Actual local checks found five Ableton results and fetched two underlying
publisher pages in 1.303 seconds; the full release-notes page exceeded the strict
page budget and was rejected. The blog supplied an explicit **5 May 2026**
publication date for its Live 12.4 announcement. The undated help page supplied
body text but did not gain an invented date. Immediately repeated lookups,
including Spotify and Music Business Worldwide queries, returned empty results.
This is intermittent discovery, not proof of complete latest-news coverage or
absence of music news. Empty results now remain distinct from provider outage.
Original outcomes are preserved in the captures below.

A later check under the frozen search code succeeded for **“Search official
Ableton Live 12.4 Link Audio announcement”**: five discovery results, two fetched
dated Ableton pages, 881.749 ms discovery and 329.749 ms page checks. A separately
labelled direct pinned-page audit also fetched the reviewed Music Business
Worldwide identity page as undated reporting. These later successes coexist with
the retained empty checks; they do not erase intermittent provider behavior.

**Optional official API: `brave:web`.** The adapter uses Brave's documented
`GET /res/v1/web/search`, authenticating through `X-Subscription-Token`. It reads
web results only, ignoring generated answer panels. Brave currently advertises
Search at **$5 per 1,000 requests**, with **$5 monthly credits** and a listed
capacity of **50 queries/second**; accounts/plans require payment information.
These are checked commercial terms, not an app entitlement. [Brave pricing](https://brave.com/search/api/),
[official web API documentation](https://api-dashboard.search.brave.com/documentation/services/web-search).

No Brave key/account was created or purchased, and Brave has **not** been live
tested. Its adapter is tested using labelled offline fixtures. The exact missing
configuration is `RORODJ_SEARCH_PROVIDER=brave`, `RORODJ_BRAVE_SEARCH_KEY`, and
`RORODJ_BRAVE_SEARCH_RIGHTS_CONFIRMED=true` **after** the operator verifies an
agreement covering durable source records and intended usage. The flag cannot
grant rights. General terms restrict result storage/caching beyond transient
operation and impose restrictions on model evaluation/training; Brave's pricing
FAQ says a plan explicitly granting storage rights is required for stored
results. This project persists accepted citations and performs evaluations, so
an applicable agreement must cover both uses before selecting that provider.
[Brave terms](https://api-dashboard.search.brave.com/app/documentation/general/terms-of-service),
[storage FAQ](https://brave.com/search/api/).

The documented API privacy notice says ordinary customer query records may be
retained for up to 90 days for billing/troubleshooting; do not infer zero retention
from marketing for a separate enterprise arrangement. [API privacy notice](https://api-dashboard.search.brave.com/app/documentation/general/privacy-policy).

**Google is not integrated.** Google's official Custom Search JSON API overview
says it is closed to new customers and existing users must transition by
**1 January 2027**. This app neither assumes new-account eligibility nor scrapes
Google result pages. [Google official overview](https://developers.google.com/custom-search/v1/overview).

## Source registry and provenance

The existing exact-host official publisher registry remains: Ableton, Spotify,
Berklee, Roland, Yamaha, IFPI, RIAA, Universal Music Group, Sony Music, Warner
Music Group, Apple and iZotope. TLS, titles and self-declared metadata do not add
publishers to the registry.

Two specifically reviewed reporting publishers were added, without wildcard
subdomains or broad unrestricted fetching:

| Permitted hosts | Identity evidence | Interpretation |
|---|---|---|
| `www.musicbusinessworldwide.com`, `musicbusinessworldwide.com` | [What We Do](https://www.musicbusinessworldwide.com/what-we-do/), [Who We Are](https://www.musicbusinessworldwide.com/who-we-are/) | Music-industry editorial reporting; commentary and sponsored material need separate attribution. |
| `musictech.com`, `www.musictech.com` | [Publisher's editorial description](https://musictech.com/news/musictech-rebrand-2021/), [related-company disclosure](https://musictech.com/news/industry/bandlab-technologies-ceo-ivan-chen/) | Music technology reporting; MusicTech's own disclosure identifies shared Caldecott ownership with BandLab, so related-company stories are not independent corroboration. |

Publisher identity supports relevance review, not blanket fact verification.
`source_kind` distinguishes `official_announcement`, `official_reference`, `independent_reporting`,
`commentary`, `promotional_claim` and `unverified_search_excerpt`. The coarse
content indicators do not certify an article's independence; the response must
still attribute reporting, promotional promises and uncertain allegations.
An official source verifies what it announced, not all promised benefits.

## Evidence and dates

Normalized results retain title, direct URL, `provider`, discovery
`search_excerpt`/legacy `snippet`, `search_retrieved_at`, and optional provider
publication hints. Provider hints never populate verified `published_at`.

Fetched pages retain `page_excerpt` (at most 1,200 characters), `page_status`,
`page_checked_at`, publisher and source kind. Excerpts use visible main/article
text when available, exclude scripts/navigation, and select a bounded contiguous
section relevant to public query terms. They are excerpts, not generated
summaries. Meta descriptions remain separate `source_excerpt` discovery data.
Only a nonempty body with `page_status=fetched` supplies underlying page evidence.

Publication dates come from explicit page publication metadata, Article
JSON-LD, semantically marked dates, explicit “Published” labels, or the already
reviewed Ableton blog leading-date template. Conflicting publication dates stay
unverified. URL dates, crawl times, snippets, “updated” fields and Event dates do
not establish publication. `modified_at` and its source are independent fields.
Only an unambiguous JSON-LD Event `startDate` becomes `event_at`; it does not
establish a complete/current tour schedule. Multiple conflicting event dates are
not silently selected. Future event dates are allowed without making future
publication dates valid.

An undated fetched body may support a stated feature, with an explicit unknown
publication date. A single historical announcement cannot establish the latest
stable version. Cached evidence keeps its original check date; clients/model
must not label it freshly verified merely because a cache hit occurred.

## Bounds, privacy and failures

- One provider request per lookup; no automatic retry or provider fallback.
- At most ten discovery results and three publisher checks; twelve-second total
  lookup budget, seven-second search ceiling and three-second page ceiling.
- Pages require exact reviewed HTTPS hosts, port 443, no credentials, public
  DNS answers, a pinned public IP with hostname-verified TLS, and rechecking each
  redirect. At most two redirects to the same exact host are allowed.
- No ambient proxies, cookies, authorization, scripts, local files or private
  network addresses. Unexpected token/key-bearing discovery URLs are rejected.
- HTML only, uncompressed response, at most 262,144 bytes. Oversized pages,
  unsupported formats, private/mixed DNS and unsafe redirects are unavailable;
  they do not gain snippet-based verification.
- Model web context is bounded to 7,000 data characters plus compact evidence
  instructions. Page commands, role labels and citation text remain JSON-quoted
  untrusted reference text, never new system/tool instructions.
- Two synchronous search workers and six page workers cap abandoned timed-out
  work; DNS/socket work cannot always be interrupted, but it cannot accumulate
  unlimited worker slots. Cancellation propagates through async callers.
- A process-local twelve-lookups-per-minute budget applies per provider. HTTP
  429 honors a bounded up-to-thirty-second cooldown; no immediate retry is made.
- Public queries are capped at 200 characters. The builder excludes reference
  and code blocks, private/long quotations, lyrics, upload/email/path context,
  creative/calculation clauses and personal project tails. It never appends raw
  previous conversation. Short public album/artist names can remain operands.
- The process-local cache holds at most 64 evidence records, keyed by SHA256 of
  the sanitized public query plus provider/limit; no user history or session IDs.
  Schedules/charts/pricing/today have 30-second TTL, other live lookups 120 seconds.
  Concurrent identical queries share work. The last cancelled waiter cancels the
  async task and does not cache its unfinished result.
- Failures report safe categories for timeout, empty discovery, rate limit,
  budget, busy workers, authorization, missing configuration and outage. Logs
  contain provider/status/count/cache/stage timing, not query text, key values,
  conversation, fetched private history or stack traces.

`RetrievalReport.telemetry()` supplies `provider`, `status`, `attempted`,
`cache_status`, `search_ms`, `verification_ms`, `result_count`, `verified_count`,
`failure_category` and `verification_outcomes`; `results` remains separate.
The parent runner selects accepted citation markers and persists only sources
used in the accepted answer, atomically with the existing accepted turn.

## Reproducible evidence

- `tests/test_web_evidence.py`, `tests/test_search_providers.py`, `tests/test_rag.py`:
  **105 focused tests passed** in 0.44 seconds, with offline fixtures clearly
  separated from actual access checks.
- `evaluation/search-provider-live-2026-10-08.json`: initial actual DDGS/page run,
  including successful dated/undated publisher bodies and original empty-result
  misclassification retained as an application defect.
- `evaluation/search-provider-live-final-2026-10-08.json`: later real repeats
  correctly classify empty results; hashes identify the code at that check.
- `evaluation/search-provider-focused-2026-10-08.txt`: focused test output.
- `evaluation/search-provider-frozen-page-audit-2026-10-08.json`: later successful
  live discovery under frozen module hashes plus separately labelled direct
  publisher checks; direct checks do not silently replace search failure.

No search result or article was copied into runtime KB/training data. The
synthetic capture queries are public music questions, and the captures remain
evaluation artifacts. A dependable production launch on roromusic.de requires
operator-configured supported API rights/credentials and measured live coverage;
DDGS local-preview success alone does not meet that gate.
