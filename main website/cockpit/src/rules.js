// The automation layer.
//
// This is what makes the cockpit more than a dashboard: it encodes the decision
// rules from the 90-day plan and tells you when one has tripped, so a kill
// criterion gets acted on instead of quietly explained away.

import { db, total, series, addAlert, lastSyncs } from './db.js';
import { config } from './config.js';

export function campaignWeek(now = new Date()) {
  const start = new Date(config.campaignStart + 'T00:00:00Z');
  return Math.floor((now - start) / (7 * 864e5)) + 1;
}

const RULES = [

  // ---- The Week 9 kill criterion, straight from the plan -------------------
  function killCriterionBroadMarket() {
    const week = campaignWeek();
    if (week < 9) return null;
    const deals = total('funnel', 'deals_unsubsidised', 7);
    const target = config.targets.weeklyUnsubsidisedDeals;
    if (deals >= target) return null;
    return {
      level: 'critical',
      rule: 'kill-criterion-broad-market',
      message:
        `Week ${week}: ${deals} unsubsidised deals in the last 7 days, target ${target}. ` +
        `The broad "all German musicians" approach is not pulling. ` +
        `The plan says narrow to Deutschrap producers now — this was decided in advance.`
    };
  },

  // ---- Retention: recruiting into a leaking bucket -------------------------
  function retentionLeak() {
    const active = total('funnel', 'producers_active_30d', 1);
    const totalP = total('funnel', 'producers_verified', 1);
    if (!totalP) return null;
    const rate = active / totalP;
    if (rate >= config.targets.producerRetention30d) return null;
    return {
      level: 'critical',
      rule: 'retention-leak',
      message:
        `Producer 30-day activity is ${(rate * 100).toFixed(0)}% ` +
        `(${active}/${totalP}), below the ${(config.targets.producerRetention30d * 100).toFixed(0)}% floor. ` +
        `Stop all acquisition and spend 100% of hours on demand. ` +
        `Recruiting into a leaking bucket is how marketplaces die.`
    };
  },

  // ---- SEO: queries sitting on page 2 are the cheapest wins available ------
  function pageTwoOpportunities() {
    const rows = db.prepare(`
      SELECT query, position, impressions FROM queries
      WHERE date = (SELECT MAX(date) FROM queries)
        AND position BETWEEN 11 AND 20 AND impressions >= 50
      ORDER BY impressions DESC LIMIT 5
    `).all();
    if (!rows.length) return null;
    const list = rows.map(r => `"${r.query}" (#${r.position.toFixed(0)}, ${r.impressions} impr)`).join('; ');
    return {
      level: 'good',
      rule: 'seo-page-two',
      message: `${rows.length} query(s) on page 2 — one improvement each from page 1: ${list}`
    };
  },

  // ---- SEO: something reached page 1 --------------------------------------
  function newTopTen() {
    const rows = db.prepare(`
      SELECT query, position FROM queries
      WHERE date = (SELECT MAX(date) FROM queries)
        AND position <= 10 AND clicks > 0
      ORDER BY position ASC LIMIT 5
    `).all();
    if (!rows.length) return null;
    return {
      level: 'good',
      rule: 'seo-top-ten',
      message: `On page 1: ${rows.map(r => `"${r.query}" (#${r.position.toFixed(1)})`).join('; ')}`
    };
  },

  // ---- Traffic falling off ------------------------------------------------
  function trafficDrop() {
    const thisWeek = total('searchconsole', 'clicks', 7);
    const lastWeek = total('searchconsole', 'clicks', 14) - thisWeek;
    if (lastWeek < 20) return null; // too small to read anything into
    const change = (thisWeek - lastWeek) / lastWeek;
    if (change > -0.3) return null;
    return {
      level: 'warning',
      rule: 'traffic-drop',
      message: `Search clicks down ${Math.abs(change * 100).toFixed(0)}% week-over-week (${lastWeek} → ${thisWeek}).`
    };
  },

  // ---- Pace against the Week 12 targets ------------------------------------
  function producerPace() {
    const week = campaignWeek();
    if (week < 2 || week > 13) return null;
    const have = total('funnel', 'producers_verified', 1);
    const expected = (config.targets.producersByWeek12 / 12) * week;
    if (have >= expected * 0.7) return null;
    return {
      level: 'warning',
      rule: 'producer-pace',
      message:
        `Week ${week}: ${have} verified producers, pace target ~${Math.round(expected)}. ` +
        `Running at ${((have / expected) * 100).toFixed(0)}% of plan.`
    };
  },

  // ---- Paid efficiency (only fires when ads are actually running) ----------
  function paidEfficiency() {
    const spend = total('ads', 'spend', 30);
    if (spend < 50) return null;
    const conv = total('ads', 'conversions', 30);
    if (!conv) {
      return {
        level: 'serious',
        rule: 'paid-no-conversions',
        message: `€${spend.toFixed(2)} spent on ads in 30 days with zero conversions. Pause and re-check targeting.`
      };
    }
    const cpa = spend / conv;
    if (cpa <= 25) return null;
    return {
      level: 'warning',
      rule: 'paid-cpa',
      message: `Ad CPA is €${cpa.toFixed(2)} (${conv} conversions / €${spend.toFixed(2)}). Organic is cheaper at this level.`
    };
  },

  // ---- The data itself went stale ------------------------------------------
  function staleData() {
    const enabled = Object.entries(config.connectors).filter(([, c]) => c.enabled).map(([n]) => n);
    if (!enabled.length) return null;
    const syncs = Object.fromEntries(lastSyncs().map(s => [s.source, s.ran_at]));
    const stale = enabled.filter(n => {
      const t = syncs[n];
      return !t || (Date.now() - new Date(t)) > 3 * 864e5;
    });
    if (!stale.length) return null;
    return {
      level: 'serious',
      rule: 'stale-data',
      message: `No successful sync in 3+ days: ${stale.join(', ')}. Numbers below are out of date.`
    };
  }
];

export function runRules() {
  const raised = [];
  for (const rule of RULES) {
    try {
      const result = rule();
      if (result && addAlert(result.level, result.rule, result.message)) raised.push(result);
    } catch (err) {
      console.error(`rule ${rule.name} failed:`, err.message);
    }
  }
  return raised;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const raised = runRules();
  console.log(raised.length ? `${raised.length} new alert(s):` : 'No new alerts.');
  for (const a of raised) console.log(`  [${a.level}] ${a.message}`);
}
