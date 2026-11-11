import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PATH = join(ROOT, 'config.json');

const DEFAULTS = {
  site: 'https://roro-musik-preview.netlify.app',
  port: 7070,
  campaignStart: '2026-08-24',   // week 1 of the 90-day plan
  targets: {
    // Straight from the 90-day plan. The rules engine checks against these.
    weeklyUnsubsidisedDeals: 5,
    producerRetention30d: 0.30,
    newsletterByWeek12: 700,
    producersByWeek12: 250
  },
  connectors: {
    searchconsole: { enabled: false, siteUrl: '', refreshToken: '', clientId: '', clientSecret: '' },
    ga4:           { enabled: false, propertyId: '', refreshToken: '', clientId: '', clientSecret: '' },
    // Paid stays off until there is budget worth measuring. The module is here
    // so switching it on later is a config change, not a rebuild.
    googleads:     { enabled: false, customerId: '', developerToken: '', refreshToken: '', clientId: '', clientSecret: '' },
    meta:          { enabled: false, adAccountId: '', accessToken: '' }
  }
};

function deepMerge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(base[k] || {}, v) : v;
  }
  return out;
}

export const config = existsSync(PATH)
  ? deepMerge(DEFAULTS, JSON.parse(readFileSync(PATH, 'utf8')))
  : DEFAULTS;

export const configExists = existsSync(PATH);
export const configPath = PATH;
