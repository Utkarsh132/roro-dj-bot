// Pulls every enabled connector. Safe to run on a cron — each connector is
// isolated, so one bad credential never blocks the others.
import { config } from './config.js';
import { logSync } from './db.js';
import { sync as syncSearchConsole } from './connectors/searchconsole.js';
import { sync as syncGA4 } from './connectors/ga4.js';
import { syncGoogleAds, syncMeta } from './connectors/paid.js';
import { runRules } from './rules.js';

const CONNECTORS = [
  ['searchconsole', syncSearchConsole],
  ['ga4',           syncGA4],
  ['googleads',     syncGoogleAds],
  ['meta',          syncMeta]
];

export async function syncAll() {
  const results = [];

  for (const [name, fn] of CONNECTORS) {
    const cfg = config.connectors[name];
    if (!cfg?.enabled) {
      results.push({ source: name, status: 'skipped', detail: 'disabled in config' });
      continue;
    }
    try {
      const detail = await fn(cfg);
      logSync(name, 'ok', detail);
      results.push({ source: name, status: 'ok', detail });
    } catch (err) {
      logSync(name, 'error', err.message);
      results.push({ source: name, status: 'error', detail: err.message });
    }
  }

  const alerts = runRules();
  return { results, alerts };
}

// Run directly: node src/sync.js
if (import.meta.url === `file://${process.argv[1]}`) {
  const { results, alerts } = await syncAll();
  for (const r of results) {
    const mark = r.status === 'ok' ? '✓' : r.status === 'skipped' ? '–' : '✗';
    console.log(`${mark} ${r.source.padEnd(14)} ${r.detail}`);
  }
  if (alerts.length) {
    console.log(`\n${alerts.length} new alert(s):`);
    for (const a of alerts) console.log(`  [${a.level}] ${a.message}`);
  }
}
