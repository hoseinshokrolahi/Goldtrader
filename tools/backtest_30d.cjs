#!/usr/bin/env node
/* GoldDesk v1.1 — 30-day no-lookahead backtest on XAUTUSDT 1m.
 *
 * At every 1m close the engine sees only fully-closed 1m bars, and 5m/15m bars
 * rebuilt from those 1m bars (engine.aggFrom) — never a future candle.
 *
 * Trade model:
 *   - gatePass at bar i  -> raw signal at close(i)
 *   - consecutive passing bars in the same direction collapse into one trade
 *   - no overlapping positions: signals while a trade is open are ignored
 *   - entry = close(i); SL = entry -/+ 1.5*ATR; TP = entry +/- 3.0*ATR
 *   - exits scanned on bars i+1..i+60: SL first, then TP, then 60-bar timeout
 *   - both SL and TP inside one bar -> SL (conservative)
 *   - unresolved at dataset end -> excluded
 */
const fs = require("fs"), zlib = require("zlib"), path = require("path");
const engine = require("../assets/engine.js");

const ROOT = path.resolve(__dirname, "..");
const DATA = path.join(ROOT, "work/data/xautusdt_1m_30d.json.gz");
const FEE = 0.0004, SLIP = 0.0002;            // per side
const COST_RATE = (FEE + SLIP) * 2;           // round trip 0.12%
const MAX_BARS = 60;

const payload = JSON.parse(zlib.gunzipSync(fs.readFileSync(DATA)).toString());
const m1 = payload.candles;
console.log(`loaded ${m1.length} bars ${new Date(m1[0].t).toISOString()} -> ${new Date(m1[m1.length - 1].t).toISOString()} (${payload.source}, gaps=${payload.gapCount})`);

const MIN_HISTORY = 900;    // 60 closed 15m bars
const t0 = Date.now();
const raw = [];
let evaluated = 0;

