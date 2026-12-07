#!/usr/bin/env node
/* Fetch 30 days of XAUTUSDT 1m klines, paginated, with source failover.
 * Writes a reproducible gzipped JSON artifact + a gap report. */
const fs = require("fs"), zlib = require("zlib"), path = require("path");

const DAYS = Number(process.argv[2] || 30);
const END = Date.now();
const START = END - DAYS * 86400000;
const SOURCES = [
  { id: "binance-mirror", url: (s, e) => `https://data-api.binance.vision/api/v3/klines?symbol=XAUTUSDT&interval=1m&startTime=${s}&endTime=${e}&limit=1000` },
  { id: "okx", url: (s, e) => `https://www.okx.com/api/v5/market/history-candles?instId=XAUT-USDT&bar=1m&after=${e}&limit=300` },
  { id: "mexc", url: (s, e) => `https://api.mexc.com/api/v3/klines?symbol=GOLD(XAUT)USDT&interval=1m&startTime=${s}&endTime=${e}&limit=1000` }
];

const parseBinance = j => (Array.isArray(j) ? j.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] })) : null);
const parseOkx = j => {
  if (!j || j.code !== "0") return null;
  return (j.data || []).map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +(k[7] || 0) })).reverse();
};

async function grab(src) {
  let out = [], cursor = START, calls = 0;
  while (cursor < END) {
    const to = Math.min(cursor + 1000 * 60000 - 1, END);
    const u = src.url(cursor, to);
    const r = await fetch(u);
    if (!r.ok) throw new Error(src.id + " HTTP " + r.status);
    const j = await r.json();
    const rows = src.id === "okx" ? parseOkx(j) : parseBinance(j);
    if (!rows) throw new Error(src.id + " bad payload");
    if (rows.length === 0) { cursor = to + 1; continue; }
    out = out.concat(rows);
    calls++;
    const last = rows[rows.length - 1].t;
    cursor = Math.max(last + 60000, cursor + 60000);
  }
  const seen = new Set();
  out = out.filter(k => (seen.has(k.t) ? false : (seen.add(k.t), true))).sort((a, b) => a.t - b.t);
  return { rows: out, calls };
}

(async () => {
  let used = null, data = null;
  for (const s of SOURCES) {
    try {
      console.log(`trying ${s.id} ...`);
      const r = await grab(s);
      if (r.rows.length > 40000) { used = s.id; data = r; break; }
      console.log(`  ${s.id}: only ${r.rows.length} bars, trying next`);
    } catch (e) { console.log(`  ${s.id} failed: ${e.message}`); }
  }
  if (!data) { console.log("ALL_SOURCES_FAILED"); process.exit(2); }

  // gap analysis (expected 1 bar per minute)
  const gaps = [];
  for (let i = 1; i < data.rows.length; i++) {
    const d = (data.rows[i].t - data.rows[i - 1].t) / 60000;
    if (d > 1) gaps.push({ from: new Date(data.rows[i - 1].t + 60000).toISOString(), missingBars: d - 1 });
  }

  const payload = {
    symbol: "XAUTUSDT", interval: "1m", source: used,
    requested: { start: new Date(START).toISOString(), end: new Date(END).toISOString(), days: DAYS },
    bars: data.rows.length,
    first: new Date(data.rows[0].t).toISOString(),
    last: new Date(data.rows[data.rows.length - 1].t).toISOString(),
    httpCalls: data.calls,
    gaps, gapCount: gaps.length, missingBars: gaps.reduce((a, g) => a + g.missingBars, 0),
    candles: data.rows
  };
  const out = path.join(__dirname, "..", "work", "data");
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, "xautusdt_1m_30d.json.gz");
  if (!fs.existsSync(file)) fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(payload), { level: 9 }));
  console.log(JSON.stringify({ ...payload, candles: undefined, bytes: fs.statSync(file).size, file }, null, 2));
})();
