# Run the downloaded RORO website

Double-click **start-local.command**, then open **http://localhost:3000**. The launcher opens Docker Desktop if needed. Keep its Terminal window open while using the website. Press **Control-C** to stop the website and background worker.

Double-click **stop-local.command** to stop the website, worker, local database, and Redis. Your saved data remains available for the next start.

This folder contains the website downloaded from the DigitalOcean server on **11 October 2026**, using its `roro-build-20260926-0207` source snapshot. Its package, Next.js configuration, and database schema match the running `roro-app:20260926-0207` image. It includes the updated events, publishing, and lyric lab pages, the live database export, and uploaded media.

The local database is separate, on port **55434**; local Redis uses **56380**. The launcher restores `backups/live-database.dump` only when the local database is completely empty, then applies pending migrations. It never seeds demo data or replaces an existing local database. Existing accounts retain their passwords; sign in again locally.

The local configuration uses newly generated signing secrets, local media in `.storage`, simulated payments, and a file mailbox in `.mail`. It connects to the separate local database and Redis. The optional lyric assistant and YouTube search panels are disabled until you configure your own API access; the lyric lab's built-in analysis and catalogue matching work locally.

Node.js **24** is recommended, and Docker Desktop must be installed. Audio upload processing also needs **ffmpeg** and **ffprobe**. The launcher installs dependencies from the lockfile if they are missing or outdated. If port 3000 is occupied by another app, stop that app before launching this website.

Downloaded source, database, media, metadata, and the transfer receipt are preserved in `backups`. Original server configuration is stored privately in `backups/server-original-config`; it is not used to run the local website. Keep these backups private because they contain server configuration and website account data.

Worker messages are in `.local/worker.log`. The website writes to the open Terminal window; a website started for verification may instead write to `.local/website.log`.

Local verification passed for nine URLs and uploaded avatars. The restored database contains 13 accounts, 84 media records, and 16 applied migrations.

## Native DJ Copilot in Lyric Lab

Open **http://localhost:3000/lyrics**. **DJ Copilot** renders directly in the
website, with Chat, Audio studio, Analyze audio and saved conversations.
**Find beats** opens the website's lyric matching tool. Sign in once with your
RORO website account; Copilot uses that session and the configured access policy.

The copilot uses your local DJ API on port **8000** and its existing model.
Keep the DJ bot backend running while using it. The website launcher starts
the website and its own services; it does not change or restart your DJ model.
If the bot is stopped, the copilot will show a connection error.

The native client lives in `src/components/lyrics/copilot`; its scoped styles
are in `src/components/lyrics/copilot-native.css`. The page inherits the website's
theme and navigation. It uses the existing authenticated `/api/dj-bot` bridge
for streaming chat, owned conversation history and audio measurements.

Run `npm run test:copilot` to exercise authentication, accepted chat responses,
audio evidence and safe text rendering against the native client modules.
The older standalone bundle remains in `integrations/dj-bot` and `public/lyric-dj`;
rebuilding that bundle does not update the native Lyric Lab components.
