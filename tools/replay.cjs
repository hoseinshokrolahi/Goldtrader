#!/usr/bin/env node
/* Replay the engine over the last ~400 15m bars to measure gate behaviour. */
const feed = require("../assets/feed.js");
const engine = require("../assets/engine.js");

(async () => {
  const res = await feed.fetchAll();
  const d = res.data;
  const rows = [];
  for (let i = 120; i <= d.m15.length; i++) {
    const cut15 = d.m15.slice(0, i);
    const tEnd = cut15[cut15.length - 1].t;
    const cut1 = d.m1.filter(k => k.t <= tEnd + 60000);
    const cut5 = d.m5.filter(k => k.t <= tEnd + 300000);
    if (cut1.length < 60 || cut5.length < 60) continue;
    const r = engine.analyze({ m1: cut1, m5: cut5, m15: cut15 }, { symbol: "XAUUSDT" });
    if (!r.ok) continue;
    rows.push({ t: tEnd, conf: r.confidence, aligned: r.fusion.aligned,
      dir: r.fusion.direction, pass: r.gatePass, grade: r.riskGrade });
  }
  const n = rows.length;
  const passes = rows.filter(r => r.pass).length;
  const aligned = rows.filter(r => r.aligned).length;
  const confs = rows.map(r => r.conf).sort((a, b) => a - b);
  const pct = p => confs[Math.min(n - 1, Math.floor(p * n))];
  const buckets = {};
  rows.forEach(r => { const b = Math.floor(r.conf / 10) * 10; buckets[b] = (buckets[b] || 0) + 1; });
  console.log(JSON.stringify({
    bars: n, from: new Date(rows[0].t).toISOString(), to: new Date(rows[n - 1].t).toISOString(),
    alignedBars: aligned, alignedPct: +(aligned / n * 100).toFixed(1),
    gatePassBars: passes, gatePassPct: +(passes / n * 100).toFixed(1),
    confMin: confs[0], confP50: pct(0.5), confP90: pct(0.9), confMax: confs[n - 1],
    histogram: buckets,
    passTimes: rows.filter(r => r.pass).slice(-12).map(r => ({
      t: new Date(r.t).toISOString(), dir: r.dir, conf: r.conf }))
  }, null, 2));
})();
