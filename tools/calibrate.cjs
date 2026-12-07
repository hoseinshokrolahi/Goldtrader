#!/usr/bin/env node
/* Calibration stress test on SYNTHETIC series (not market data):
 * confirms the gate opens on a clean aligned trend and stays shut on chop. */
const engine = require("../assets/engine.js");

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function gauss(rnd) { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

function gen(seed, drift, noise, n) {
  const rnd = mulberry32(seed);
  const t0 = Date.UTC(2026, 11, 1);
  const p0 = 3700, amp = 0.0011, wave = 19;
  let ou = 0, logp = Math.log(p0), out = [];
  for (let i = 0; i < n; i++) {
    ou = ou * 0.90 + gauss(rnd) * noise;           // mean-reverting noise -> pullbacks
    logp = Math.log(p0) + drift * i + amp * Math.sin(i / wave) + ou;
    const c = Math.exp(logp);
    const o = out.length ? out[out.length - 1].c : c;
    const wig = Math.abs(gauss(rnd)) * noise * 0.6;
    const h = Math.max(o, c) * (1 + wig), l = Math.min(o, c) * (1 - wig);
    out.push({ t: t0 + i * 60000, o, h, l, c, v: 5 + rnd() * 5, q: (5 + rnd() * 5) * c });
  }
  return out;
}
function agg(m1, k) {
  const out = [];
  for (let i = 0; i + k <= m1.length; i += k) {
    const s = m1.slice(i, i + k);
    out.push({ t: s[0].t, o: s[0].o, h: Math.max(...s.map(x => x.h)), l: Math.min(...s.map(x => x.l)), c: s[s.length - 1].c, v: s.reduce((a, x) => a + x.v, 0), q: s.reduce((a, x) => a + x.q, 0) });
  }
  return out;
}

const scenarios = [
  ["clean_uptrend", 7, 0.00016, 0.00022],
  ["clean_downtrend", 11, -0.00016, 0.00022],
  ["sideways_chop", 23, 0.0, 0.00045],
  ["high_vol_panic", 31, -0.0002, 0.0016]
];
for (const [name, seed, drift, noise] of scenarios) {
  const m1 = gen(seed, drift, noise, 900);
  const r = engine.analyze({ m1, m5: agg(m1, 5), m15: agg(m1, 15) }, { symbol: "XAUUSDT" });
  console.log(JSON.stringify({
    scenario: name, direction: r.fusion.direction, aligned: r.fusion.aligned,
    conf: r.confidence, grade: r.riskGrade, pass: r.gatePass,
    tfScores: [r.tf.m1.score, r.tf.m5.score, r.tf.m15.score],
    rsi: [r.tf.m1.rsi, r.tf.m5.rsi, r.tf.m15.rsi],
    parts: r.confidenceParts,
    plan: r.plan
  }));
}
