#!/usr/bin/env node
/* TRUE out-of-sample run: the frozen configuration
 *   SL 3xATR, TP 6xATR, min-ATR 0.16%, time stop 120 bars, costs 0.04%+0.02%/side
 * applied to the 30 days BEFORE the in-sample window. No parameter is changed.
 *
 * Warm-up: 4,320 1m bars (3 days) are loaded before the window so that SMA50,
 * ATR and the 15m aggregation are already valid at the first evaluated bar.
 * No signal is evaluated before the window start. */
const fs = require("fs"), zlib = require("zlib"), path = require("path");
const engine = require("../assets/engine.js");

const ROOT = path.resolve(__dirname, "..");
const payload = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, "work/data/xautusdt_1m_oos_30d.json.gz"))));
const m1 = payload.candles;
const WIN_START = Date.parse(payload.window.start);
const WIN_END = Date.parse(payload.window.end);
const FEE = 0.0004, SLIP = 0.0002, COST_RATE = (FEE + SLIP) * 2;

// FROZEN configuration — identical to the in-sample winner. Nothing here changes.
const CFG = { slMult: 3, tpMult: 6, maxBars: 120, minAtrPct: 0.16 };

const t0 = Date.now();
const signals = [];
let evaluated = 0, firstEvalIdx = -1;

for (let i = 0; i < m1.length; i++) {
  if (m1[i].t < WIN_START) continue;               // warm-up: history only, no evaluation
  if (m1[i].t > WIN_END) break;
  const c1 = m1.slice(Math.max(0, i - 999), i + 1);
  const c5 = engine.aggFrom(c1, c1.length - 1, 5);
  const c15 = engine.aggFrom(c1, c1.length - 1, 15);
  if (c5.length < 60 || c15.length < 60) continue;
  if (firstEvalIdx < 0) firstEvalIdx = i;
  evaluated++;
  const r = engine.analyze({ m1: c1, m5: c5, m15: c15 }, {});
  if (r.ok && r.gatePass && r.plan) {
    signals.push({
      i, t: m1[i].t, close: m1[i].c, dir: r.plan.direction, conf: r.confidence,
      atr: r.plan.atr, atrPct: +(r.plan.atr / m1[i].c * 100).toFixed(5)
    });
  }
  if (evaluated % 5000 === 0) console.log(`  ${evaluated} bars | signals ${signals.length} | ${((Date.now()-t0)/1000).toFixed(1)}s`);
}
console.log(`scan: ${evaluated} bars evaluated in window, ${signals.length} raw signal bars, ${((Date.now()-t0)/1000).toFixed(1)}s`);