for (let i = MIN_HISTORY; i < m1.length; i++) {
  const c1 = m1.slice(Math.max(0, i - 999), i + 1);
  const c5 = engine.aggFrom(c1, c1.length - 1, 5);
  const c15 = engine.aggFrom(c1, c1.length - 1, 15);
  if (c5.length < 60 || c15.length < 60) continue;
  evaluated++;
  const r = engine.analyze({ m1: c1, m5: c5, m15: c15 }, {});
  if (r.ok && r.gatePass && r.plan) {
    raw.push({
      i, t: m1[i].t, closeTime: m1[i].t + 60000,
      dir: r.plan.direction, conf: r.confidence,
      entry: m1[i].c, sl: r.plan.stopLoss, tp: r.plan.takeProfit,
      atr: r.plan.atr, risk: Math.abs(m1[i].c - r.plan.stopLoss)
    });
  }
  if ((i - MIN_HISTORY) % 5000 === 0) {
    console.log(`  scanned ${i}/${m1.length} bars | signals so far ${raw.length} | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}
console.log(`scan done: ${evaluated} bars evaluated, ${raw.length} raw signal bars, ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// ---- trade construction (de-dup + no overlap) --------------------------------
const trades = [];
let ignoredOpen = 0, ignoredEnd = 0, lastSignal = null;
for (let k = 0; k < raw.length; k++) {
  const s = raw[k];
  const prev = lastSignal;
  lastSignal = s;
  if (prev && prev.dir === s.dir && s.i === prev.i + 1) continue;   // same episode
  if (trades.length && s.i <= trades[trades.length - 1].exitIdx) { ignoredOpen++; continue; }
  if (s.i + MAX_BARS >= m1.length) { ignoredEnd++; continue; }

  let exitIdx = -1, exitPrice = null, reason = null;
  for (let j = s.i + 1; j <= s.i + MAX_BARS; j++) {
    const b = m1[j];
    const hitSL = s.dir === "LONG" ? b.l <= s.sl : b.h >= s.sl;
    const hitTP = s.dir === "LONG" ? b.h >= s.tp : b.l <= s.tp;
    if (hitSL) { exitIdx = j; exitPrice = s.sl; reason = "SL"; break; }   // conservative
    if (hitTP) { exitIdx = j; exitPrice = s.tp; reason = "TP"; break; }
    if (j === s.i + MAX_BARS) { exitIdx = j; exitPrice = b.c; reason = "TIME"; break; }
  }
  if (exitIdx < 0) { ignoredEnd++; continue; }

  const sign = s.dir === "LONG" ? 1 : -1;
  const grossR = sign * (exitPrice - s.entry) / s.risk;
  const costR = COST_RATE * s.entry / s.risk;
  trades.push({
    n: trades.length + 1,
    entryTime: new Date(s.closeTime).toISOString(),
    entryIdx: s.i,
    dir: s.dir,
    confidence: s.conf,
    entry: +s.entry.toFixed(2),
    sl: +s.sl.toFixed(2),
    tp: +s.tp.toFixed(2),
    atr: +s.atr.toFixed(4),
    risk: +s.risk.toFixed(4),
    exitTime: new Date(m1[exitIdx].t + 60000).toISOString(),
    exitIdx,
    exitPrice: +exitPrice.toFixed(2),
    reason,
    barsHeld: exitIdx - s.i,
    R_gross: +grossR.toFixed(4),
    costR: +costR.toFixed(4),
    R_net: +(grossR - costR).toFixed(4)
  });
}

// ---- metrics -----------------------------------------------------------------
function stats(list, key) {
  const rs = list.map(t => t[key]);
  const wins = list.filter(t => t[key] > 0), losses = list.filter(t => t[key] <= 0);
  const sumWin = wins.reduce((a, t) => a + t[key], 0);
  const sumLoss = losses.reduce((a, t) => a + t[key], 0);
  const avgWin = wins.length ? sumWin / wins.length : 0;
  const avgLoss = losses.length ? sumLoss / losses.length : 0;
  const pf = sumLoss < 0 ? sumWin / Math.abs(sumLoss) : (sumWin > 0 ? Infinity : 0);
  const totalR = rs.reduce((a, x) => a + x, 0);
  let eq = 0, peak = 0, maxDD = 0, consec = 0, maxConsec = 0;
  list.forEach(t => {
    eq += t[key];
    peak = Math.max(peak, eq);
    maxDD = Math.min(maxDD, eq - peak);
    if (t[key] <= 0) { consec++; maxConsec = Math.max(maxConsec, consec); } else consec = 0;
  });
  return {
    trades: list.length, wins: wins.length, losses: losses.length,
    winRate: list.length ? wins.length / list.length * 100 : 0,
    avgWin, avgLoss, payoff: avgLoss !== 0 ? avgWin / Math.abs(avgLoss) : null,
    expectancy: list.length ? totalR / list.length : 0,
    profitFactor: pf, totalR, maxDD_R: maxDD, maxConsecLosses: maxConsec,
    best: rs.length ? Math.max(...rs) : 0, worst: rs.length ? Math.min(...rs) : 0
  };
}

const byDir = d => trades.filter(t => t.dir === d);
const reasons = { TP: 0, SL: 0, TIME: 0 };
trades.forEach(t => reasons[t.reason]++);

const out = {
  data: { source: payload.source, bars: m1.length, first: payload.first, last: payload.last, gaps: payload.gapCount, missingBars: payload.missingBars },
  scan: { evaluatedBars: evaluated, rawSignalBars: raw.length, gatePassRatePct: +(raw.length / evaluated * 100).toFixed(2) },
  trades: {
    unique: trades.length, longs: byDir("LONG").length, shorts: byDir("SHORT").length,
    ignoredWhileOpen: ignoredOpen, ignoredEnd: ignoredEnd,
    exits: reasons
  },
  gross: stats(trades, "R_gross"),
  net: stats(trades, "R_net"),
  long: { gross: stats(byDir("LONG"), "R_gross"), net: stats(byDir("LONG"), "R_net") },
  short: { gross: stats(byDir("SHORT"), "R_gross"), net: stats(byDir("SHORT"), "R_net") },
  confidence: {
    winnersMean: avg(trades.filter(t => t.R_net > 0).map(t => t.confidence)),
    losersMean: avg(trades.filter(t => t.R_net <= 0).map(t => t.confidence)),
    winnersMedian: median(trades.filter(t => t.R_net > 0).map(t => t.confidence)),
    losersMedian: median(trades.filter(t => t.R_net <= 0).map(t => t.confidence))
  },
  costModel: { feePerSide: FEE, slipPerSide: SLIP, roundTrip: COST_RATE }
};
function avg(a) { return a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : null; }
function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

fs.mkdirSync(path.join(ROOT, "work/out"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "work/out/trades.json"), JSON.stringify({ summary: out, trades }, null, 1));
const csv = ["n,entry_time,direction,confidence,entry,sl,tp,atr,exit_time,exit_price,exit_reason,bars_held,R_gross,cost_R,R_net"];
trades.forEach(t => csv.push([t.n, t.entryTime, t.dir, t.confidence, t.entry, t.sl, t.tp, t.atr,
  t.exitTime, t.exitPrice, t.reason, t.barsHeld, t.R_gross, t.costR, t.R_net].join(",")));
fs.writeFileSync(path.join(ROOT, "work/out/trades.csv"), csv.join("\n") + "\n");

console.log(JSON.stringify(out, null, 2));
