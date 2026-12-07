#!/usr/bin/env node
/* Multi-day real-history replay: downloads paginated 1m/5m/15m klines from the
 * Binance public mirror and replays the engine every 15 minutes to measure the
 * real gate-pass rate of the >=70% rule. */
const BASE = "https://data-api.binance.vision";
const SYM = "XAUTUSDT";
const DAYS = Number(process.argv[2] || 4);

function getJson(url) {
  return fetch(url).then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
}

async function page(tf, spanMs, totalMs) {
  const step = spanMs * 500;
  const now = Date.now();
  const start = now - totalMs;
  let out = [];
  for (let t = start; t < now; t += step) {
    const u = `${BASE}/api/v3/klines?symbol=${SYM}&interval=${tf}&startTime=${t}&endTime=${Math.min(t + step - 1, now)}&limit=500`;
    const j = await getJson(u);
    if (Array.isArray(j)) out = out.concat(j.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] })));
  }
  const seen = {};
  out = out.filter(k => (seen[k.t] ? false : (seen[k.t] = 1)));
  out.sort((a, b) => a.t - b.t);
  return out;
}

(async () => {
  const engine = require("../assets/engine.js");
  const span = { "1m": 60000, "5m": 300000, "15m": 900000 };
  const totalMs = DAYS * 86400000;
  const [m1, m5, m15] = await Promise.all([
    page("1m", span["1m"], totalMs),
    page("5m", span["5m"], totalMs),
    page("15m", span["15m"], totalMs)
  ]);
  console.log(`downloaded: 1m=${m1.length} 5m=${m5.length} 15m=${m15.length} ` +
    `(${new Date(m1[0].t).toISOString()} -> ${new Date(m1[m1.length - 1].t).toISOString()})`);

  const rows = [];
  let i1 = 0, i5 = 0;
  for (let i = 60; i < m15.length; i++) {
    const end = m15[i].t + 900000 - 1;
    while (i1 + 1 < m1.length && m1[i1 + 1].t <= end) i1++;
    while (i5 + 1 < m5.length && m5[i5 + 1].t <= end) i5++;
    const c1 = m1.slice(Math.max(0, i1 - 599), i1 + 1);
    const c5 = m5.slice(Math.max(0, i5 - 599), i5 + 1);
    const c15 = m15.slice(Math.max(0, i - 499), i + 1);
    if (c1.length < 60 || c5.length < 60 || c15.length < 60) continue;
    const r = engine.analyze({ m1: c1, m5: c5, m15: c15 }, { symbol: "XAUUSDT" });
    if (!r.ok) continue;
    rows.push({ t: m15[i].t, conf: r.confidence, aligned: r.fusion.aligned, dir: r.fusion.direction,
      pass: r.gatePass, grade: r.riskGrade, rsi15: r.tf.m15.rsi, score15: r.tf.m15.score });
  }
  const n = rows.length;
  const passes = rows.filter(r => r.pass);
  const confs = rows.map(r => r.conf).sort((a, b) => a - b);
  const b = {};
  rows.forEach(r => { const k = Math.floor(r.conf / 10) * 10; b[k] = (b[k] || 0) + 1; });
  console.log(JSON.stringify({
    snapshots: n, alignedPct: +(rows.filter(r => r.aligned).length / n * 100).toFixed(1),
    gatePassCount: passes.length, gatePassPct: +(passes.length / n * 100).toFixed(1),
    confMin: confs[0], confP50: confs[Math.floor(n / 2)], confP95: confs[Math.floor(n * 0.95)], confMax: confs[n - 1],
    histogram: b,
    passes: passes.slice(0, 15).map(r => ({ t: new Date(r.t).toISOString(), dir: r.dir, conf: r.conf, grade: r.grade, rsi15: r.rsi15 }))
  }, null, 2));
  require("fs").writeFileSync(__dirname + "/history_rows.json", JSON.stringify(rows));
})();
