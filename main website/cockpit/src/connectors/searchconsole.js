// Google Search Console — free, and the single most valuable data source for
// RORO, because the whole SEO wedge (GEMA / tax / licence queries) lives here.
import { accessToken, daysAgo } from './google-auth.js';
import { putMetric, putQuery } from '../db.js';

const API = 'https://searchconsole.googleapis.com/webmasters/v3/sites';

async function query(cfg, token, body) {
  const url = `${API}/${encodeURIComponent(cfg.siteUrl)}/searchAnalytics/query`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(`Search Console ${res.status}: ${json.error?.message || 'unknown'}`);
  }
  return json.rows || [];
}

export async function sync(cfg) {
  const token = await accessToken(cfg);
  // Search Console data lags ~2 days; starting at -3 avoids importing empty days.
  const startDate = daysAgo(90);
  const endDate = daysAgo(3);

  const byDate = await query(cfg, token, {
    startDate, endDate, dimensions: ['date'], rowLimit: 500
  });

  for (const row of byDate) {
    const date = row.keys[0];
    putMetric(date, 'searchconsole', 'clicks', row.clicks);
    putMetric(date, 'searchconsole', 'impressions', row.impressions);
    putMetric(date, 'searchconsole', 'position', row.position);
    putMetric(date, 'searchconsole', 'ctr', row.ctr);
  }

  const byQuery = await query(cfg, token, {
    startDate: daysAgo(30), endDate, dimensions: ['query'], rowLimit: 250
  });

  for (const row of byQuery) {
    putQuery(endDate, {
      query: row.keys[0],
      clicks: row.clicks,
      impressions: row.impressions,
      position: row.position,
      ctr: row.ctr
    });
  }

  return `${byDate.length} days, ${byQuery.length} queries`;
}
