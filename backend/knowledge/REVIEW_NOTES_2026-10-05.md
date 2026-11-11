# Music workflow source collection review notes

Checked on 2026-10-05. This collection is an agent source review, with independent human and music expert review still pending. A test pass checks structure and behavior; it does not certify creative quality, historical completeness or expert correctness.

## Scope and source support

Added five lyric sections for sensory imagery, rhyme, speech stress/prosody, hooks and feedback. Added nine production sections for drums, bass, arrangement, subtractive synthesis, compression, kick/bass balance, mono compatibility, signal-chain levels and diagnostic listening. Sources are the official Berklee education pages, Ableton learning lessons/manuals and iZotope educational pages recorded in the section registry and collection manifest. Factual summaries are original paraphrases. Practice advice is separately labelled project-authored; it is not presented as publisher wording or an institutional rubric.

The existing fourteen sections in `verified_history.md` and their registry entries were preserved. The legacy genres/history/theory notes still include unsourced material; this addition does not certify those legacy notes. No training set or adapter was modified by this collection work.

## Dated news evidence

The four selected announcements were fetched directly from official publisher pages on 2026-10-05. Spotify Reserved (2026-09-24), Spotify Fresh Finds Forward (2026-09-17), and IFPI Streaming Integrity Initiative (2026-09-14) expose `article:published_time` metadata. Ableton's Live 12.4 public-beta post shows 2026-02-10 as the leading date in the blog article's main content. That dated beta announcement does not establish stable release status today.

`published_at` is explicit publication evidence; `retrieved_at` is the time of the check. `source_excerpt` is a bounded publisher-supplied HTML meta description, and `original_summary` is the collection author's summary. These fields are deliberately distinct. This bounded selection is a dated snapshot, not a comprehensive or latest-news roundup, and is never substituted for a failed live web search.

## Runtime page verification

The existing asynchronous `search_web(query, limit=5, timeout=12.0)` interface returns its existing title, URL and snippet fields plus optional publisher/date/evidence metadata. At most three allowlisted official pages are verified for a search, with a three-second page deadline, two same-host redirects and a 256 KiB HTML limit. Search failure returns an empty result; page failure preserves the search excerpt with an unavailable status and no invented date. Missing or conflicting publication dates remain unverified. URL dates, search crawl dates, modification dates and event dates are not promoted to publication dates.

The fetch permits public HTTPS on exact configured publisher hosts, rejects credentials and nonstandard ports, checks every DNS address and pins the connection to a checked public IP while verifying TLS against the original hostname. Redirects are rechecked and must keep the exact publisher host. Compressed bodies and non-HTML pages are excluded. No page scripts, ambient proxies, credentials, cookies or external article instructions are executed. The outer asynchronous deadline bounds caller latency; an already started system DNS lookup in a worker can finish after cancellation.

`verified_official` means an allowed publisher page supplied explicit date evidence. It does not mean every claim in that publisher's announcement was independently corroborated. Excerpts remain untrusted reference data and are serialized as bounded JSON strings in the model context.

## Evaluation separation and validation

`evaluation/music_workflow_challenge_v2.json` contains 27 separately authored held-out cases: eight lyrics, nine production, four history, four news and two boundaries, including one multi-turn case. It contains semantic rubrics rather than model responses. It is evaluation-only and must never be copied into training data or knowledge exercises. Human semantic scoring is required; automated checks are advisory.

Focused offline validation: `backend/.venv/bin/pytest -q backend/tests/test_web_evidence.py backend/tests/test_workflow_source_collection.py backend/tests/test_rag.py` completed with **54 passed**. Checks cover explicit dates, date conflicts and modification-date exclusion, HTML/JSON-LD parsing, unsafe URLs/DNS/redirects, type/encoding/size limits, failure handling, cache isolation, escaped source text, registry coverage and evaluation structure. Live inference and server lifecycle were not run by this collection work.

## Follow-up check, 6 October 2026

The compressor card now explicitly states that makeup gain changes output level rather than the release envelope, rechecked against the Ableton official audio-effect manual. Its registry and manifest check date were updated. A direct runtime fetch of the Spotify Fresh Finds Forward page on 6 October again returned explicit article:published_time evidence (17 September); see `evaluation/official-page-recheck-2026-10-06.json`. These checks do not change the snapshot into latest-news evidence or complete independent expert/rights review. The current application suite is 271 passed; source checks alone do not certify generated answers.