const r2 = x => Math.round(x * 100) / 100;
function simulate(sig, cfg) {
  const eligible = sig.filter(s => s.atrPct >= cfg.minAtrPct);
  const trades = [];
  let last = null, ignoredOpen = 0, ignoredEnd = 0;
  for (let k = 0; k < eligible.length; k++) {
    const s = eligible[k], prev = last; last = s;
    if (prev && prev.dir === s.dir && s.i === prev.i + 1) continue;
    if (trades.length && s.i <= trades[trades.length - 1].exitIdx) { ignoredOpen++; continue; }
    if (s.i + cfg.maxBars >= m1.length) { ignoredEnd++; continue; }
    const sign = s.dir === "LONG" ? 1 : -1;
    const sl = r2(s.close - sign * cfg.slMult * s.atr);
    const tp = r2(s.close + sign * cfg.tpMult * s.atr);
    const risk = Math.abs(s.close - sl);
    let exitIdx = -1, exitPrice = null, reason = null;
    for (let j = s.i + 1; j <= s.i + cfg.maxBars; j++) {
      const b = m1[j];
      const hitSL = sign > 0 ? b.l <= sl : b.h >= sl;
      const hitTP = sign > 0 ? b.h >= tp : b.l <= tp;
      if (hitSL) { exitIdx = j; exitPrice = sl; reason = "SL"; break; }
      if (hitTP) { exitIdx = j; exitPrice = tp; reason = "TP"; break; }
      if (j === s.i + cfg.maxBars) { exitIdx = j; exitPrice = b.c; reason = "TIME"; break; }
    }
    if (exitIdx < 0) { ignoredEnd++; continue; }
    const grossR = sign * (exitPrice - s.close) / risk;
    const costR = COST_RATE * s.close / risk;
    trades.push({
      n: trades.length + 1, entryTime: new Date(s.t + 60000).toISOString(), entryIdx: s.i,
      dir: s.dir, confidence: s.conf, entry: +s.close.toFixed(2), sl, tp, atr: s.atr, atrPct: s.atrPct,
      stopPct: +(risk / s.close * 100).toFixed(4),
      exitTime: new Date(m1[exitIdx].t + 60000).toISOString(), exitIdx,
      exitPrice: +exitPrice.toFixed(2), reason, barsHeld: exitIdx - s.i,
      R_gross: +grossR.toFixed(4), costR: +costR.toFixed(4), R_net: +(grossR - costR).toFixed(4)
    });
  }
  return { trades, filteredOut: sig.length - eligible.length, ignoredOpen, ignoredEnd };
}
function metrics(trades, key) {
  const rs = trades.map(t => t[key]);
  const wins = trades.filter(t => t[key] > 0), losses = trades.filter(t => t[key] <= 0);
  const sw = wins.reduce((a, t) => a + t[key], 0), sl = losses.reduce((a, t) => a + t[key], 0);
  let eq = 0, peak = 0, maxDD = 0, consec = 0, maxConsec = 0;
  trades.forEach(t => {
    eq += t[key]; peak = Math.max(peak, eq); maxDD = Math.min(maxDD, eq - peak);
    if (t[key] <= 0) { consec++; maxConsec = Math.max(maxConsec, consec); } else consec = 0;
  });
  return {
    trades: trades.length, wins: wins.length, losses: losses.length,
    winRate: trades.length ? +(wins.length / trades.length * 100).toFixed(2) : 0,
    avgWin: wins.length ? +(sw / wins.length).toFixed(3) : 0,
    avgLoss: losses.length ? +(sl / losses.length).toFixed(3) : 0,
    expectancy: trades.length ? +(rs.reduce((a, x) => a + x, 0) / trades.length).toFixed(4) : 0,
    profitFactor: sl < 0 ? +(sw / Math.abs(sl)).toFixed(3) : (sw > 0 ? Infinity : 0),
    totalR: +rs.reduce((a, x) => a + x, 0).toFixed(3),
    maxDD: +maxDD.toFixed(3), maxConsecLosses: maxConsec,
    best: rs.length ? +Math.max(...rs).toFixed(3) : 0,
    worst: rs.length ? +Math.min(...rs).toFixed(3) : 0,
    stopPctAvg: trades.length ? +(trades.reduce((a, t) => a + t.stopPct, 0) / trades.length).toFixed(3) : 0
  };
}

const sim = simulate(signals, CFG);
const gross = metrics(sim.trades, "R_gross"), net = metrics(sim.trades, "R_net");
const longs = sim.trades.filter(t => t.dir === "LONG"), shorts = sim.trades.filter(t => t.dir === "SHORT");
const exits = { TP: 0, SL: 0, TIME: 0 };
sim.trades.forEach(t => exits[t.reason]++);
const se = Math.sqrt((net.winRate / 100) * (1 - net.winRate / 100) / Math.max(net.trades, 1)) * 100;

const result = {
  window: payload.window, cfg: CFG,
  data: { barsTotal: payload.barsTotal, barsInWindow: payload.barsInWindow, warmupBars: payload.warmupBars,
          gaps: payload.gapCount, first: payload.firstInWindow, last: payload.lastInWindow },
  scan: { evaluated, rawSignalBars: signals.length, gatePassRatePct: +(signals.length / evaluated * 100).toFixed(2) },
  filter: { removedSignalBars: sim.filteredOut, ignoredWhileOpen: sim.ignoredOpen, ignoredEnd: sim.ignoredEnd },
  exits, gross, net,
  netLongWin: metrics(longs, "R_net").winRate, netShortWin: metrics(shorts, "R_net").winRate,
  seWinPct: +se.toFixed(2)
};
fs.writeFileSync(path.join(ROOT, "work/out/oos.json"), JSON.stringify({ summary: result, trades: sim.trades }, null, 1));
const head = "n,entry_time,direction,confidence,entry,sl,tp,atr,atr_pct,stop_pct,exit_time,exit_price,exit_reason,bars_held,R_gross,cost_R,R_net";
fs.writeFileSync(path.join(ROOT, "work/out/trades_oos.csv"),
  [head, ...sim.trades.map(t => [t.n, t.entryTime, t.dir, t.confidence, t.entry, t.sl, t.tp, t.atr,
    t.atrPct, t.stopPct, t.exitTime, t.exitPrice, t.reason, t.barsHeld, t.R_gross, t.costR, t.R_net].join(","))].join("\n") + "\n");

console.log(JSON.stringify(result, null, 2));
