// Google Analytics 4 — free. Gives sessions, source/medium split and any
// conversion events you define (signup, listing_created, deal_completed).
import { accessToken, daysAgo } from './google-auth.js';
import { putMetric } from '../db.js';

export async function sync(cfg) {
  const token = await accessToken(cfg);
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${cfg.propertyId}:runReport`;

  async function run(body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await res.json();
    if (!res.ok) throw new Error(`GA4 ${res.status}: ${json.error?.message || 'unknown'}`);
    return json.rows || [];
  }

  const range = [{ startDate: daysAgo(90), endDate: 'today' }];

  const daily = await run({
    dateRanges: range,
    dimensions: [{ name: 'date' }],
    metrics: [{ name: 'sessions' }, { name: 'activeUsers' }, { name: 'conversions' }],
    limit: 500
  });

  for (const row of daily) {
    const raw = row.dimensionValues[0].value; // YYYYMMDD
    const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    putMetric(date, 'ga4', 'sessions', Number(row.metricValues[0].value));
    putMetric(date, 'ga4', 'users', Number(row.metricValues[1].value));
    putMetric(date, 'ga4', 'conversions', Number(row.metricValues[2].value));
  }

  // Channel split — tells you which of the plan's channels is actually working.
  const channels = await run({
    dateRanges: [{ startDate: daysAgo(30), endDate: 'today' }],
    dimensions: [{ name: 'sessionDefaultChannelGroup' }],
    metrics: [{ name: 'sessions' }],
    limit: 25
  });

  const today = new Date().toISOString().slice(0, 10);
  for (const row of channels) {
    putMetric(today, 'ga4', 'sessions_by_channel',
      Number(row.metricValues[0].value), row.dimensionValues[0].value);
  }

  return `${daily.length} days, ${channels.length} channels`;
}
