// Paid advertising: Google Ads + Meta.
//
// Deliberately disabled by default. At RORO's current budget, SEM is a
// demand-capture channel with no demand to capture — nobody searches for a
// German beat marketplace because the category has no local name yet. Turning
// this on before there is meaningful spend produces a dashboard full of zeros
// that makes the cockpit look broken.
//
// Switch it on in config.json when monthly ad spend is worth measuring
// (rule of thumb: €300+/month sustained). The shape below matches what the
// dashboard already renders, so nothing else needs to change.

import { accessToken, daysAgo } from './google-auth.js';
import { putMetric } from '../db.js';

export async function syncGoogleAds(cfg) {
  const token = await accessToken(cfg);
  const res = await fetch(
    `https://googleads.googleapis.com/v18/customers/${cfg.customerId}/googleAds:searchStream`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'developer-token': cfg.developerToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        query: `
          SELECT segments.date, metrics.impressions, metrics.clicks,
                 metrics.cost_micros, metrics.conversions
          FROM campaign
          WHERE segments.date DURING LAST_30_DAYS
        `
      })
    }
  );

  const json = await res.json();
  if (!res.ok) throw new Error(`Google Ads ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);

  const rows = (Array.isArray(json) ? json : [json]).flatMap(b => b.results || []);
  for (const r of rows) {
    const date = r.segments.date;
    putMetric(date, 'ads', 'impressions', Number(r.metrics.impressions || 0), 'google');
    putMetric(date, 'ads', 'clicks', Number(r.metrics.clicks || 0), 'google');
    putMetric(date, 'ads', 'spend', Number(r.metrics.costMicros || 0) / 1e6, 'google');
    putMetric(date, 'ads', 'conversions', Number(r.metrics.conversions || 0), 'google');
  }
  return `${rows.length} rows`;
}

export async function syncMeta(cfg) {
  const params = new URLSearchParams({
    access_token: cfg.accessToken,
    time_increment: '1',
    fields: 'date_start,impressions,clicks,spend,actions',
    time_range: JSON.stringify({ since: daysAgo(30), until: daysAgo(0) })
  });

  const res = await fetch(
    `https://graph.facebook.com/v21.0/act_${cfg.adAccountId}/insights?${params}`
  );
  const json = await res.json();
  if (!res.ok) throw new Error(`Meta ${res.status}: ${json.error?.message || 'unknown'}`);

  for (const r of json.data || []) {
    const date = r.date_start;
    putMetric(date, 'ads', 'impressions', Number(r.impressions || 0), 'meta');
    putMetric(date, 'ads', 'clicks', Number(r.clicks || 0), 'meta');
    putMetric(date, 'ads', 'spend', Number(r.spend || 0), 'meta');
    const leads = (r.actions || []).find(a => a.action_type === 'lead');
    putMetric(date, 'ads', 'conversions', Number(leads?.value || 0), 'meta');
  }
  return `${(json.data || []).length} rows`;
}
