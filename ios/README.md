# Lyric Lab native iOS client

Native UI/transport first verified 7 October 2026; notation and typed theory-evidence decoding/rendering/restoration verified 8 October. Open `LyricLab.xcodeproj`, choose the shared **LyricLab** scheme and an iPhone Simulator, then Run. This is a native SwiftUI client for the existing FastAPI service; the model remains on the Mac. It requires iOS 17 or later. The verified toolchain is Xcode 27.0 (27A266a), with iOS 27.0 Simulator (24A434).

## Private-beta authentication foundation (9 October 2026)

The native client now signs in to the same invite-only backend identity as the web client. Use an administrator-provisioned username/password and the explicit API address in the branded sign-in panel. There is no public registration or provider credential in the app. The API remains loopback-bound until an approved trusted HTTPS environment is configured.

`POST /api/v1/auth/login` sends `client: "native"`; the opaque bearer credential is confirmed with `GET /api/v1/auth/me`. All private requests attach that bearer credential. Native networking uses ephemeral, cookie-free URLSession transports, rejects redirects for authenticated requests, and keeps system certificate validation. Endpoint normalization preserves paths, lowercases host/scheme, removes default ports/trailing slashes, and rejects credential/query/fragment URLs. HTTP remains limited to loopback; remote addresses require HTTPS. Existing ATS settings are unchanged.

