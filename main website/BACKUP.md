# Backups

What is at risk, in order of how badly it hurts to lose it:

| Data | Where it lives | Recoverable without a backup? |
| --- | --- | --- |
| Accounts, tracks, orders, licences, rights records, messages | `pgdata` volume | **No** |
| Uploaded audio and images (`STORAGE_DRIVER=local`) | `media` volume | **No** |
| Uploaded media (`STORAGE_DRIVER=s3`) | object storage | Provider-dependent |
| TLS certificates | `caddy-data` volume | Yes — Caddy re-issues, subject to rate limits |
| Application code | Git | Yes |

The two "No" rows are the reason this file exists. A droplet can be destroyed
by a mistake, a billing lapse or a hardware fault, and everything on it goes at
the same moment — **the server is not a backup**.

## Taking a database backup

```
cd ~/roro
./scripts/ops/backup-db.sh              # writes ./backups/roro-<timestamp>.sql.gz
```

Credentials come from `.env`; nothing is passed on the command line, where it
would be visible in shell history and in `ps` to any other user on the host.
Dumps are written `chmod 600` and pruned after 14 days
(`RETENTION_DAYS=30 ./scripts/ops/backup-db.sh` to change that).

`backups/` is gitignored. Never commit a dump: it contains every user's email
address, password hash and private message.

## Getting it off the server

A dump sitting on the droplet it came from protects against exactly one
failure: someone dropping a table. It protects against nothing else. From your
Mac:

```
mkdir -p ~/roro-backups
rsync -av root@64.226.74.113:roro/backups/ ~/roro-backups/
```

Do this on a schedule you will actually keep. Weekly, pulled to a machine that
is itself backed up, is worth more than a nightly job nobody checks.

## Automating it on the droplet

```
crontab -e
```

```
# 03:15 UTC daily. Output goes to a log rather than to root's mail spool.
15 3 * * * cd /root/roro && ./scripts/ops/backup-db.sh >> /var/log/roro-backup.log 2>&1
```

Check it worked at least once — a cron job that has been failing silently for a
month is the most common way this goes wrong:

```
tail -20 /var/log/roro-backup.log
ls -lh ~/roro/backups/
```

## Restoring

```
cd ~/roro
./scripts/ops/restore-db.sh backups/roro-20260828T031500Z.sql.gz
```

This **destroys the current database** — the dump is taken with `--clean
--if-exists`, so it drops each object before recreating it. The script stops
the app and worker, restores, restarts them and waits for `/api/health`. It
requires typing a confirmation phrase and has no force flag.

Take a fresh dump of the current state before restoring an old one, even when
the current state looks broken. A restore is far easier to regret than to
repeat.

## Verifying a backup

An untested backup is a hypothesis. Test it somewhere that is not production —
on your Mac, against the dev stack:

```
docker compose up -d postgres
gunzip -c ~/roro-backups/roro-<timestamp>.sql.gz \
  | docker compose exec -T -e PGPASSWORD=roro_dev_password postgres \
      psql --username=roro --dbname=roro --set ON_ERROR_STOP=on
```

`ON_ERROR_STOP=on` matters: without it psql prints errors and exits 0, so a
half-restored database looks like a success.

## Media files

`STORAGE_DRIVER=local` keeps uploads in the `media` Docker volume, which
`backup-db.sh` does **not** cover. To snapshot it:

```
docker run --rm \
  -v roro-prod_media:/media:ro \
  -v "$PWD/backups":/out \
  alpine tar czf /out/roro-media-$(date -u +%Y%m%dT%H%M%SZ).tar.gz -C /media .
```

This gets impractical quickly — audio is large, and a tar of every WAV on the
platform is not a sustainable nightly job. It is the main argument for moving
media to object storage (DigitalOcean Spaces, Cloudflare R2), which handles
durability and lets the database dump stay small. See DEPLOYMENT.md, "Moving
media to object storage".

## DigitalOcean snapshots and backups

Two paid options, neither enabled automatically:

- **Droplet backups** — automatic weekly image of the whole droplet, ~20% of
  the droplet price. Restores the entire machine, including data.
- **Snapshots** — manual point-in-time image, billed per GB-month. Worth taking
  by hand before a risky change.

They complement database dumps rather than replacing them: an image restores a
machine, a dump restores a database into a machine that already works. Enable
droplet backups before onboarding real users — losing a stranger's uploads is a
different kind of problem from losing your own test data.

**Verify current pricing in the DigitalOcean dashboard before enabling
anything.** Costs quoted here may be out of date, and this is your billing
account, not mine.
