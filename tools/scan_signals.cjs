#!/usr/bin/env node
/* Scan the 30-day XAUTUSDT series once with the UNMODIFIED v1.1 engine and
 * dump every gate-passing 1m bar (raw signal) with its ATR, so that all trade
 * model variants are simulated from an identical signal set. */
const fs = require("fs"), zlib = require("zlib"), path = require("path");
const engine = require("../assets/engine.js");

const ROOT = path.resolve(__dirname, "..");
const DATA = process.argv[2] || "work/data/xautusdt_1m_30d.json.gz";
const OUTNAME = process.argv[3] || "work/out/raw_signals.json";
const WIN_START = process.argv[4] ? Date.parse(process.argv[4]) : null;
const payload = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, DATA))));
const m1 = payload.candles;
const MIN_HISTORY = 900;
const t0 = Date.now();
const signals = [];
let evaluated = 0;

for (let i = MIN_HISTORY; i < m1.length; i++) {
  if (WIN_START && m1[i].t < WIN_START) continue;
  const c1 = m1.slice(Math.max(0, i - 999), i + 1);
  const c5 = engine.aggFrom(c1, c1.length - 1, 5);
  const c15 = engine.aggFrom(c1, c1.length - 1, 15);
  if (c5.length < 60 || c15.length < 60) continue;
  evaluated++;
  const r = engine.analyze({ m1: c1, m5: c5, m15: c15 }, {});
  if (r.ok && r.gatePass && r.plan) {
    signals.push({
      i, t: m1[i].t, close: m1[i].c, dir: r.plan.direction, conf: r.confidence,
      atr: r.plan.atr, atrPct: +(r.plan.atr / m1[i].c * 100).toFixed(5)
    });
  }
  if ((i - MIN_HISTORY) % 5000 === 0) console.log(`  ${i}/${m1.length} | signals ${signals.length} | ${((Date.now()-t0)/1000).toFixed(1)}s`);
}
const out = {
  data: { source: payload.source, bars: m1.length, first: payload.first, last: payload.last, gaps: payload.gapCount },
  evaluated, signals
};
fs.mkdirSync(path.join(ROOT, "work/out"), { recursive: true });
fs.writeFileSync(path.join(ROOT, OUTNAME), JSON.stringify(out));
console.log(JSON.stringify({ evaluated, signals: signals.length, passRatePct: +(signals.length / evaluated * 100).toFixed(2),
  atrPctMedian: signals.map(s => s.atrPct).sort((a, b) => a - b)[Math.floor(signals.length / 2)],
  seconds: ((Date.now() - t0) / 1000).toFixed(1) }, null, 2));
