// Weekly digest. Run it Sunday before the batch session — it answers
// "what happened and what do I do about it" in one page of markdown.
import { db, total, latest, openAlerts } from './db.js';
import { config } from './config.js';
import { campaignWeek } from './rules.js';

const pct = (cur, prev) => !prev ? '—' : `${cur >= prev ? '+' : ''}${(((cur - prev) / prev) * 100).toFixed(0)}%`;

export function weeklyReport() {
  const week = campaignWeek();
  const t = config.targets;

  const clicks = total('searchconsole', 'clicks', 7);
  const clicksPrev = total('searchconsole', 'clicks', 14) - clicks;
  const recruited = total('funnel', 'producers_recruited', 7);
  const recruitedPrev = total('funnel', 'producers_recruited', 14) - recruited;
  const deals = total('funnel', 'deals_total', 7);
  const unsub = total('funnel', 'deals_unsubsidised', 7);
  const dms = total('funnel', 'dm_conversations', 7);
  const verified = latest('funnel', 'producers_verified').value;
  const active = latest('funnel', 'producers_active_30d').value;

  const page2 = db.prepare(`
    SELECT query, position, impressions FROM queries
    WHERE date=(SELECT MAX(date) FROM queries) AND position BETWEEN 11 AND 20
    ORDER BY impressions DESC LIMIT 5
  `).all();

  const alerts = openAlerts();

  const lines = [
    `# RORO — Week ${week} report`,
    ``,
    `_Generated ${new Date().toISOString().slice(0, 10)}_`,
    ``,
    `## The number that matters`,
    ``,
    `**${unsub} unsubsidised deals this week** (target ${t.weeklyUnsubsidisedDeals}).`,
    unsub >= t.weeklyUnsubsidisedDeals
      ? `On target. Keep the current channel mix.`
      : week >= 9
        ? `**Below target in week ${week}. The plan's kill criterion has tripped — narrow to Deutschrap producers.**`
        : `Below target, but it is only week ${week}. The criterion bites at week 9.`,
    ``,
    `## Funnel`,
    ``,
    `| Metric | This week | Change |`,
    `|---|---:|---:|`,
    `| Producers recruited | ${recruited} | ${pct(recruited, recruitedPrev)} |`,
    `| Deals closed | ${deals} | — |`,
    `| — of those unsubsidised | ${unsub} | — |`,
    `| DM conversations | ${dms} | — |`,
    `| Verified producers (total) | ${verified} | — |`,
    `| Active in last 30d | ${active}${verified ? ` (${((active / verified) * 100).toFixed(0)}%)` : ''} | — |`,
    ``,
    `## Search`,
    ``,
    `${clicks} clicks this week (${pct(clicks, clicksPrev)} vs prior week).`,
    ``
  ];

  if (page2.length) {
    lines.push(`### Cheapest wins available — page 2 queries`, ``);
    lines.push(`Each of these needs one improvement to reach page 1:`, ``);
    for (const q of page2) {
      lines.push(`- **${q.query}** — position ${q.position.toFixed(1)}, ${q.impressions} impressions`);
    }
    lines.push(``);
  }

  if (alerts.length) {
    lines.push(`## Open alerts`, ``);
    for (const a of alerts) lines.push(`- **[${a.level}]** ${a.message}`);
    lines.push(``);
  }

  lines.push(
    `## This week's actions`, ``,
    `- [ ] 2 producer spotlights (non-negotiable — the growth engine)`,
    `- [ ] 2 SEO articles${page2.length ? ` — prioritise "${page2[0].query}"` : ''}`,
    `- [ ] 1 open brief posted`,
    `- [ ] 100 DMs (20/day × 5)`,
    `- [ ] Log the week's numbers in the cockpit`
  );

  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(weeklyReport());
}
