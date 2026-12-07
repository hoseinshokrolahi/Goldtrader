#!/usr/bin/env node
/* v2.0 UI test: real data -> canvas -> 1h bars, trade markers, trade lines, tooltip. */
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const { JSDOM } = require("/home/user/node_modules/jsdom");
const HTF = require("../assets/engine_htf.js");
const feed = require("../assets/feed.js");

const ROOT = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "assets/index.html"), "utf8");

function load(file) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, file)))).candles;
}
function resample(oneMin, minutes) {
  const span = minutes * 60000, out = []; let cur = null;
  for (const k of oneMin) {
    const b = Math.floor(k.t / span) * span;
    if (!cur || cur.b !== b) { if (cur) out.push(cur); cur = { b, t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, n: 1 }; }
    else { cur.h = Math.max(cur.h, k.h); cur.l = Math.min(cur.l, k.l); cur.c = k.c; cur.v += k.v; cur.n++; }
  }
  if (cur) out.push(cur);
  return out.map(x => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v, complete: x.n === minutes }));
}

(async () => {
  const dom = new JSDOM(html, { url: "file:///android_asset/index.html", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const errors = [];
  w.fetch = fetch;
  w.console.error = (...a) => errors.push(a.join(" "));
  w.addEventListener("error", e => errors.push(String(e.error || e.message)));
  w.eval(fs.readFileSync(path.join(ROOT, "assets/engine_htf.js"), "utf8"));
  w.eval(fs.readFileSync(path.join(ROOT, "assets/feed.js"), "utf8"));
  const inline = html.match(/<script>([\s\S]*?)<\/script>/g).pop().replace(/^<script>/, "").replace(/<\/script>$/, "");
  w.eval(inline);
  w.dispatchEvent(new w.Event("load"));

  // ---- 1) LIVE data through the real feed ----
  const live = await feed.fetchHTF();
  w.DeskFeed.fetchHTF = () => Promise.resolve(live);
  w.analyzeNow();
  let t0 = Date.now();
  while (Date.now() - t0 < 15000 && !w.__chart) await new Promise(r => setTimeout(r, 200));
  const liveChart = w.__chart;
  const livePrice = w.document.getElementById("price").textContent.trim();
  const liveRegime = w.document.getElementById("regimeChip").textContent;
  const agents = w.document.querySelectorAll("#agents .agent").length;
  const liveVerdict = w.document.getElementById("verdict").textContent.replace(/\s+/g, " ").trim().slice(0, 90);

  // ---- 2) historical window that contains trades ----
  const m1all = [...load("files/xautusdt_1m_oos_30d.json.gz"), ...load("files/xautusdt_1m_30d.json.gz")]
    .sort((a, b) => a.t - b.t).filter((k, i, arr) => i === 0 || k.t !== arr[i - 1].t);
  const h1all = resample(m1all, 60).filter(b => b.complete);
  const h4all = resample(m1all, 240).filter(b => b.complete);
  const T0 = Date.parse("2026-11-07T08:06:00Z"), T1 = Date.parse("2026-12-07T08:05:00Z");
  const res = HTF.run({ h1: h1all, h4: h4all, m1: m1all, h1All: resample(m1all, 60) }, { mode: "1m", startTs: T0, endTs: T1 });
  const trade = res.trades.filter(t => !t.open && t.entryTs < Date.parse("2026-11-20T00:00:00Z")).slice(-1)[0];
  const cutT = trade.exitTs + 6 * 3600e3;
  const h1s = h1all.filter(b => b.t <= cutT).slice(-400);
  const h4s = h4all.filter(b => b.t <= cutT);
  const m1s = m1all.filter(k => k.t <= cutT).slice(-1200);
  w.DeskFeed.fetchHTF = () => Promise.resolve({ h1: h1s, h4: h4s, m1: m1s, source: "hist", sourceName: "hist",
    resolvedSymbol: "XAUTUSDT", attempts: [], lastBar: h1s[h1s.length - 1].t });
  w.analyzeNow();
  t0 = Date.now();
  while (Date.now() - t0 < 15000 && (!w.__chart || w.__chart.tab !== "1h")) await new Promise(r => setTimeout(r, 200));
  const histChart = w.__chart;

  // tooltip by clicking exactly on a marker
  const cv = w.document.getElementById("chart");
  const hit = w.document.querySelectorAll("#agents .agent").length;
  let tipText = null;
  if (histChart && histChart.hits > 0) {
    const h = w.STATE.hits[0];
    // STATE.hits x is canvas-local; jsdom's getBoundingClientRect is 0, so clientX = x
    const evt = new w.MouseEvent("click", { clientX: h.x, clientY: h.y, bubbles: true });
    cv.dispatchEvent(evt);
    const tip = w.document.getElementById("tip");
    tipText = tip && tip.style.display === "block" ? tip.textContent.replace(/\s+/g, " ").trim() : null;
  }

  // switch to the 1m tab
  w.setTab("1m");
  const m1Chart = w.__chart;

  const out = {
    live: { bars: liveChart && liveChart.bars, tab: liveChart && liveChart.tab, lines: liveChart && liveChart.lines,
            price: livePrice, regime: liveRegime, agents, verdict: liveVerdict,
            source: live.source, h1: live.h1.length, h4: live.h4.length },
    historical: { as_of: new Date(cutT).toISOString(), bars: histChart && histChart.bars,
                  markers: histChart && histChart.markers, hits: histChart && histChart.hits,
                  lines: histChart && histChart.lines, tooltip: tipText },
    tab1m: { bars: m1Chart && m1Chart.bars, tab: m1Chart && m1Chart.tab, markers: m1Chart && m1Chart.markers },
    console_errors: errors
  };
  console.log(JSON.stringify(out, null, 2));
  const ok = !errors.length && liveChart && liveChart.bars === 72 && agents === 6 &&
    histChart && histChart.bars === 72 && histChart.hits >= 1 && tipText && tipText.length > 10 &&
    m1Chart && m1Chart.tab === "1m" && m1Chart.bars === 180;
  console.log(ok ? "HTF_UI_TEST_OK" : "HTF_UI_TEST_FAIL");
  process.exit(ok ? 0 : 1);
})();
