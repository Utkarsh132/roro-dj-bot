import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(join(DATA_DIR, 'cockpit.db'));

db.exec(`
  PRAGMA journal_mode = WAL;

  -- One row per (date, source, metric, dimension). Everything funnels through here
  -- so a new connector never needs a schema change.
  CREATE TABLE IF NOT EXISTS metrics (
    date       TEXT NOT NULL,          -- YYYY-MM-DD
    source     TEXT NOT NULL,          -- searchconsole | ga4 | funnel | social | ads
    metric     TEXT NOT NULL,          -- clicks | impressions | position | producers | deals ...
    dimension  TEXT NOT NULL DEFAULT '',
    value      REAL NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (date, source, metric, dimension)
  );

  CREATE INDEX IF NOT EXISTS idx_metrics_lookup ON metrics(source, metric, date);

  -- Search queries, kept separately: we care about rank movement per query,
  -- which is a different shape from a daily total.
  CREATE TABLE IF NOT EXISTS queries (
    date        TEXT NOT NULL,
    query       TEXT NOT NULL,
    clicks      REAL NOT NULL DEFAULT 0,
    impressions REAL NOT NULL DEFAULT 0,
    position    REAL NOT NULL DEFAULT 0,
    ctr         REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (date, query)
  );

  -- Alerts raised by the rules engine. Kept so we can show "new since last run".
  CREATE TABLE IF NOT EXISTS alerts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    level      TEXT NOT NULL,          -- good | warning | serious | critical
    rule       TEXT NOT NULL,
    message    TEXT NOT NULL,
    acked      INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS sync_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ran_at     TEXT NOT NULL,
    source     TEXT NOT NULL,
    status     TEXT NOT NULL,
    detail     TEXT NOT NULL DEFAULT ''
  );
`);

const upsertMetric = db.prepare(`
  INSERT INTO metrics (date, source, metric, dimension, value, updated_at)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(date, source, metric, dimension)
  DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);

export function putMetric(date, source, metric, value, dimension = '') {
  upsertMetric.run(date, source, metric, dimension, Number(value), new Date().toISOString());
}

const upsertQuery = db.prepare(`
  INSERT INTO queries (date, query, clicks, impressions, position, ctr)
  VALUES (?, ?, ?, ?, ?, ?)
  ON CONFLICT(date, query) DO UPDATE SET
    clicks = excluded.clicks, impressions = excluded.impressions,
    position = excluded.position, ctr = excluded.ctr
`);

export function putQuery(date, q) {
  upsertQuery.run(date, q.query, q.clicks || 0, q.impressions || 0, q.position || 0, q.ctr || 0);
}

export function series(source, metric, days = 90) {
  return db.prepare(`
    SELECT date, SUM(value) AS value FROM metrics
    WHERE source = ? AND metric = ? AND date >= date('now', ?)
    GROUP BY date ORDER BY date
  `).all(source, metric, `-${days} days`);
}

export function total(source, metric, days = 7) {
  const r = db.prepare(`
    SELECT COALESCE(SUM(value), 0) AS v FROM metrics
    WHERE source = ? AND metric = ? AND date >= date('now', ?)
  `).get(source, metric, `-${days} days`);
  return r ? r.v : 0;
}

export function latest(source, metric) {
  const r = db.prepare(`
    SELECT value, date FROM metrics
    WHERE source = ? AND metric = ? ORDER BY date DESC LIMIT 1
  `).get(source, metric);
  return r || { value: 0, date: null };
}

export function addAlert(level, rule, message) {
  // Don't re-raise an identical unacked alert — the rules engine runs on a cron
  // and would otherwise produce one row per run.
  const dupe = db.prepare(
    `SELECT id FROM alerts WHERE rule = ? AND message = ? AND acked = 0`
  ).get(rule, message);
  if (dupe) return false;
  db.prepare(
    `INSERT INTO alerts (created_at, level, rule, message) VALUES (?, ?, ?, ?)`
  ).run(new Date().toISOString(), level, rule, message);
  return true;
}

export function openAlerts() {
  return db.prepare(
    `SELECT * FROM alerts WHERE acked = 0 ORDER BY
       CASE level WHEN 'critical' THEN 0 WHEN 'serious' THEN 1
                  WHEN 'warning' THEN 2 ELSE 3 END, created_at DESC`
  ).all();
}

export function logSync(source, status, detail = '') {
  db.prepare(
    `INSERT INTO sync_log (ran_at, source, status, detail) VALUES (?, ?, ?, ?)`
  ).run(new Date().toISOString(), source, status, String(detail).slice(0, 500));
}

export function lastSyncs() {
  return db.prepare(`
    SELECT source, MAX(ran_at) AS ran_at, status, detail FROM sync_log
    GROUP BY source ORDER BY source
  `).all();
}
