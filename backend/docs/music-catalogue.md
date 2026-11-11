# Source-backed artist album lists

Album/discography requests use a bounded public MusicBrainz catalogue lookup.
Only an explicit artist name, or a conservative referent from this user's
recent artist introduction, becomes an outbound query. Raw conversation
history, private lyrics, code and reference material are not sent.

The client verifies artist identity, reads release-group pages and retains the
API count, checked time, source URL and pagination/display coverage. Studio
albums are separated from compilation/live/mixtape categories; unqualified
albums do not silently mean studio albums. Unfinished pagination and display
limits are labelled incomplete. A checked catalogue is not proof that every
release in existence is recorded. Upcoming releases are identified separately.
Provider failures produce an honest limitation rather than guessed names.

The fixed HTTPS API host, byte/page/time budgets and one-call-per-second process
limiter are intentional. Temporary HTTP 429/502/503/504 failures get one retry
per API read, within the same twelve-second lookup deadline. Short provider
retry hints are respected; hints above two seconds decline retry. Every
dispatch retains the process rate limit. Failure logs contain only exception
classification and HTTP status, never artist queries or conversation text.

Cache keys preserve artist punctuation/accents and original check times. Only
completed catalogues are cached, for ten minutes. Studio-album and all-album
answers reuse the same raw Album release groups; complete discographies use a
separate cache entry. Rendering still applies the requested category filter.
No new dependency, model change or database migration is required.

## Deployment boundary

This implementation is enabled for local development. Production access remains
disabled unless an operator independently confirms suitable MusicBrainz service
rights and sets `RORODJ_MUSICBRAINZ_RIGHTS_CONFIRMED=true`. This change does not
confirm those rights or enable a public deployment. Before production use,
configure application identification/contact information and coordinate the
provider's rate budget across replicas; the current limiter is process-local.

Primary API documentation, including identification, rate limits, commercial
service access, release-group types and website-default status filtering:
https://musicbrainz.org/doc/MusicBrainz_API

The website, embedded and standalone clients render a restricted inert text
formatting subset. HTML, executable links and code punctuation remain text.
