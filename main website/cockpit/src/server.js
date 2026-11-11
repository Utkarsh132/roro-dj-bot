import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, series, total, latest, openAlerts, lastSyncs, putMetric } from './db.js';
import { config, configExists, configPath } from './config.js';
import { syncAll } from './sync.js';
import { campaignWeek } from './rules.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'public');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
               '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function snapshot() {
  const week = campaignWeek();

  const funnel = {
    producersVerified:  latest('funnel', 'producers_verified').value,
    producersActive30d: latest('funnel', 'producers_active_30d').value,
    listingsActive:     latest('funnel', 'listings_active').value,
    recruited7d:        total('funnel', 'producers_recruited', 7),
    recruited30d:       total('funnel', 'producers_recruited', 30),
    deals7d:            total('funnel', 'deals_total', 7),
    dealsUnsub7d:       total('funnel', 'deals_unsubsidised', 7),
    dealsTotal:         total('funnel', 'deals_total', 3650),
    dmConversations7d:  total('funnel', 'dm_conversations', 7),
    newsletter:         total('funnel', 'newsletter_signups', 3650)
  };

  const seo = {
    clicks7d:      total('searchconsole', 'clicks', 7),
    clicksPrev7d:  total('searchconsole', 'clicks', 14) - total('searchconsole', 'clicks', 7),
    impressions7d: total('searchconsole', 'impressions', 7),
    position:      latest('searchconsole', 'position').value
  };

  const paid = {
    spend30d:       total('ads', 'spend', 30),
    clicks30d:      total('ads', 'clicks', 30),
    conversions30d: total('ads', 'conversions', 30),
    enabled: config.connectors.googleads.enabled || config.connectors.meta.enabled
  };

  return {
    week,
    generatedAt: new Date().toISOString(),
    configExists,
    funnel,
    seo,
    paid,
    targets: config.targets,
    charts: {
      seoClicks:    series('searchconsole', 'clicks', 90),
      seoImpr:      series('searchconsole', 'impressions', 90),
      sessions:     series('ga4', 'sessions', 90),
      recruited:    series('funnel', 'producers_recruited', 90),
      deals:        series('funnel', 'deals_total', 90),
      dealsUnsub:   series('funnel', 'deals_unsubsidised', 90),
      savesShares:  series('social', 'saves_shares', 90)
    },
    channels: db.prepare(`
      SELECT dimension AS name, value FROM metrics
      WHERE source='ga4' AND metric='sessions_by_channel'
        AND date=(SELECT MAX(date) FROM metrics WHERE metric='sessions_by_channel')
      ORDER BY value DESC
    `).all(),
    queries: db.prepare(`
      SELECT query, clicks, impressions, position, ctr FROM queries
      WHERE date=(SELECT MAX(date) FROM queries)
      ORDER BY impressions DESC LIMIT 25
    `).all(),
    alerts: openAlerts(),
    syncs: lastSyncs()
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${config.port}`);
  const send = (code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    if (Buffer.isBuffer(body) || typeof body === 'string') return res.end(body);
    res.end(JSON.stringify(body));
  };

  try {
    if (url.pathname === '/api/snapshot') return send(200, snapshot());

    if (url.pathname === '/api/sync' && req.method === 'POST') {
      const result = await syncAll();
      return send(200, result);
    }

    // Manual entry for the numbers no API can give you: producers recruited,
    // deals closed, DM conversations. These are the ones that actually matter.
    if (url.pathname === '/api/metric' && req.method === 'POST') {
      const body = await new Promise(resolve => {
        let d = ''; req.on('data', c => d += c); req.on('end', () => resolve(d));
      });
      const { date, source, metric, value, dimension } = JSON.parse(body || '{}');
      if (!date || !source || !metric || value === undefined) {
        return send(400, { error: 'date, source, metric and value are required' });
      }
      putMetric(date, source, metric, value, dimension || '');
      return send(200, { ok: true });
    }

    if (url.pathname === '/api/alert/ack' && req.method === 'POST') {
      const body = await new Promise(resolve => {
        let d = ''; req.on('data', c => d += c); req.on('end', () => resolve(d));
      });
      const { id } = JSON.parse(body || '{}');
      db.prepare('UPDATE alerts SET acked = 1 WHERE id = ?').run(id);
      return send(200, { ok: true });
    }

    // Static files
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (file.includes('..')) return send(403, { error: 'forbidden' });
    const content = await readFile(join(PUBLIC, file));
    return send(200, content, MIME[extname(file)] || 'application/octet-stream');

  } catch (err) {
    if (err.code === 'ENOENT') return send(404, { error: 'not found' });
    console.error(err);
    return send(500, { error: err.message });
  }
});

server.listen(config.port, '127.0.0.1', () => {
  console.log(`\n  RORO Cockpit  →  http://localhost:${config.port}\n`);
  if (!configExists) {
    console.log(`  No config.json yet — copy config.example.json to ${configPath}`);
    console.log(`  to connect Search Console and GA4. Demo data works without it.\n`);
  }
});
