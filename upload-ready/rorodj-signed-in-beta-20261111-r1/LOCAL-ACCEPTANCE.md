# Local acceptance — 11 November 2026

Status: locally prepared for a small signed-in beta; external activation gates remain open. Nothing has been uploaded or deployed.

- All eligible existing website accounts can enter through the existing login once explicitly enabled. No invitations or second login. Deployment examples default Copilot off.
- Full isolated backend:2578passed/1skip/216warnings. Website unit:1189passed/69PostgreSQL-integration skips. Final types, lint and production builds pass; lint has18warnings and0errors.
- Short actual-model browser: two synthetic accounts; ordinary New/login/logout, cited history/refresh, cross-owner denial, active Stop, ordered mid-generation updates, busy draft, API restart/recovery, feedback and independent disable pass. Four logical admissions/six native passes; three accepted turns, three acknowledged stopped passes; exactly six saved messages. No correction or truncated accepted answer. Controlled provider-outage/quota/revocation/race tests are separate.
- Seventeen isolated HTTP checks pass, including expired/anonymous denial, foreign cancellation/steering and CSRF. This local HTTP harness used a fixed-loopback cookie exception; public HTTPS is not verified.
- Current exported Dockerfiles built on Linux/ARM64. Website/Prisma/fonts/content/FFmpeg/dependency smoke passes with no dependency-version drift. API migrations/readiness and synthetic WAV analysis/M4A decoding pass with networking disabled under1CPU/768MiB. This is not a load-capacity test.
- Same immutable website image started its strict worker with all15handlers and completed one analytics.aggregate job with a stored PROFILE_VIEWS value1. This is one positive workflow, not every handler's workflow.
- Original website/model processes retained; normal API configuration restored with reviewed source. Original SQLite row snapshots unchanged. Original website PostgreSQL/Redis/media were not test fixtures. New beta test authority removed, test Redis empty; protected synthetic evidence stays outside this package.
- Synthetic NEW-target PostgreSQL/storage/SQLite/configuration restore and refusal to overwrite a populated target passed. Real production backup/restore is pending.

Measured limits: the first cited response took26.986s to native first content and32.031s server attempt total. A warm independent answer took2.211s/9.782s. Ordered final revision appeared28.247s after Send and11.479s after the latest update; final generation buffer10.249s. No20/25second or capacity guarantee.

Still required: actual target architecture/runtime UID/volume ownership, production inventory and fresh verified backups, reviewed migration/rollback rehearsal, intended public HTTPS and private inference connectivity/availability, and later deployment authorization. The API image currently defaults to root; review hardening against inventoried volume permissions before activation. No host chosen, no production access, no real phone certification, no training/model/settings change.

See evidence/*.json for exact aggregate checks, image IDs, dependency versions and limitations. No prompts, private conversations, test credentials, databases or uploaded media are included.
