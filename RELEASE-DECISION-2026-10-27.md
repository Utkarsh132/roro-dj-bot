# Release decision and gates — 27 October 2026

**Current public-release decision: NO-GO. Local implementation is in progress.** Anyone eligible and signed into the existing website is the intended audience, subject to strict server limits.30October is conditional.50TPS/2x is post-launch. No production access, purchase or deployment has occurred.

PASS means only the stated evidence/scope; NOT RUN is not a pass. Historical failures stay retained.

| Gate | Status | Evidence | Remaining work | Decision needed |
| --- | --- | --- | --- | --- |
| R01: Model/API baseline and local service isolation | PASS | Fresh owned model/API identities; exact baseline settings; local Docker PG/Redis and3backups | Repeat after relevant changes; current website inherited environment remains separately unverified | None |
| R02: Existing account/ownership baseline | PASS | 26Oct scoped preservation, foreign404/guest401, exactly-once history; backend source unchanged | Rerun final release policy/races after changes | None |
| R03: Title scoping | FAIL | Historical warm07 failure retained. Shared qualifier scoping, count follow-ups and structured steering repaired; both endpoints, zero/one correction, history and serialized steering pass in isolated tests | Actual frozen-model/browser acceptance on the repaired candidate remains NOT RUN | None |
| R04: Musical correctness | FAIL | Added primary-checked detector and vocal-masking cards with provenance, scoped guidance and retrieval regressions | Independent review of actual generated answers and held-out variants remains NOT RUN; human/domain review pending | None |
| R05: Content-free stream-gap instrumentation | NOT RUN | Existing timing is aggregate/first-last; archivedpausecauseunresolved | Instrument raw/filter/API/proxy/browser/paint andterminal gaps | None |
| R06: Incomplete-answer recovery | FAIL | Archived incomplete_output;500tokencap,noautocontinuation;requestrecoveryexists | Implement bounded recovery; never save incomplete answer as complete | None |
| R07: Retained-cache insertion cap | FAIL | Installedconstructor byte-cap gap confirmed23Oct; no runtimecandidateproof | Verifycurrentloadedsource;isolatedcandidatecompare or documentedlaunchmitigation | None |
| R08: Signed-in public eligibility | NOT RUN | Userapproved27Oct; current preview retains allowlist beta policy | Configure/test publiceligible accountpolicy independently of ownership/session | None |
| R09: Durable quotas and global admission | FAIL | Currentrate/admissionprocess-local;global1/noqueue | Add authoritative restart-safe budgets/lease accounting;duplicates/correct/steer/Stop tested | Budgets to be conservative; spend deferred |
| R10: Inference hosting and spending | NOT RUN | Germany selected; external research authorized. Current German M4 listings inspected; two are sold out. Budget deferred; 5000 simultaneous chat unsupported | Available compatible host, processor terms, staging and measured performance still required | Provider and spending approval remain open |
| R11: Recorder accuracy or actual exclusion | FAIL | Prerecorded pathpassed;realhardwarewrong;retrydeferred | Retestwithconsent ordisable recordingcontrol/capability inreleasecandidate | Hardware availability or authorized scope exclusion |
| R12: Physical devices | NOT RUN | DesktopDSP/viewportproof only;iPhoneAir/MiPad6notconnected | PhoneSafari andtabletChromeactualversions;Androidphonecoverageexplicitlyunknown | Approved device/staging access |
| R13: Correction/continuation/save race coverage | NOT RUN | EarlyStopandsteeringpassed;actualcorrectionStopmissing | Slow/failing-provider races plus representativeactualbrowser | None |
| R14: 25-second accepted-useful-text matrix | FAIL | Warm6accepted+1parserfailure+3unrun;older>25s;wrongidleanswer | Completecold/API/reload/idle5eachand10warm;semanticpaintqualification | Hosting deferred for intended-host arm |
| R15: Limited staging capacity | NOT RUN | One active generation;no5000capacityproof | Boundedisolatedtestbusy/quotas/memory/recovery,no publicstress | Staging/hosting approval |
| R16: Source/provider release permissions | NOT RUN | Human/source reviewpending;release-provider flags needaudit | Verifyrights/retention;keepunapprovedintegrationdisabled | Provider/domain review |
| R17: Fresh builds and versioned package | NOT RUN | Fresh backend: 2028 passed, 1 skipped, 108 warnings, 38.44s, isolated SQLite/fallback. Focused: 211 passed. No new frontend build/package | Run maintained frontend checks/builds and reviewed isolated browser launch; create clean RC manifest | None |
| R18: Restore/rollback operational rehearsal | NOT RUN | Fresh3backups;archiveparsed;no freshrestoretest | Isolatedrestore+migrations+rollbackpreservingpostreleaseusers/conversations | No production access authorized |
| R19: Production access/deployment | NOT RUN | Explicitlyunauthorized;DigitalOceanuntouched | Onlyrequestafterreviewablecandidateandrollout | Separateexplicitauthorization |
| R20: 50TPS/2x throughput | EXCLUDED | Usermovedpostlaunch27Oct | No speculativemodel/runtime/training work duringreleasefreeze | Approved exclusion |

Initial inventory found two independently changed native spacing files and a replacement website process. They were preserved. The model/API baseline remains owned and unchanged; exact inherited environment/build parity of the independently restarted preview is not claimed. New release testing will use a reviewed isolated launch.

Requested5000simultaneousCopilotrequests are not supported by the current single-generation architecture.30kreach is cumulative reach, not measured concurrent demand. No5000or40–50kcapacityclaim is made.

27 October implementation checkpoint: scoped backups preceded edits. Original model, adapters, sampling and reply limits were not changed; no service was restarted. Tests ran against disposable local SQLite databases and controlled providers. The two independently changed website spacing files were preserved. No production access or private-content transfer occurred.

The new steering regression retained a real failure: after a new instruction was acknowledged, the obsolete candidate could enter corrective generation before its pump was cancelled. A revision check now fences new attempts and post-generation validation; the final lock-backed acceptance transaction remains authoritative. The repaired test observes one old generation, one replacement, peak concurrency one, only the final title list displayed, exactly one saved turn and no extra work on replay. This is controlled-provider evidence, not actual-model Stop-during-correction coverage.

Training preference: the user wants content for future RORO training. Collection is not enabled. The proposed separate opt-in, export/withdrawal checks and remaining privacy work are documented with the hosting research in [Germany hosting and training-data decisions](backend/evaluation/release-hosting-germany-2026-10-27.md). Existing private history is not automatically made training-eligible. This is an additional activation prerequisite if training-data collection ships; training remains outside this release freeze.
