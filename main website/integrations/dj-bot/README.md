# DJ bot in Lyric Lab

This is a maintained integration of the existing `../../frontend` client. It keeps its
React 18 audio/3D tools separate from the website's React 19 components and CSS.
The standalone client keeps its independent authentication. API/evidence contracts and
database mappings are additive; model and generation settings are unchanged.

From `main website`, run `node scripts/build-dj-integration.mjs` to rebuild the
bundled files in `public/lyric-dj`. The script preserves this integration's
website-auth source and uses the original frontend's installed dependencies.
Do not overwrite this source from the standalone client: its login flow is
different. Run `npm run test:auth`, `npm run test:audio` and `npm run lint` in
this directory before rebuilding.

The website serves the bundle at `/lyrics` and relays requests through
`/api/dj-bot` to the existing API at `127.0.0.1:8000`. The bridge is restricted to
localhost, verifies the website's session and CSRF before forwarding requests,
and preserves streaming. Website sign-up, sign-in, password recovery and
account settings are the only authentication flows in this integration.
No independent DJ credential or cookie is used here. Existing standalone DJ
accounts remain intact; matching names or email addresses do not link them.

Website sign-out clears private UI and aborts active requests. Cookie rotation
is checked before every private request and while the workspace is open;
website auth events, focus/visibility and periodic server checks handle session
changes. The server remains authoritative for ownership and revocation.

Both panels stay mounted when switching between DJ Copilot and Find beats.
Next's self-hosted font faces and files are snapshotted in the integration
bundle, so it uses the same fonts without importing the website's global CSS.
Keep the website running when refreshing this font snapshot; an existing
snapshot can be reused when rebuilding with the website stopped. The child bundle has a same-origin microphone/camera policy, but the parent
website currently denies both, so embedded recording remains blocked. File upload
and playback work; changing recording policy requires a focused follow-up.