Persistent credentials exist only in Keychain, keyed by normalized endpoint and stable server user ID. Items use [`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`](https://developer.apple.com/documentation/security/ksecattraccessiblewhenunlockedthisdeviceonly), with synchronization disabled. Personal and synthetic preview Keychain namespaces are separate. UserDefaults stores only the endpoint, appearance, nonsecret identity reference and an account-scoped conversation reference; it never stores the bearer token or password. A saved session ID is never authentication. Legacy endpoint-only references remain preserved but are no longer used to restore private history.

Startup/reconnect asks the API to confirm the stored credential before restoring that account’s conversation. The Account button lists only server-authorized conversations, supports pagination and reopening, and provides Sign out. New conversation uses a fresh UUID. A preview argument such as `--preview-session beta-native-<label>` is only a session hint: a foreign, unowned or missing hint yielding the API’s safe 404 becomes a fresh conversation. Preview arguments cannot claim historical data or bypass ownership. To share a new conversation across web/native, sign into the same account and reopen it from the server listing.

Logout or account change cancels active generation and clears messages, draft, sources/evidence, role, quality, suggestions and account/session references before authenticating another user. Logout deletes this credential from Keychain and asks the API to revoke it. If the API is unreachable, the UI reports local sign-out and unconfirmed server revocation; the server expiry still applies. HTTP 401, typed NDJSON `auth_expired`/`auth_required`, and the known expiry clear private state and the saved credential, then show sign-in again. Ordinary Stop keeps the accepted conversation and restores the current draft; logout discards it. The server remains authoritative for expiry, revocation and persistence, including in-flight generation.

Shared source/calculation/notation decoding, the accessibility repair, readable progress, Stop, source links and the existing brand/layout remain intact. The client does not search, calculate theory values, repair rejected output or implement ownership independently. Native upload/Studio/voice remain unavailable. No physical-iPhone, full VoiceOver or larger Dynamic Type acceptance is implied by a build or fixture.

Fresh Simulator/Catalyst builds and focused synthetic store/actual URLSession transport fixtures passed. Logs are `backend/evaluation/private-beta-ios-build-2026-10-09.txt`, `private-beta-catalyst-build-2026-10-09.txt`, `private-beta-native-auth-fixture-2026-10-09.txt` and `private-beta-native-auth-transport-fixture-2026-10-09.txt`. Store fixtures verify invalid/missing/expired/revoked credentials, account switching/restoration, unchanged sources/evidence and cancellation cleanup using synthetic API/vault values. The loopback HTTP fixture verifies bearer headers, cookie-free requests, native login/me/logout, typed stream expiry, truncation, redirect rejection and real URLSession cancellation. These fixtures do not establish actual Keychain persistence, backend authorization or device UI; dated beta evaluation evidence records those separately.

## Actual native private-beta acceptance (9 October 2026)

The [private-beta foundation report](../backend/evaluation/private-beta-foundation-2026-10-09.md) separates 9 October authenticated checks from the earlier anonymous UI evidence. That day's backend handoff reran **882 tests with 48 warnings** ([log](../backend/evaluation/private-beta-backend-handoff-2026-10-09.txt)); the earlier 747-test result remains historical. The 9 October API fingerprint is `0c515d6993731fde`; its base Gemma process was retained through those checks with unchanged revision/settings and no adapter promotion. Signed Simulator/Catalyst build logs and the exact installed native product are recorded separately.

On 10 October, all three prior local services were absent. They were relaunched under `private-beta-resumed-20261010` using the same pinned model and settings; [resumed launch evidence](../backend/evaluation/private-beta-resumed-runtime-2026-10-10.json) records current model/API/frontend PIDs 8183/9016/8185. Fresh health/readiness/model inventory/web checks returned 200; API fingerprint remains `0c515d6993731fde`, active 0/available 1/queue 0. The 9 October tests, builds, latency experiment and full native UI acceptance set were not rerun. Only the API was restarted for the targeted outage/reconnect check (initial PID 8184 → current 9016); model/frontend stayed running.

On 10 October, recovered Device Hub controls verified native sign-in/owned history, the idle-API outage error “Could not connect to the server.” and recovery after tapping “Connect and check sign-in”: the same 10-second answer and expanded verified calculation returned. This is actual accessibility-control observation; screenshot capture remained blank, so no new visual, VoiceOver or physical-device acceptance is claimed. [Native reconnect accessibility evidence](../backend/evaluation/private-beta-native-reconnect-ax-2026-10-10.txt).

Actual iPhone 18 Pro **Simulator** sign-in succeeded after standard ad-hoc signing restored Xcode’s simulated application identifier. Terminating/relaunching with the same `--preview-session beta-ui-shared-20261009` restored the account’s Keychain credential without another password. A launch under a different preview namespace showed signed-out state, as intended; returning to the original namespace confirmed restoration. The initial unsigned-build Keychain failure and revocation of its just-issued credential are retained rather than relabelled as a successful check.

The Account list showed the same account’s web conversation. Reopening its live-source answer restored source metadata, and the source disclosure exposed publication/check/provider/page-evidence fields. The native Link opened Safari with the full `https://www.ableton.com/en/blog/live-12-4-is-out-now/` address. Safari onboarding limited this capture, so this establishes the destination opening, not newly loaded publisher-page content. See [source disclosure image](../backend/evaluation/private-beta-native-sources-2026-10-09.png) and [Safari destination image](../backend/evaluation/private-beta-native-source-opening-2026-10-09.png).

A native request for **6 bars of 3/4 at 108 quarter-note BPM** returned **10 seconds**, with the verified calculation disclosure expanded. The server recorded 34.23 ms and zero correction retries. Conversation `3BAF1B31-9B75-4AD6-8E32-CF2BF55F20FA` has two messages and one accepted turn. Web reopened/refreshed the same native conversation and displayed the matching calculation card; [native calculation](../backend/evaluation/private-beta-native-calculation-2026-10-09.png), [web readback](../backend/evaluation/private-beta-web-native-calculation-2026-10-09.png) and [final native readback](../backend/evaluation/finalnativeui-readback-2026-10-09.json) retain the evidence.

During a constrained 30-title request, “Developing the answer…” and Stop remained visible. Stop cancelled after 5.713 seconds, removed provisional text and restored the draft. The corresponding conversation retained zero messages, zero accepted turns and version zero; [waiting](../backend/evaluation/private-beta-native-stop-waiting-2026-10-09.png), [cancelled state](../backend/evaluation/private-beta-native-stop-cancelled-2026-10-09.png) and the final readback record that observation. These timings describe the tested request, not a general latency guarantee.

Signing in as a distinct second account cleared the first account’s private UI and showed **No saved conversations** ([image](../backend/evaluation/private-beta-native-account-b-2026-10-09.png)). A controlled administrator-side expiry changed only the latest synthetic second-account native credential’s expiry; Refresh received HTTP 401, showed the sign-in/expiry message and cleared private state ([controlled expiry](../backend/evaluation/private-beta-native-controlled-expiry-2026-10-09.json), [expired UI](../backend/evaluation/private-beta-native-expired-2026-10-09.png)). Process relaunch under the same preview showed the sign-in form rather than restored private history ([relaunch](../backend/evaluation/private-beta-native-expiry-relaunch-2026-10-09.png)). Test credentials remain outside the project and do not appear in these artifacts.

Focused accessibility checks now authoritatively identified **accessibility-large** using `xcrun simctl ui <UDID> content_size` after the Device Hub text-size control changed. In portrait, the composer and Send remained visible ([larger-text image](../backend/evaluation/private-beta-native-accessibility-large-2026-10-09.png)); the ordinary software-keyboard safe area also kept the composer reachable ([keyboard image](../backend/evaluation/private-beta-native-keyboard-safe-area-2026-10-09.png)). VoiceOver was actually enabled and its focus cursor appeared on the logo ([image](../backend/evaluation/private-beta-native-voiceover-enabled-2026-10-09.png)). Focus advancement and swipe/scroll automation did not complete, so full reading order, critical-control traversal and larger-text source scrolling remain pending. This is focused layout/enablement evidence, not full VoiceOver acceptance. VoiceOver was restored off, text category to `large`, and Dark/portrait/keyboard controls to their selected prior state.

On 9 October the Device Hub automation bridge became unavailable after the final relaunch; the visible signed-out screenshot remains valid and outage/reconnect was pending at that checkpoint. Recovered 10 October controls verified the narrow actual outage/error/reconnect workflow described above; its blank screenshot capture is retained and does not establish new visual or VoiceOver approval. Passing mocked client checks remain separate evidence. No physical phone, signing team or approved reachable trusted HTTPS API was available or exposed. Catalyst signed compilation passed; its Data Protection Keychain runtime without proper Team provisioning remains unverified.

From the project root:

```bash
mkdir -p ios/.verification
xcrun swiftc -parse-as-library ios/LyricLab/Models.swift \
  ios/LyricLab/APIClient.swift ios/LyricLab/CredentialVault.swift \
  ios/LyricLab/ChatStore.swift ios/Verification/AuthStoreCheck.swift \
  -o ios/.verification/auth-store-check
ios/.verification/auth-store-check

xcrun swiftc -parse-as-library ios/LyricLab/Models.swift \
  ios/LyricLab/APIClient.swift ios/Verification/AuthTransportCheck.swift \
  -o ios/.verification/auth-transport-check
python3 ios/Verification/AuthTransportServer.py --port 8874
```

Run `ios/.verification/auth-transport-check` in a second terminal, then stop only that fixture server. It binds `127.0.0.1`, uses unprivileged synthetic credentials and never accesses the project database or model.

`LiveAuthCheck.swift` is a separate real authenticated APIClient integration check. Compile with Models/APIClient, then supply a protected temporary JSON file through stdin with `apiURL`, `username`, `password` and optional distinct `secondUsername`/`secondPassword`. Do not put credentials in command-line arguments or evaluation output. The check creates a labelled synthetic conversation using the deterministic Eb-minor/6-bar calculation, verifies exactly-once accepted replay and full source/evidence restoration, checks owned listing and the second account’s foreign GET/list/replay denial, and logs out/rechecks revocation. Its safe JSON output contains no credential/token values. Older anonymous live fixtures below retain their historical scope and require adaptation before use against the new authenticated API.

Read-only inspection on 9 October: `xcrun devicectl list devices` lists only the iPhone 18 Pro **simulated** device (UDID `5EE37126-A2D1-40CD-B9EE-E4B863BC866E`); no physical device is connected. The project uses Automatic signing for `de.roromusic.LyricLab`, retains the iOS 17 minimum and has no configured `DEVELOPMENT_TEAM` or provisioning profile. Only unactivated deployment examples (`deployment/private-beta/Caddyfile.example` and `staging.env.example`) exist, with an invalid placeholder domain; they are preparation, not a verified endpoint.

A physical phone still needs an administrator-approved reachable HTTPS endpoint with a trusted certificate, appropriate API configuration, an Xcode signing team and an attached/enabled device. Enter the explicit HTTPS address in the existing sign-in/settings UI; never put backend/provider secrets in the bundle, use a TLS/ATS bypass or expose the former anonymous preview. The phone’s localhost is the phone. Simulator and Catalyst results remain separate from physical-device acceptance.

Smallest remaining physical-device procedure:

1. An administrator approves/provisions the reachable HTTPS origin and trusted certificate, configures the private-beta API for that origin and verifies unauthenticated access is denied. Keep the internal API/model loopback-bound. The deployment examples are not activated automatically.
2. Connect/trust the iPhone, enable Developer Mode as required, select the signing team and the actual phone in Xcode, then build/run the existing LyricLab scheme. Keep iOS 17, system trust checks and the existing ATS policy.
3. Enter the explicit HTTPS API URL and sign in with the same provisioned account used by web. Ask for Eb minor and 6 bars of 3/4 at 108 quarter-note BPM, then compare both calculation cards and stored source/evidence metadata after reopening from the Account list.
4. Ask an official live-source question, expand its source, open the supporting HTTPS page, then terminate/relaunch and reconnect to verify Keychain-backed sign-in and the same owned conversation.
5. Start a constrained lyric request, Stop during buffering, and verify the backend message/accepted-turn count has not increased. Check that the retained draft and earlier evidence remain usable.
6. Test expiry/revocation in a controlled beta test account, confirm sign-in replaces private content, and test explicit logout during generation. Sign in as a distinct second test account; no first-account conversation may appear in the listing or restore from an old SID hint. Backend foreign GET/DELETE/chat/replay tests remain separate from this UI observation.
7. Record device/OS/build/runtime, portrait/landscape, light/dark, software keyboard, source/calculation disclosure and VoiceOver reading/focus order. Identify the actual larger Dynamic Type category and verify scrolling keeps sign-in, composer, Send/Stop and source links reachable. Restore selected appearance/text settings afterwards.

## Historical web visual parity and live-source workflow (implemented 8 October, UI verified 9 October 2026)

The native SwiftUI choice is retained. This revision matches the actual web reference with unchanged RORO assets, bundled Inter/Unbounded fonts, cyan accents and teal/pink dark-background glows, aligned message bubbles, the two-row composer and Copilot/Studio/Upload/Settings navigation. Light/dark selection uses the existing preference suite; synthetic previews keep theme and conversation state separate from personal defaults. Near-black `#061318` ink on default cyan is shared with web for improved contrast (7.93:1), without claiming a full accessibility audit. Typography scales with Dynamic Type, source text wraps, actions have 44-point touch targets, and the composer respects the safe area/keyboard. Portrait and landscape are declared. Studio/Upload explain their web-only availability rather than simulating unsupported features. See [tokens and design rationale](../design/DESIGN.md).

Native source cards preserve the shared API's optional licence/provenance, search provider, source kind, supporting page excerpt, page status, search excerpt, publication/modification/event/check dates and provenance. Search excerpts are visibly distinguished from supporting page evidence. Source links open only credential-free HTTPS and reject unsafe schemes and literal internal-network destinations; backend DNS/redirect protections still govern fetching. Source metadata and calculations restore from server history unchanged. A `retrieving` stage displays “Finding and checking sources…”. Each user dispatch supplies one stable `client_turn_id` UUID to the shared API; repeating that key/payload can restore an accepted result through backend idempotency. No automatic resend or explicit Retry control is added; a new Send is a new intentional turn. Legacy payloads with absent new fields remain compatible.

For the historical 8–9 October anonymous UI checks, `--preview-session live-native-<label>` or `live-ui-<label>` kept personal preferences untouched while both clients inspected the same labelled local synthetic session. That historical workflow did not prove authenticated account synchronization. The current private-beta flow resolves both clients to the same authenticated server user, lists only owned conversations and verifies ownership when restoring every preview/session hint. The API remains private and loopback-bound. A physical phone still requires a reachable authenticated HTTPS service plus signing; no global ATS exception, provider key in the app or guessed production endpoint is introduced.

The Simulator and Catalyst build logs and actual typed-client fixtures are saved under `backend/evaluation/live-*.txt`. Fixture/build success is separate from actual visible source opening, reopening, Stop and keyboard/orientation evidence, which the dated live-retrieval report records after UI verification. Apple primary API availability was checked before implementation and saved in [compatibility evidence](../backend/evaluation/live-apple-api-compatibility-2026-10-08.json); the existing minimum remains iOS 17. Fonts remain unmodified under SIL OFL 1.1, with licence notices accessible in Settings and included provenance/hashes in `LyricLab/Fonts`.

After unlock, [9 October actual UI verification](../backend/evaluation/live-ios-ui-2026-10-09.md) uses `live-native-ui-20261009` on the iPhone 18 Pro **Simulator**. It verifies Producer, a dated live Ableton answer, expanded/opened HTTPS source, process-relaunch restoration, Eb minor chord tones and a 10-second duration with two calculation cards, and Stop with no added saved turn. Web refresh displays the same source/evidence. A focused source accessibility hierarchy repair has fresh passing Simulator/Catalyst builds and reachable child controls in the actual tree. The software keyboard is visible with the composer above it; normal Device Hub hardware typing needed a documented keyboard toggle and an actual on-screen editing event. Landscape compact navigation/composer and a readable light state were observed, then portrait/Dark restored. Larger-text/full VoiceOver acceptance remains pending; no physical phone/account sync is claimed.

```bash
xcrun swiftc -parse-as-library ios/LyricLab/Models.swift \
  ios/LyricLab/APIClient.swift ios/Verification/LiveEvidenceCheck.swift \
  -o ios/.verification/live-evidence-check
ios/.verification/live-evidence-check verification/theory-evidence.json

xcrun swiftc -parse-as-library ios/LyricLab/Models.swift \
  ios/LyricLab/APIClient.swift ios/Verification/LiveRestoreCheck.swift \
  -o ios/.verification/live-restore-check
ios/.verification/live-restore-check live-native-<parent-created-label>
```

The second command reads an existing synthetic session twice through the real API; it does not generate, alter personal defaults or establish visible Simulator reopening. New fields, legacy absence and safe link behavior are checked by the first fixture. Stop/preview theme isolation is separately checked with `LiveStoreCheck.swift`; bundled font registration with `FontCheck.swift`.

## Included

- Five music roles, native chat and multiline composition.
- NDJSON incremental answers and preparation/generation/validation/correction/saving progress.
- Stop during buffered generation or correction; rejected, failed and stopped provisional messages disappear. An unsent next draft survives Stop; otherwise the original draft is restored.
- Server history restored at launch, with source links, publisher, publication/check dates and review status in expandable cards.
- Shared typed theory evidence restored with accepted messages: expandable “Verified calculations,” status, authoritative values, assumptions and calculator scope. Music calculations stay in the backend.
- Connection settings, health/provider/runtime identity and a new conversation action. New conversation preserves earlier server sessions.

The first client does not include native audio uploads, voice or browser Studio controls. The original client had no account; the current authentication foundation is described above. Physical-device signing, App Store distribution and a public backend remain unconfigured.

## API connection

Start the existing backend and model using [REQUIREMENTS](../REQUIREMENTS.md). The Simulator reaches `http://localhost:8000` on this Mac. The current app stores endpoint/appearance and nonsecret account-scoped references in UserDefaults, while bearer credentials use Keychain; conversations, source metadata and typed evidence remain in the existing server database. Both clients use the same [API contract](../backend/API_CONTRACT.md), acceptance and persistence policy. Legacy absent evidence is safe; Swift preserves nested snake_case JSON keys and does not recalculate values.

For isolated synthetic verification, launch with `--preview-session grounding-native-<label>` or `grounding-ui-<label>`. Those prefixes use a separate UserDefaults suite and retain the supplied session after reopening. Synthetic preferences/Keychain remain separate from personal preferences. Current launches require authentication, and session hints restore only when the server confirms ownership.

HTTP is restricted to loopback; remote endpoints require HTTPS. A physical iPhone's localhost is the phone itself. A phone therefore needs a separately configured reachable HTTPS backend and appropriate ownership/security controls; this task leaves the API bound to `127.0.0.1`.

Networking uses Foundation [URLSession](https://developer.apple.com/documentation/foundation/urlsession), including explicit cancellation of the bytes transport. ATS allows local networking and a localhost exception, with no global insecure-transport exception. See Apple's [local networking policy](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking).

In Xcode 27 the simulated screen is displayed by [Device Hub](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices). The iOS runtime was downloaded using Apple's `xcodebuild -downloadPlatform iOS -architectureVariant arm64`.

## Physical-device verification prerequisites

A physical iPhone is **unverified**. Authentication and native bearer/Keychain transport are now implemented; a trusted reachable HTTPS environment and signing/device access are still required before a phone workflow can be verified. Keep the development API bound to loopback until that configuration is explicitly approved.

Once those prerequisites exist: select an Apple signing team and attached iPhone in Xcode; keep the iOS 17 minimum and existing bundle configuration; set the explicit trusted HTTPS API in Settings; sign in through the implemented token flow; select a role; send a live-evidence music question; open its supporting HTTPS page; terminate/relaunch and compare the stored answer, full source metadata and calculations; then stop a new reply and confirm no partial turn was saved. Test keyboard, rotation, larger Dynamic Type and VoiceOver on the device. Signing/account setup, secure connectivity and that actual procedure were not completed here. No developer membership purchase, public exposure, TestFlight or App Store publication is part of this task.

## Reproduce builds

From the project root:

```bash
xcodebuild -project ios/LyricLab.xcodeproj -scheme LyricLab \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath ios/.build CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- build

xcodebuild -project ios/LyricLab.xcodeproj -scheme LyricLab \
  -destination 'generic/platform=macOS,variant=Mac Catalyst' \
  -derivedDataPath ios/.build CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- build
```

Simulator builds require no Apple Developer account, but authentication verification requires standard ad-hoc signing. Do not use `CODE_SIGNING_ALLOWED=NO`: the older anonymous prototype could compile/run that way, but the actual beta sign-in encountered a Keychain storage error and revoked the just-issued credential. That failure is retained. Xcode’s normal Simulator signing injects its simulated `application-identifier` (`FAKETEAMID.de.roromusic.LyricLab`) and signs the app/dylibs; this is Xcode-generated Simulator identity, not a physical signing team. The signed recovery build is recorded in `backend/evaluation/private-beta-ios-keychain-build-2026-10-09.txt`; actual sign-in/relaunch evidence is separate. The signed Catalyst build (`private-beta-catalyst-keychain-build-2026-10-09.txt`) passes compilation/signature checks, but its no-Team ad-hoc entitlements do not include `com.apple.application-identifier`; Data Protection Keychain runtime there remains unverified and may require proper Team provisioning. No simulated identity is reused to impersonate a Catalyst/physical signing team. Keychain protection remains WhenUnlockedThisDeviceOnly/non-synchronizable and TLS/ATS is unchanged. Safe diagnostic logging records only the fixed Keychain operation and numeric OS status, never identities, endpoints, tokens or query dictionaries. See Apple’s [default Keychain access-group/signing explanation](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps). Selecting a signing team for a physical device is a separate setup step. Generated build products and personal Xcode state are ignored.

## Verification

Both builds succeeded. The earlier actual iPhone 18 Pro Simulator connected to MLX through the API, displayed the TR-808 answer and its source card, restored both after process relaunch, and stopped a buffered lyric request with no added stored messages. The equivalent Mac Catalyst UI and real Swift transport were checked. Historical evidence remains in [8 October handoff report](../backend/evaluation/test-results-2026-10-08.md), [iPhone readback](../backend/evaluation/ios-iphone-verification-2026-10-07.json) and [screenshot](../backend/evaluation/ios-iphone-source-2026-10-07.png).

Fresh 8 October evidence verification on the **Simulator** reopened `grounding-native-verified-20261008` after process termination/relaunch. It restored the accepted combined answer and expanded three successful calculations: Bb minor = Bb/Db/F, F# major = F#/A#/C#, and 32 bars of 4/4 at 120 quarter-note BPM = 128 quarter-note equivalents/64 seconds. Backend assumptions/scope remained visible. [Actual UI observations](../backend/evaluation/grounding-native-ui-2026-10-08.json), [reopened screenshot](../backend/evaluation/grounding-native-reopened-2026-10-08.png) and [real native transport readback](../backend/evaluation/grounding-native-transport-2026-10-08.json) distinguish visible reopening from independent Codable/APIClient reads. The stored answer/evidence/source lists agreed across clients. These replies/UI proofs used `base-grounding-accepted-20261008` / `5af29d8d5e992483`; later backend-only validator changes have separate captures. No physical iPhone was verified.

After the final backend parser repair, [actual native APIClient readback](../backend/evaluation/grounding-native-transport-handoff-2026-10-08.json) under `base-grounding-handoff-20261008` / `0ba6711c0eb64a15` still restores the original saved answer and all evidence identically. It does not regenerate or relabel the earlier Simulator UI proof. The actual web client separately restored an accepted KB1 source and three calculations under this current runtime; [web source proof](../backend/evaluation/grounding-web-sources-ui-2026-10-08.json).

The real API transport check can be repeated while the local service runs:

```bash
mkdir -p ios/.verification
xcrun swiftc -parse-as-library ios/LyricLab/Models.swift \
  ios/LyricLab/APIClient.swift ios/Verification/IntegrationCheck.swift \
  -o ios/.verification/integration-check
ios/.verification/integration-check
```

It creates synthetic evaluation sessions and verifies source readback and transport cancellation. It is distinct from a visible iPhone UI check. The small StoreCheck fixture checks draft restoration and provisional-message removal without a model request. At the 8 October handoff, Xcode remained open on this project and reported LyricLab running on iPhone 18 Pro; the build and native UI evidence retain their original 7 October date.

## Shared notation display (8 October)

`Notation.swift` formats supported assistant/source markup as plain Unicode and keeps user/stored text literal. No HTML execution or math evaluation. Unsupported/malformed/partial expressions remain raw; ASCII note names remain intact. React and Swift share 42 golden cases covering IPA, arithmetic, currency, code, URLs, escapes and filenames. Final Simulator/Catalyst builds passed. The new formatter was fixture/build checked; the earlier native UI proofs remain separate, and the user's running conversation was not replaced.

```bash
mkdir -p ios/.verification
xcrun swiftc -parse-as-library ios/LyricLab/Notation.swift \
  ios/Verification/NotationCheck.swift -o ios/.verification/notation-check
ios/.verification/notation-check verification/notation.json
```

See [earlier craft report](../backend/evaluation/craft-quality-2026-10-08.md). Dictionary evidence remains on the backend; licence/source attribution appears in existing source cards.

## Shared theory evidence (8 October)

`verification/theory-evidence.json` is shared with the web client. It covers success/unsupported/clarification statuses, fallback quality, nested JSON values and exact key preservation, restored content/evidence equality, and legacy absent fields. The actual StoreCheck fixture also verifies isolated preview preferences and that Stop retains accepted evidence/source cards. These checks and final Simulator/Catalyst builds passed; mocked state checks do not establish model correctness.

```bash
mkdir -p ios/.verification
xcrun swiftc -parse-as-library ios/LyricLab/Models.swift \
  ios/LyricLab/APIClient.swift ios/Verification/TheoryEvidenceCheck.swift \
  -o ios/.verification/theory-evidence-check
ios/.verification/theory-evidence-check verification/theory-evidence.json
```

Read an existing synthetic combined-answer session through the real API without generating or replacing personal defaults:

```bash
xcrun swiftc -parse-as-library ios/LyricLab/Models.swift \
  ios/LyricLab/APIClient.swift ios/Verification/TheoryRestoreCheck.swift \
  -o ios/.verification/theory-restore-check
ios/.verification/theory-restore-check grounding-native-verified-20261008
```

The current [grounding report](../backend/evaluation/grounding-quality-2026-10-08.md) records buffering/correction costs and surviving semantic weaknesses. [Private-beta dependencies](../backend/NEXT_STAGES.md) include ownership, secure physical-device connectivity, token storage, API compatibility and capacity; audio/voice background jobs remain later work.

## Current packaging and verification boundary

The font/licence folder is named `Fonts`. A root folder named `Resources` caused Foundation Bundle to ignore the iOS Info.plist and Simulator installation to fail with “Missing bundle ID” despite successful compilation. The final Simulator/Catalyst builds use Fonts; Bundle identifies de.roromusic.LyricLab, Simulator install/launch succeeds and actual font registration passes. Keep licence lookup and UIAppFonts paths aligned with that folder.

[Real current Swift transport](../backend/evaluation/live-native-real-transport-2026-10-08.json) generated a page-supported Ableton announcement, replayed the same UUID without duplicate turns, restored citations/calculations and cancelled a new reply with four saved messages unchanged. This is dated macOS transport proof. The separate [9 October UI report](../backend/evaluation/live-ios-ui-2026-10-09.md), [readback](../backend/evaluation/live-ui-readback-2026-10-09.json) and [native calculation image](../backend/evaluation/live-native-calculations-2026-10-09.png) establish actual Simulator source/calculation/restoration/Stop and keyboard-safe-area observations after unlock. Physical-phone verification and remaining layout/accessibility checks remain separate.

The final [reopened native source image](../backend/evaluation/live-native-reopened-2026-10-09.png) shows the dated source/provider/page evidence and empty Producer composer after the last process relaunch. Four accepted messages and both calculations remained intact; no cancelled lyric prompt restored. Portrait/Dark and keyboard controls were restored after landscape/light/input checks. A captured larger-text control attempt did not verify the actual Dynamic Type category; full larger-text and VoiceOver acceptance remain pending. [Final source/product/screenshot fingerprints](../backend/evaluation/live-client-provenance-2026-10-09.json) retain the exact rebuilt debug products.
