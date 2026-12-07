#!/usr/bin/env node
/* GoldDesk v1.1 — variant grid on the SAME 30-day signal set.
 * Only the trade model changes (SL/TP multiples, time stop, min-ATR filter).
 * Engine, gate, de-dup, no-overlap, exit priority, costs and unresolved
 * exclusion are identical to the baseline harness. */
const fs = require("fs"), zlib = require("zlib"), path = require("path");

const ROOT = path.resolve(__dirname, "..");
const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "work/out/raw_signals.json")));
const payload = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, "work/data/xautusdt_1m_30d.json.gz"))));
const m1 = payload.candles;
const FEE = 0.0004, SLIP = 0.0002, COST_RATE = (FEE + SLIP) * 2;

const r2 = x => Math.round(x * 100) / 100;

function simulate(sig, cfg) {
  const { slMult, tpMult, maxBars, minAtrPct } = cfg;
  const eligible = sig.filter(s => s.atrPct >= (minAtrPct || 0));
  const trades = [];
  let last = null, ignoredOpen = 0, ignoredEnd = 0;

  for (let k = 0; k < eligible.length; k++) {
    const s = eligible[k];
    const prev = last; last = s;
    if (prev && prev.dir === s.dir && s.i === prev.i + 1) continue;      // same episode
    if (trades.length && s.i <= trades[trades.length - 1].exitIdx) { ignoredOpen++; continue; }
    if (s.i + maxBars >= m1.length) { ignoredEnd++; continue; }

    const sign = s.dir === "LONG" ? 1 : -1;
    const sl = r2(s.close - sign * slMult * s.atr);
    const tp = r2(s.close + sign * tpMult * s.atr);
    const risk = Math.abs(s.close - sl);

    let exitIdx = -1, exitPrice = null, reason = null;
    for (let j = s.i + 1; j <= s.i + maxBars; j++) {
      const b = m1[j];
      const hitSL = sign > 0 ? b.l <= sl : b.h >= sl;
      const hitTP = sign > 0 ? b.h >= tp : b.l <= tp;
      if (hitSL) { exitIdx = j; exitPrice = sl; reason = "SL"; break; }
      if (hitTP) { exitIdx = j; exitPrice = tp; reason = "TP"; break; }
      if (j === s.i + maxBars) { exitIdx = j; exitPrice = b.c; reason = "TIME"; break; }
    }
    if (exitIdx < 0) { ignoredEnd++; continue; }

    const grossR = sign * (exitPrice - s.close) / risk;
    const costR = COST_RATE * s.close / risk;
    trades.push({
      n: trades.length + 1,
      entryTime: new Date(s.t + 60000).toISOString(), entryIdx: s.i,
      dir: s.dir, confidence: s.conf,
      entry: +s.close.toFixed(2), sl, tp, atr: s.atr, atrPct: s.atrPct,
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
  const sw = wins.reduce((a, t) => a + t[key], 0);
  const sl = losses.reduce((a, t) => a + t[key], 0);
  let eq = 0, peak = 0, maxDD = 0, consec = 0, maxConsec = 0;
  trades.forEach(t => {
    eq += t[key]; peak = Math.max(peak, eq); maxDD = Math.min(maxDD, eq - peak);
    if (t[key] <= 0) { consec++; maxConsec = Math.max(maxConsec, consec); } else consec = 0;
  });
  return {
    trades: trades.length, wins: wins.length,
    winRate: trades.length ? +(wins.length / trades.length * 100).toFixed(2) : 0,
    avgWin: wins.length ? +(sw / wins.length).toFixed(3) : 0,
    avgLoss: losses.length ? +(sl / losses.length).toFixed(3) : 0,
    payoff: losses.length && sl !== 0 ? +Math.abs(sw / sl * losses.length / Math.max(wins.length, 1)).toFixed(3) : null,
    expectancy: trades.length ? +(rs.reduce((a, x) => a + x, 0) / trades.length).toFixed(4) : 0,
    profitFactor: sl < 0 ? +(sw / Math.abs(sl)).toFixed(3) : (sw > 0 ? Infinity : 0),
    totalR: +rs.reduce((a, x) => a + x, 0).toFixed(3),
    maxDD: +maxDD.toFixed(3),
    maxConsecLosses: maxConsec,
    best: rs.length ? +Math.max(...rs).toFixed(3) : 0,
    worst: rs.length ? +Math.min(...rs).toFixed(3) : 0,
    stopPctAvg: trades.length ? +(trades.reduce((a, t) => a + t.stopPct, 0) / trades.length).toFixed(3) : 0
  };
}

function run(name, cfg) {
  const sim = simulate(raw.signals, cfg);
  const g = metrics(sim.trades, "R_gross"), n = metrics(sim.trades, "R_net");
  const longs = sim.trades.filter(t => t.dir === "LONG"), shorts = sim.trades.filter(t => t.dir === "SHORT");
  const seWin = Math.sqrt((n.winRate / 100) * (1 - n.winRate / 100) / Math.max(n.trades, 1)) * 100;
  return {
    name, ...cfg, filteredOut: sim.filteredOut, ignoredOpen: sim.ignoredOpen,
    exits: { TP: sim.trades.filter(t => t.reason === "TP").length,
             SL: sim.trades.filter(t => t.reason === "SL").length,
             TIME: sim.trades.filter(t => t.reason === "TIME").length },
    gross: g, net: n, netLongWin: metrics(longs, "R_net").winRate, netShortWin: metrics(shorts, "R_net").winRate,
    seWinPct: +seWin.toFixed(2), tradesData: sim.trades
  };
}

const variants = [];
const cfg = (slMult, tpMult, maxBars, minAtrPct) => ({ slMult, tpMult, maxBars, minAtrPct });

variants.push(run("baseline SL1.5/TP3 t60 nofilter", cfg(1.5, 3, 60, 0)));
for (const t of [60, 120, 240]) {
  for (const f of [0, 0.10, 0.16, 0.25]) {
    variants.push(run(`A SL3/TP3 t${t} f${f.toFixed(2)}`, cfg(3, 3, t, f)));
    variants.push(run(`B SL3/TP6 t${t} f${f.toFixed(2)}`, cfg(3, 6, t, f)));
  }
}

// save
const outDir = path.join(ROOT, "work/out");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "variants.json"), JSON.stringify({
  data: raw.data, evaluated: raw.evaluated, signals: raw.signals.length,
  variants: variants.map(v => ({ ...v, tradesData: undefined })),
  tradesByVariant: Object.fromEntries(variants.map(v => [v.name, v.tradesData]))
}, null, 0));

// CSVs for the headline variants (default 0.16 filter)
const csvVariants = variants.filter(v => v.name === "baseline SL1.5/TP3 t60 nofilter" ||
  v.minAtrPct === 0.16);
for (const v of csvVariants) {
  const head = "n,entry_time,direction,confidence,entry,sl,tp,atr,atr_pct,stop_pct,exit_time,exit_price,exit_reason,bars_held,R_gross,cost_R,R_net";
  const rows = v.tradesData.map(t => [t.n, t.entryTime, t.dir, t.confidence, t.entry, t.sl, t.tp, t.atr,
    t.atrPct, t.stopPct, t.exitTime, t.exitPrice, t.reason, t.barsHeld, t.R_gross, t.costR, t.R_net].join(","));
  const safe = v.name.replace(/[^\w.-]+/g, "_");
  fs.writeFileSync(path.join(outDir, `trades_${safe}.csv`), [head, ...rows].join("\n") + "\n");
}

// console table
const pad = (s, n) => String(s).padEnd(n);
console.log(pad("variant", 30) + pad("trades", 7) + pad("filt", 6) + pad("gross%", 8) + pad("net%", 7) +
  pad("netR", 9) + pad("exp", 8) + pad("PF", 7) + pad("maxDD", 9) + pad("stop%", 7) + "exits TP/SL/T");
for (const v of variants) {
  console.log(pad(v.name, 30) + pad(v.net.trades, 7) + pad(v.filteredOut, 6) +
    pad(v.gross.winRate.toFixed(1), 8) + pad(v.net.winRate.toFixed(1), 7) +
    pad(v.net.totalR.toFixed(1), 9) + pad(v.net.expectancy.toFixed(3), 8) +
    pad(v.net.profitFactor.toFixed(3), 7) + pad(v.net.maxDD.toFixed(1), 9) +
    pad(v.net.stopPctAvg.toFixed(3), 7) + `${v.exits.TP}/${v.exits.SL}/${v.exits.TIME}`);
}
