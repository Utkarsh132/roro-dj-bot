# Restore the local checkpoint safely

Utkarsh keeps the recovery folder off Git in same-Mac private storage. Request its location from Utkarsh. A tag identifies source code; the private bundles, database snapshots, media, model files and configuration each need their own copy. There is no verified off-machine backup. Use an encrypted second copy that you can restore before relying on this checkpoint for disk failure.

## Inspect and restore into a new directory

Use a fresh destination beside your other projects. Replace the first path with the private recovery folder path supplied by Utkarsh. Run the first verification script from the collaboration checkout.

```bash
RECOVERY="/absolute/path/to/owner-recovery-folder"
DEST="$HOME/rorodj-restored-20261202"

python3 training-collab/verify_recovery.py "$RECOVERY"
test ! -e "$DEST" || { echo "Choose a new restore directory"; exit 1; }
git -c advice.detachedHead=false clone "$RECOVERY/source-checkpoint-final.bundle" "$DEST"
git -C "$DEST" bundle verify "$RECOVERY/source-checkpoint-final.bundle"
git -C "$DEST" rev-parse HEAD 'refs/tags/local-checkpoint-20261202-pre-collaboration-v2^{commit}'
git -C "$DEST" status --short
```

The two hashes must match [the checkpoint manifest](checkpoint.json). If they differ, stop at this new directory and ask Utkarsh to check the recovery folder. To make changes in this restored checkout, first create a branch, for example `git switch -c codex/utkarsh/recovery-check`. The workspace history bundle and worktree/staging patches are a secondary way to inspect earlier tracked edits. Keep the original patch files. Start with `git apply --stat` and `git apply --check` against the matching historical commit before applying anything.

## Verify the dependencies and local data

- **Code.** Recreate dependencies in new environments from the project's Python runtime constraints, package locks and private package-version records. For the backend, use the recorded Python version with `python3.12 -m venv .venv` in the restored backend, then `.venv/bin/python -m pip install -c runtime-constraints.txt -e '.[dev,audio]'`. For frontend and `main website`, use the recorded Node version, run `npm ci` in each, and regenerate Prisma if required by the local package. Use only a newly assigned synthetic database URL. Run `npm run test:copilot` and `npm test` from the restored website.
- **Copilot SQLite.** Copy `serving/copilot.db` to a new database path. Run `sqlite3 /absolute/path/to/new-copy.db 'PRAGMA quick_check;'` and verify it says `ok`. Test with the new path and a synthetic configuration. Keep the backed-up database read-only during checks.
- **Website Postgres.** Restore `serving/website-local.pgcustom` into a fresh isolated database named `collab_recovery`. Never choose an existing production or preview database. Once your isolated local container is running, verify its name and run the commands below. Inspect table counts from the recovered copy without printing account rows.
- **Storage and bridge configuration.** Review `serving/environments-private.json` against your temporary local ports and freshly issued synthetic secrets. Recreate an isolated local storage root from `serving/website-local-storage`. Review the private TLS material and original launch scripts for reference. Rewrite all original absolute paths before use. Build the served website snapshot or the checkpoint source in the new directory. Use distinct loopback ports for the website, API, database and Redis. Start Redis empty for recovery testing and use fresh test sessions.
- **Gemma and speech.** Use the verified `artifacts/gemma-base` directory and the tokenizer and chat template hashes from the manifest. The baseline uses no adapter. Historical adapters and datasets have their own digests and should remain separate. Kokoro assets are in `artifacts/kokoro-speech`. For an isolated application smoke test, first use test doubles and disposable accounts. A live local bring-up with inference requires a compatible resource window and separate owner review before running beside the existing model.

```bash
CONTAINER="your-new-isolated-postgres-container"
docker exec "$CONTAINER" pg_restore --version
docker exec -i "$CONTAINER" pg_restore --exit-on-error --no-owner --no-acl \
  -U postgres -d collab_recovery < "$RECOVERY/serving/website-local.pgcustom"
docker exec "$CONTAINER" psql -U postgres -d collab_recovery -v ON_ERROR_STOP=1 \
  -c "select count(*) from pg_tables where schemaname = 'public';"
```

The rehearsal restored the source into a new checkout, read a separate copied SQLite database, restored the website SQL dump into a network-disabled throwaway Postgres container, and ran tests with isolated fixture storage. The existing model, website and API kept running. It did not rehearse a host-loss recovery or start a second real inference process.
