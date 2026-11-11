const $ = s => document.querySelector(s);
const tip = $('#tip');
const NS = 'http://www.w3.org/2000/svg';
const el = (n, a = {}) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const fmt = n => Number(n).toLocaleString('en-US', { maximumFractionDigits: n % 1 ? 1 : 0 });

let STATE = null;

// ---------- theme ----------
$('#theme').onclick = () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : cur === 'light' ? 'dark'
    : (matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark');
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('roro-theme', next);
  if (STATE) render(STATE);
};
const saved = localStorage.getItem('roro-theme');
if (saved) document.documentElement.setAttribute('data-theme', saved);

// ---------- tooltip ----------
function showTip(evt, html) {
  tip.innerHTML = html;
  tip.style.opacity = '1';
  const r = tip.getBoundingClientRect();
  let x = evt.clientX + 14, y = evt.clientY - r.height - 10;
  if (x + r.width > innerWidth - 8) x = evt.clientX - r.width - 14;
  if (y < 8) y = evt.clientY + 16;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}
const hideTip = () => { tip.style.opacity = '0'; };

// ---------- line chart: 2 series, one axis ----------
function lineChart(mount, a, b, labels) {
  mount.innerHTML = '';
  const W = mount.clientWidth || 560, H = 220;
  const P = { t: 12, r: 46, b: 24, l: 38 };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img',
    'aria-label': `${labels[0]} and ${labels[1]} over 90 days` });

  const dates = [...new Set([...a, ...b].map(d => d.date))].sort();
  if (!dates.length) { mount.appendChild(svg); return; }
  const map = s => Object.fromEntries(s.map(d => [d.date, d.value]));
  const A = map(a), B = map(b);
  const max = Math.max(1, ...dates.map(d => Math.max(A[d] || 0, B[d] || 0)));
  const nice = Math.ceil(max / 4) * 4 || 4;   // divisible by 4 → whole-number ticks

  const X = i => P.l + (i / Math.max(dates.length - 1, 1)) * (W - P.l - P.r);
  const Y = v => H - P.b - (v / nice) * (H - P.t - P.b);

  for (let i = 0; i <= 4; i++) {
    const v = (nice / 4) * i, y = Y(v);
    svg.appendChild(el('line', { x1: P.l, x2: W - P.r, y1: y, y2: y, class: 'gl' }));
    const t = el('text', { x: P.l - 7, y: y + 3.5, class: 'tick', 'text-anchor': 'end' });
    t.textContent = fmt(v); svg.appendChild(t);
  }
  svg.appendChild(el('line', { x1: P.l, x2: W - P.r, y1: H - P.b, y2: H - P.b, class: 'ax' }));

  [0, Math.floor(dates.length / 2), dates.length - 1].forEach(i => {
    const t = el('text', { x: X(i), y: H - P.b + 15, class: 'tick', 'text-anchor': i === 0 ? 'start' : i === dates.length - 1 ? 'end' : 'middle' });
    t.textContent = dates[i].slice(5); svg.appendChild(t);
  });

  [[A, css('--s1'), labels[0]], [B, css('--s2'), labels[1]]].forEach(([S, color, name]) => {
    const pts = dates.map((d, i) => `${X(i)},${Y(S[d] || 0)}`).join(' ');
    svg.appendChild(el('polyline', { points: pts, fill: 'none', stroke: color,
      'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    // direct label at the endpoint — identity never rests on colour alone
    const last = dates[dates.length - 1];
    const ly = Y(S[last] || 0);
    const lb = el('text', { x: W - P.r + 6, y: ly + 3.5, class: 'dlab', fill: color });
    lb.textContent = fmt(S[last] || 0);
    svg.appendChild(lb);
  });

  // crosshair
  const cross = el('line', { class: 'ax', y1: P.t, y2: H - P.b, opacity: 0 });
  svg.appendChild(cross);
  const dots = [css('--s1'), css('--s2')].map(c => {
    const d = el('circle', { r: 4.5, fill: c, stroke: css('--surface'), 'stroke-width': 2, opacity: 0 });
    svg.appendChild(d); return d;
  });

  svg.addEventListener('mousemove', evt => {
    const box = svg.getBoundingClientRect();
    const px = (evt.clientX - box.left) / box.width * W;
    let i = Math.round((px - P.l) / (W - P.l - P.r) * (dates.length - 1));
    i = Math.max(0, Math.min(dates.length - 1, i));
    const d = dates[i];
    cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('opacity', .5);
    dots[0].setAttribute('cx', X(i)); dots[0].setAttribute('cy', Y(A[d] || 0)); dots[0].setAttribute('opacity', 1);
    dots[1].setAttribute('cx', X(i)); dots[1].setAttribute('cy', Y(B[d] || 0)); dots[1].setAttribute('opacity', 1);
    showTip(evt, `<b>${d}</b>
      <div class="r"><i style="background:${css('--s1')}"></i>${labels[0]} ${fmt(A[d] || 0)}</div>
      <div class="r"><i style="background:${css('--s2')}"></i>${labels[1]} ${fmt(B[d] || 0)}</div>`);
  });
  svg.addEventListener('mouseleave', () => {
    hideTip(); cross.setAttribute('opacity', 0); dots.forEach(d => d.setAttribute('opacity', 0));
  });

  mount.appendChild(svg);
}

// ---------- grouped bars by week ----------
function weeklyBars(mount, all, unsub) {
  mount.innerHTML = '';
  const W = mount.clientWidth || 560, H = 220;
  const P = { t: 12, r: 12, b: 24, l: 34 };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Deals per week' });

  const bucket = rows => {
    const out = {};
    for (const r of rows) {
      const d = new Date(r.date + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
      const k = d.toISOString().slice(0, 10);
      out[k] = (out[k] || 0) + r.value;
    }
    return out;
  };
  const A = bucket(all), B = bucket(unsub);
  const weeks = Object.keys(A).sort().slice(-13);
  if (!weeks.length) { mount.appendChild(svg); return; }
  const max = Math.max(1, ...weeks.map(w => A[w] || 0));
  const nice = Math.ceil(max / 4) * 4 || 4;

  const bandW = (W - P.l - P.r) / weeks.length;
  const barW = Math.max(4, (bandW - 8) / 2 - 1);   // 2px surface gap between adjacent bars
  const Y = v => H - P.b - (v / nice) * (H - P.t - P.b);

  for (let i = 0; i <= 4; i++) {
    const v = (nice / 4) * i, y = Y(v);
    svg.appendChild(el('line', { x1: P.l, x2: W - P.r, y1: y, y2: y, class: 'gl' }));
    const t = el('text', { x: P.l - 7, y: y + 3.5, class: 'tick', 'text-anchor': 'end' });
    t.textContent = fmt(v); svg.appendChild(t);
  }
  svg.appendChild(el('line', { x1: P.l, x2: W - P.r, y1: H - P.b, y2: H - P.b, class: 'ax' }));

  weeks.forEach((w, i) => {
    const x0 = P.l + i * bandW + 4;
    [[A[w] || 0, css('--s1'), 0], [B[w] || 0, css('--s2'), barW + 2]].forEach(([v, color, off]) => {
      const h = Math.max(v > 0 ? 2 : 0, (H - P.b) - Y(v));
      if (!h) return;
      const r = el('rect', { x: x0 + off, y: Y(v), width: barW, height: h,
        fill: color, rx: 3, ry: 3 });   // rounded data-end, anchored to baseline
      svg.appendChild(r);
    });
    const hit = el('rect', { x: P.l + i * bandW, y: P.t, width: bandW, height: H - P.t - P.b, fill: 'transparent' });
    hit.addEventListener('mousemove', e => showTip(e, `<b>Week of ${w}</b>
      <div class="r"><i style="background:${css('--s1')}"></i>All deals ${fmt(A[w] || 0)}</div>
      <div class="r"><i style="background:${css('--s2')}"></i>Unsubsidised ${fmt(B[w] || 0)}</div>`));
    hit.addEventListener('mouseleave', hideTip);
    svg.appendChild(hit);

    if (i === 0 || i === weeks.length - 1) {
      const t = el('text', { x: P.l + i * bandW + bandW / 2, y: H - P.b + 15, class: 'tick', 'text-anchor': 'middle' });
      t.textContent = w.slice(5); svg.appendChild(t);
    }
  });

  mount.appendChild(svg);
}

// ---------- horizontal bars, single series ----------
function channelBars(mount, rows) {
  mount.innerHTML = '';
  if (!rows.length) { mount.innerHTML = '<p class="note">No channel data yet.</p>'; return; }
  const W = mount.clientWidth || 400;
  const rowH = 30, H = rows.length * rowH + 6;
  const labelW = 116, valW = 46;
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Sessions by channel' });
  const max = Math.max(...rows.map(r => r.value));

  rows.forEach((r, i) => {
    const y = i * rowH + 4;
    const t = el('text', { x: 0, y: y + 15, class: 'tick', fill: css('--ink-2') });
    t.textContent = r.name; svg.appendChild(t);
    const w = Math.max(2, (r.value / max) * (W - labelW - valW));
    const bar = el('rect', { x: labelW, y: y + 4, width: w, height: 13, fill: css('--s1'), rx: 3, ry: 3 });
    svg.appendChild(bar);
    const v = el('text', { x: labelW + w + 7, y: y + 15, class: 'dlab', fill: css('--ink-2') });
    v.textContent = fmt(r.value); svg.appendChild(v);   // direct label on every row
    const hit = el('rect', { x: 0, y, width: W, height: rowH, fill: 'transparent' });
    hit.addEventListener('mousemove', e => showTip(e, `<b>${r.name}</b>${fmt(r.value)} sessions`));
    hit.addEventListener('mouseleave', hideTip);
    svg.appendChild(hit);
  });
  mount.appendChild(svg);
}

// ---------- render ----------
function tile(lab, val, sub, north) {
  return `<div class="tile${north ? ' north' : ''}">
    <span class="lab">${lab}</span><span class="val">${val}</span>
    ${sub ? `<span class="sub">${sub}</span>` : ''}</div>`;
}

function render(s) {
  STATE = s;
  $('#week').textContent = `Week ${s.week} of 13`;
  $('#demo').hidden = s.configExists;

  const delta = (cur, prev) => {
    if (!prev) return '';
    const p = ((cur - prev) / prev) * 100;
    return `<b class="${p < 0 ? 'dn' : ''}">${p >= 0 ? '↑' : '↓'} ${Math.abs(p).toFixed(0)}%</b> vs prev 7d`;
  };

  const f = s.funnel, t = s.targets;
  $('#tiles').innerHTML = [
    tile('Unsubsidised deals · 7d', fmt(f.dealsUnsub7d),
      `target ${t.weeklyUnsubsidisedDeals}/wk${f.dealsUnsub7d >= t.weeklyUnsubsidisedDeals ? ' <b>met</b>' : ''}`, true),
    tile('Verified producers', fmt(f.producersVerified),
      `${fmt(f.recruited7d)} recruited this week`, true),
    tile('Search clicks · 7d', fmt(s.seo.clicks7d), delta(s.seo.clicks7d, s.seo.clicksPrev7d)),
    tile('Newsletter', fmt(f.newsletter), `target ${fmt(t.newsletterByWeek12)} by W12`),
    tile('DM conversations · 7d', fmt(f.dmConversations7d), 'lead indicator'),
    tile('Active listings', fmt(f.listingsActive),
      f.producersVerified ? `${(f.listingsActive / f.producersVerified).toFixed(1)} per producer` : ''),
    s.paid.enabled
      ? tile('Ad spend · 30d', '€' + fmt(s.paid.spend30d),
          s.paid.conversions30d ? `€${(s.paid.spend30d / s.paid.conversions30d).toFixed(2)} per conversion` : 'no conversions')
      : tile('Ad spend · 30d', '—', 'paid off — organic first at this budget')
  ].join('');

  const icons = { critical: '!', serious: '!', warning: '△', good: '✓' };
  $('#alerts').innerHTML = s.alerts.map(a => `<div class="alert a-${a.level}">
      <span class="ico" aria-hidden="true">${icons[a.level] || '·'}</span>
      <div><span class="lvl">${a.level}</span><p>${a.message}</p></div>
      <button class="x" data-ack="${a.id}" title="Dismiss" aria-label="Dismiss alert">×</button>
    </div>`).join('');
  document.querySelectorAll('[data-ack]').forEach(b => b.onclick = async () => {
    await fetch('/api/alert/ack', { method: 'POST', body: JSON.stringify({ id: +b.dataset.ack }) });
    load();
  });

  lineChart($('#c-traffic'), s.charts.seoClicks, s.charts.sessions, ['Search clicks', 'Sessions']);
  weeklyBars($('#c-deals'), s.charts.deals, s.charts.dealsUnsub);
  channelBars($('#c-channels'), s.channels);

  $('#queries').querySelector('tbody').innerHTML = s.queries.map(q => {
    const p = q.position;
    const cls = p <= 10 ? 'c-p1' : p <= 20 ? 'c-p2' : 'c-far';
    const lab = p <= 10 ? '✓ Page 1' : p <= 20 ? '△ Page 2' : 'Beyond';
    return `<tr><td>${q.query}</td>
      <td class="n">${fmt(q.clicks)}</td><td class="n">${fmt(q.impressions)}</td>
      <td class="n">${(q.ctr * 100).toFixed(1)}%</td><td class="n">${p.toFixed(1)}</td>
      <td><span class="chip ${cls}">${lab}</span></td></tr>`;
  }).join('') || '<tr><td colspan="6" style="color:var(--muted)">No query data. Connect Search Console.</td></tr>';

  $('#sources').textContent = s.syncs.length
    ? 'Sources: ' + s.syncs.map(x => `${x.source} (${x.status})`).join(' · ')
    : 'No sync has run yet.';
  $('#synced').textContent = 'Updated ' + new Date(s.generatedAt).toLocaleTimeString();
}

async function load() {
  const r = await fetch('/api/snapshot');
  render(await r.json());
}

$('#sync').onclick = async e => {
  e.target.disabled = true; e.target.textContent = 'Syncing…';
  try { await fetch('/api/sync', { method: 'POST' }); await load(); }
  finally { e.target.disabled = false; e.target.textContent = 'Sync now'; }
};

$('#entry').onsubmit = async e => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const [source, metric] = fd.get('metric').split('|');
  await fetch('/api/metric', {
    method: 'POST',
    body: JSON.stringify({ date: fd.get('date'), source, metric, value: Number(fd.get('value')) })
  });
  $('#entryok').textContent = 'Saved';
  setTimeout(() => $('#entryok').textContent = '', 2000);
  load();
};

$('#entry').querySelector('[name=date]').value = new Date().toISOString().slice(0, 10);
addEventListener('resize', () => { if (STATE) render(STATE); });
load();
setInterval(load, 60_000);   // live-ish without hammering the APIs
