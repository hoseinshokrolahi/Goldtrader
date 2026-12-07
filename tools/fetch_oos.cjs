#!/usr/bin/env node
/* Fetch XAUTUSDT 1m for an arbitrary window, with warm-up bars prepended.
 * Used for the out-of-sample test (window: 2026-10-08 08:06 -> 2026-11-07 08:05 UTC). */
const fs = require("fs"), zlib = require("zlib"), path = require("path");

const WIN_START = Date.parse("2026-10-08T08:06:00Z");
const WIN_END = Date.parse("2026-11-07T08:05:00Z");
const WARMUP_DAYS = 3;       // 4,320 extra 1m bars before the window
const TAIL_MS = 3 * 3600e3;  // extra bars so late trades can resolve
const START = WIN_START - WARMUP_DAYS * 86400000;
const END = WIN_END + TAIL_MS;

const u = (s, e) => `https://data-api.binance.vision/api/v3/klines?symbol=XAUTUSDT&interval=1m&startTime=${s}&endTime=${e}&limit=1000`;

(async () => {
  let out = [], cursor = START, calls = 0;
  while (cursor < END) {
    const to = Math.min(cursor + 1000 * 60000 - 1, END);
    const r = await fetch(u(cursor, to));
    if (!r.ok) { console.log("HTTP " + r.status); process.exit(2); }
    const j = await r.json();
    if (!Array.isArray(j)) { console.log("bad payload"); process.exit(2); }
    out = out.concat(j.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] })));
    calls++;
    if (!j.length) { cursor = to + 1; continue; }
    cursor = Math.max(+j[j.length - 1][0] + 60000, cursor + 60000);
  }
  const seen = new Set();
  out = out.filter(k => (seen.has(k.t) ? false : (seen.add(k.t), true))).sort((a, b) => a.t - b.t);

  const inWin = out.filter(k => k.t >= WIN_START && k.t <= WIN_END);
  const gaps = [];
  for (let i = 1; i < inWin.length; i++) {
    const d = (inWin[i].t - inWin[i - 1].t) / 60000;
    if (d > 1) gaps.push({ from: new Date(inWin[i - 1].t + 60000).toISOString(), missingBars: d - 1 });
  }
  const payload = {
    symbol: "XAUTUSDT", interval: "1m", source: "binance-mirror",
    window: { start: new Date(WIN_START).toISOString(), end: new Date(WIN_END).toISOString() },
    warmupDays: WARMUP_DAYS, warmupBars: out.filter(k => k.t < WIN_START).length,
    tailBars: out.filter(k => k.t > WIN_END).length,
    barsTotal: out.length, barsInWindow: inWin.length,
    first: new Date(out[0].t).toISOString(), last: new Date(out[out.length - 1].t).toISOString(),
    firstInWindow: new Date(inWin[0].t).toISOString(), lastInWindow: new Date(inWin[inWin.length - 1].t).toISOString(),
    httpCalls: calls, gaps, gapCount: gaps.length,
    missingBars: gaps.reduce((a, g) => a + g.missingBars, 0),
    candles: out
  };
  const dir = path.join(__dirname, "..", "work", "data");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "xautusdt_1m_oos_30d.json.gz");
  if (!fs.existsSync(file)) fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(payload), { level: 9 }));
  console.log(JSON.stringify({ ...payload, candles: undefined, bytes: fs.statSync(file).size, file }, null, 2));
})();
