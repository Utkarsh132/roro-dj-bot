# RORO Cockpit

One place for SEO, funnel and paid-advertising numbers, with a rules engine that
tells you when a decision from the 90-day plan has tripped.

Runs entirely on your machine. Zero npm dependencies, no hosting, no subscription.
Nothing leaves the laptop except the API calls that fetch your own data.

```
npm run seed      # demo data so you can look around
npm start         # → http://localhost:7070
```

Node 22.5+ required (it uses the built-in `node:sqlite`).

---

## Why paid advertising is off by default

At RORO's current budget, SEM is a demand-capture channel with no demand to
capture — nobody in Germany searches for a German beat marketplace because the
category has no local name yet. Spending €500 bidding on generic music terms and
competitor brands buys a handful of signups while the money that should be
creating liquidity goes unspent.

What *does* have search volume and no competition is the legal wedge:
`beats verkaufen gema`, `beat lizenzvertrag muster`, `beats verkaufen steuern`.
That's SEO, it's free, and it compounds.

So the cockpit is SEO-and-funnel-first. The Google Ads and Meta connectors are
written and ready — flip `enabled: true` in `config.json` when sustained spend is
worth measuring (rule of thumb: €300+/month). Nothing else has to change; the
dashboard already renders their shape.

---

## Commands

| Command | What it does |
|---|---|
| `npm start` | Dashboard on http://localhost:7070 |
| `npm run sync` | Pull every enabled connector, then run the rules |
| `npm run report` | Weekly digest as markdown — run it Sunday before your batch session |
| `npm run check` | Run the rules engine only |
| `npm run seed` | Load demo data |
| `npm run seed -- --clear` | **Wipe everything.** Do this before entering real numbers |

---

## Connecting Google (Search Console + GA4)

Both are free. One OAuth client covers both.

1. Go to [console.cloud.google.com](https://console.cloud.google.com/) → create a project.
2. **APIs & Services → Library** → enable **Google Search Console API** and
   **Google Analytics Data API**.
3. **APIs & Services → Credentials** → *Create credentials* → *OAuth client ID* →
   application type **Desktop app**. Note the client ID and secret.
4. Get a refresh token — visit [developers.google.com/oauthplayground](https://developers.google.com/oauthplayground/):
   - Click the gear icon, tick **Use your own OAuth credentials**, paste your ID and secret.
   - In the scope list, authorise:
     `https://www.googleapis.com/auth/webmasters.readonly` and
     `https://www.googleapis.com/auth/analytics.readonly`
   - *Exchange authorization code for tokens* → copy the **refresh token**.
5. `cp config.example.json config.json` and fill in the values.

For `siteUrl`, use exactly the form Search Console shows: `sc-domain:roro.de` for
a domain property, or `https://roro.de/` for a URL-prefix property. Getting this
wrong is the most common cause of an empty result.

`config.json` holds live credentials — **do not commit it.**

---

## Automating it

Sync every morning at 07:00 and generate the weekly report Sunday at 08:00:

```bash
crontab -e
```

```cron
0 7 * * *  cd /Users/apple/roro/cockpit && /usr/local/bin/npm run sync  >> data/sync.log 2>&1
0 8 * * 0  cd /Users/apple/roro/cockpit && /usr/local/bin/npm run report > data/report-$(date +\%Y-\%m-\%d).md
```

Check your npm path with `which npm` — cron does not read your shell profile.

---

## The rules engine

This is the part that makes it more than a dashboard. It encodes the decisions
from the 90-day plan so a kill criterion gets acted on instead of quietly
explained away:

| Rule | Fires when | Level |
|---|---|---|
| Week 9 kill criterion | Week ≥ 9 and unsubsidised deals < 5/week | critical |
| Retention leak | Producer 30-day activity < 30% | critical |
| Stale data | An enabled connector hasn't synced in 3+ days | serious |
| Paid, no conversions | €50+ spent in 30 days with zero conversions | serious |
| Traffic drop | Search clicks down >30% week-over-week | warning |
| Producer pace | Below 70% of the pace needed for the Week 12 target | warning |
| Paid CPA | Cost per conversion above €25 | warning |
| Page 2 opportunities | Queries ranking 11–20 with 50+ impressions | good |
| Page 1 | Queries ranking in the top 10 | good |

Thresholds live in `config.json` under `targets`.

---

## Logging what no API knows

The numbers that actually decide whether RORO works — producers recruited, deals
closed, DM conversations — don't come from an API. Use the **Log a number** panel
on the dashboard, or POST to it:

```bash
curl -X POST localhost:7070/api/metric -d '{
  "date":"2026-08-26","source":"funnel","metric":"deals_unsubsidised","value":1
}'
```

Running totals (`producers_verified`, `producers_active_30d`, `listings_active`)
are *snapshots* — log the current total, not the change. Everything else
(`producers_recruited`, `deals_total`, `newsletter_signups`) is a *daily count*
and gets summed over the period.

---

## Layout

```
src/
  db.js                  SQLite schema + helpers
  config.js              config loading with defaults
  rules.js               the automation layer
  sync.js                pulls all enabled connectors
  report.js              weekly markdown digest
  seed.js                demo data
  server.js              local HTTP server + JSON API
  connectors/
    google-auth.js       refresh-token → access-token
    searchconsole.js     free, the most valuable source
    ga4.js               free
    paid.js              Google Ads + Meta (off by default)
public/
  index.html  app.js     dashboard
data/
  cockpit.db             your data. Not committed.
```

Charts use a colourblind-validated palette (blue `#2a78d6` / orange `#eb6834`),
checked against both light and dark surfaces. Every series carries a direct label
as well as a colour, so identity never rests on hue alone.
