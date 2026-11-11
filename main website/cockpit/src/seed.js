// Fills the database with plausible demo data so the dashboard is explorable
// before any API is connected.
//
// This is NOT real data. Clear it with `npm run seed -- --clear` before you
// start entering real numbers, or you will be reading fiction.

import { db, putMetric, putQuery } from './db.js';

const args = process.argv.slice(2);

if (args.includes('--clear')) {
  db.exec(`DELETE FROM metrics; DELETE FROM queries; DELETE FROM alerts; DELETE FROM sync_log;`);
  console.log('Cleared all data. The cockpit is now empty and ready for real numbers.');
  process.exit(0);
}

const DAYS = 90;
const day = i => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - (DAYS - 1 - i));
  return d.toISOString().slice(0, 10);
};

// A slow organic ramp — what the SEO wedge actually looks like in month one to
// three. Deliberately unspectacular.
for (let i = 0; i < DAYS; i++) {
  const date = day(i);
  const ramp = i / DAYS;
  const noise = 0.7 + Math.random() * 0.6;

  const impressions = Math.round((8 + ramp * 260) * noise);
  const clicks = Math.round(impressions * (0.02 + ramp * 0.03) * noise);
  putMetric(date, 'searchconsole', 'impressions', impressions);
  putMetric(date, 'searchconsole', 'clicks', clicks);
  putMetric(date, 'searchconsole', 'position', 42 - ramp * 22 + (Math.random() * 4 - 2));
  putMetric(date, 'searchconsole', 'ctr', clicks / Math.max(impressions, 1));

  putMetric(date, 'ga4', 'sessions', Math.round(clicks * 1.6 + 4 + Math.random() * 8));
  putMetric(date, 'ga4', 'users', Math.round(clicks * 1.3 + 3 + Math.random() * 6));
  putMetric(date, 'ga4', 'conversions', Math.round(ramp * 3 * Math.random()));

  // Funnel: the numbers the plan actually judges you on.
  putMetric(date, 'funnel', 'producers_recruited', Math.random() < 0.45 ? 1 : 0);
  putMetric(date, 'funnel', 'dm_conversations', Math.round(2 + ramp * 6 * Math.random()));
  putMetric(date, 'funnel', 'newsletter_signups', Math.round(ramp * 9 * Math.random()));
  const deals = Math.random() < 0.25 + ramp * 0.35 ? 1 : 0;
  putMetric(date, 'funnel', 'deals_total', deals);
  putMetric(date, 'funnel', 'deals_unsubsidised', deals && Math.random() < ramp ? 1 : 0);
  putMetric(date, 'social', 'saves_shares', Math.round(3 + ramp * 30 * Math.random()));
}

const today = day(DAYS - 1);
putMetric(today, 'funnel', 'producers_verified', 61);
putMetric(today, 'funnel', 'producers_active_30d', 39);
putMetric(today, 'funnel', 'listings_active', 214);

for (const [name, sessions] of [
  ['Organic Search', 412], ['Direct', 188], ['Organic Social', 143],
  ['Referral', 64], ['Email', 51]
]) {
  putMetric(today, 'ga4', 'sessions_by_channel', sessions, name);
}

// The wedge queries — this is what the SEO strategy is betting on.
const QUERIES = [
  ['beats verkaufen gema', 34, 980, 8.2],
  ['beat lizenzvertrag muster', 21, 640, 11.4],
  ['beats verkaufen steuern', 18, 520, 12.1],
  ['split sheet vorlage deutsch', 14, 410, 9.6],
  ['kleinunternehmer musiker rechnung', 11, 380, 14.8],
  ['gema mitglied beats verkaufen', 9, 295, 6.4],
  ['exclusive lizenz beat bedeutung', 7, 240, 17.2],
  ['mixing engineer preise deutschland', 5, 210, 15.9],
  ['künstlersozialkasse producer', 4, 160, 19.3],
  ['gvl producer credits anmelden', 2, 120, 22.6]
];
for (const [query, clicks, impressions, position] of QUERIES) {
  putQuery(today, { query, clicks, impressions, position, ctr: clicks / impressions });
}

console.log(`Seeded ${DAYS} days of DEMO data.`);
console.log('This is not real. Run `npm run seed -- --clear` before entering real numbers.');
