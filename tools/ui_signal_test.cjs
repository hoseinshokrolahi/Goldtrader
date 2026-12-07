#!/usr/bin/env node
/* Feeds a REAL historical window that passed the gate into the page and checks
 * the signal card (entry / SL / TP / ATR) renders. */
const fs = require("fs"), path = require("path");
const { JSDOM } = require("/home/user/node_modules/jsdom");

const ROOT = path.resolve(__dirname, "..");
const BASE = "https://data-api.binance.vision";
const SYM = "XAUTUSDT";

async function page(tf, totalMs) {
  const step = ({ "1m": 60000, "5m": 300000, "15m": 900000 })[tf] * 500;
  const now = Date.now(); let out = [];
  for (let t = now - totalMs; t < now; t += step) {
    const u = `${BASE}/api/v3/klines?symbol=${SYM}&interval=${tf}&startTime=${t}&endTime=${Math.min(t + step - 1, now)}&limit=500`;
    const j = await (await fetch(u)).json();
    if (Array.isArray(j)) out = out.concat(j.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] })));
  }
  const seen = {}; return out.filter(k => seen[k.t] ? false : (seen[k.t] = 1)).sort((a, b) => a.t - b.t);
}

(async () => {
  const engine = require(path.join(ROOT, "assets/engine.js"));
  const total = 3 * 86400000;
  const [m1, m5, m15] = await Promise.all([page("1m", total), page("5m", total), page("15m", total)]);
  let hit = null;
  for (let i = 60; i < m15.length && !hit; i++) {
    const end = m15[i].t + 900000 - 1;
    const c1 = m1.filter(k => k.t <= end).slice(-600);
    const c5 = m5.filter(k => k.t <= end).slice(-600);
    const c15 = m15.slice(Math.max(0, i - 499), i + 1);
    const r = engine.analyze({ m1: c1, m5: c5, m15: c15 }, {});
    if (r.gatePass) hit = { c1, c5, c15, r, at: new Date(m15[i].t).toISOString() };
  }
  if (!hit) { console.log("no gate-passing window in 3 days"); process.exit(2); }

  const html = fs.readFileSync(path.join(ROOT, "assets/index.html"), "utf8");
  const dom = new JSDOM(html, { url: "file:///android_asset/index.html", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window; w.fetch = fetch; w.AbortController = AbortController;
  w.eval(fs.readFileSync(path.join(ROOT, "assets/engine.js"), "utf8"));
  w.eval(fs.readFileSync(path.join(ROOT, "assets/feed.js"), "utf8"));
  const inline = html.match(/<script>([\s\S]*?)<\/script>/g).pop().replace(/^<script>/, "").replace(/<\/script>$/, "");
  w.eval(inline);
  w.DeskFeed.fetchAll = () => Promise.resolve({
    data: { m1: hit.c1, m5: hit.c5, m15: hit.c15 },
    source: "Binance (mirror)", sourceName: "Binance (mirror)",
    resolvedSymbol: "XAUTUSDT", lastCandleTime: hit.c15[hit.c15.length - 1].t,
    attempts: [{ source: "binance-mirror", symbol: "XAUTUSDT", ok: true }]
  });
  w.analyzeNow(true);
  await new Promise(r => setTimeout(r, 1200));

  const d = w.document;
  const verdict = d.getElementById("verdict").textContent.replace(/\s+/g, " ").trim();
  const kpis = [...d.querySelectorAll("#verdict .kpi")].map(k => k.textContent.replace(/\s+/g, " ").trim());
  console.log(JSON.stringify({
    historical_window: hit.at,
    confidence: hit.r.confidence,
    direction: hit.r.plan && hit.r.plan.direction,
    rendered_confidence: d.getElementById("confNum").textContent,
    verdict_head: verdict.slice(0, 120),
    kpis: kpis,
    has_signal_class: !!d.querySelector("#verdict .verdict.signal"),
    plan: hit.r.plan
  }, null, 2));
  const ok = kpis.length === 4 && !!d.querySelector("#verdict .verdict.signal");
  console.log(ok ? "SIGNAL_CARD_OK" : "SIGNAL_CARD_FAIL");
  process.exit(ok ? 0 : 1);
})();
