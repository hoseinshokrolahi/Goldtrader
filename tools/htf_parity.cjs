#!/usr/bin/env node
/* Parity + held-out reproduction: JS HTF engine vs the Python harness.
 *   node tools/htf_parity.cjs
 */
const fs = require("fs"), zlib = require("zlib"), path = require("path");
const HTF = require("../assets/engine_htf.js");

const ROOT = path.resolve(__dirname, "..");
function load(file) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, file)))).candles;
}
const m1 = [...load("files/xautusdt_1m_oos_30d.json.gz"), ...load("files/xautusdt_1m_30d.json.gz")]
  .sort((a, b) => a.t - b.t)
  .filter((k, i, arr) => i === 0 || k.t !== arr[i - 1].t);

function resample(oneMin, minutes) {
  const span = minutes * 60000, out = [];
  let cur = null;
  for (const k of oneMin) {
    const b = Math.floor(k.t / span) * span;
    if (!cur || cur.b !== b) {
      if (cur) out.push(cur);
      cur = { b, t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, n: 1 };
    } else {
      cur.h = Math.max(cur.h, k.h); cur.l = Math.min(cur.l, k.l);
      cur.c = k.c; cur.v += k.v; cur.n++;
    }
  }
  if (cur) out.push(cur);
  return out.map(x => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, complete: x.n === minutes }));
}

const h1all = resample(m1, 60), h4all = resample(m1, 240);
const h1 = h1all.filter(b => b.complete), h4 = h4all.filter(b => b.complete);
const T0 = Date.parse("2026-11-07T08:06:00Z"), T1 = Date.parse("2026-12-07T08:05:00Z");

const res = HTF.run({ h1, h4, h1All: h1all, m1 }, { mode: "1m", startTs: T0, endTs: T1 });
const closed = res.trades.filter(t => !t.open);
const R = closed.map(t => t.R_net);
const wins = R.filter(x => x > 0), losses = R.filter(x => x <= 0);
const eq = R.reduce((a, x) => { a.push((a.length ? a[a.length - 1] : 0) + x); return a; }, []);
const dd = Math.min(...eq.map((x, i) => x - Math.max(0, ...eq.slice(0, i + 1))));

const stats = {
  trades: closed.length,
  winRate: +(wins.length / closed.length * 100).toFixed(1),
  totalR: +R.reduce((a, b) => a + b, 0).toFixed(2),
  profitFactor: +(wins.reduce((a, b) => a + b, 0) / Math.abs(losses.reduce((a, b) => a + b, 0))).toFixed(3),
  expectancy: +(R.reduce((a, b) => a + b, 0) / closed.length).toFixed(3),
  maxDD: +dd.toFixed(2),
  skippedCost: res.skippedCost,
  open: res.trades.filter(t => t.open).length
};
console.log("JS held-out (mode 1m):", JSON.stringify(stats));
console.log("expected Python     : {trades:18, winRate:33.3, totalR:1.64, profitFactor:1.198, expectancy:0.091, maxDD:-5.7}");
console.log("\ntrades:");
for (const t of closed) {
  console.log(`  ${new Date(t.entryBar).toISOString().slice(0, 16)} ${t.dir.padEnd(5)} entry=${t.entry} stop=${t.stop} exit=${t.exitPrice} ${t.reason.padEnd(4)} R=${t.R_net}`);
}
fs.writeFileSync(path.join(ROOT, "work/out/js_htf_trades.json"), JSON.stringify({ stats, trades: res.trades }, null, 1));
console.log(`\nverdict: trades ${stats.trades === 18 ? "MATCH" : "DIFF"} | R ${stats.totalR === 1.64 ? "MATCH" : "DIFF"}`);
