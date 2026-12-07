#!/usr/bin/env node
/* v1.1 chart test: real 1m history -> jsdom + real canvas -> 180 candles,
 * replay markers, tooltip payload, zero console errors, PNG export as evidence. */
const fs = require("fs"), path = require("path");
const { JSDOM } = require("/home/user/node_modules/jsdom");

const ROOT = path.resolve(__dirname, "..");
const BASE = "https://data-api.binance.vision";
const SYM = "XAUTUSDT";

async function page1m(totalMs) {
  const step = 60000 * 1000;
  const now = Date.now();
  let out = [];
  for (let t = now - totalMs; t < now; t += step) {
    const u = `${BASE}/api/v3/klines?symbol=${SYM}&interval=1m&startTime=${t}&endTime=${Math.min(t + step - 1, now)}&limit=1000`;
    const j = await (await fetch(u)).json();
    if (Array.isArray(j)) out = out.concat(j.map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] })));
  }
  const seen = {}; return out.filter(k => seen[k.t] ? false : (seen[k.t] = 1)).sort((a, b) => a.t - b.t);
}

(async () => {
  const engine = require(path.join(ROOT, "assets/engine.js"));
  const all = await page1m(3 * 86400000);
  console.log(`downloaded 1m bars: ${all.length} (${new Date(all[0].t).toISOString()} -> ${new Date(all[all.length - 1].t).toISOString()})`);

  // Find a real 180-bar window that actually contains a gate-passing signal.
  let chosen = null;
  const W = 1000, BARS = 180;
  for (let end = all.length; end >= W; end -= 30) {
    const win = all.slice(end - W, end);
    const m1 = win, m5 = engine.aggFrom(win, win.length - 1, 5), m15 = engine.aggFrom(win, win.length - 1, 15);
    if (m5.length < 60 || m15.length < 60) continue;
    const rep = engine.replaySignals({ m1, m5, m15 }, { count: BARS });
    if (rep.ok && rep.markers.length > 0) {
      chosen = { m1, m5, m15, rep, endT: win[win.length - 1].t };
      break;
    }
  }
  if (!chosen) { console.log("NO_SIGNAL_WINDOW_FOUND"); process.exit(2); }
  const asOf = new Date(chosen.endT).toISOString();
  console.log(`chosen window ends ${asOf}: replay markers=${chosen.rep.markers.length}, method=${chosen.rep.method}`);

  const html = fs.readFileSync(path.join(ROOT, "assets/index.html"), "utf8");
  const dom = new JSDOM(html, { url: "file:///android_asset/index.html", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = fetch; w.AbortController = AbortController;
  const errors = [];
  w.console.error = (...a) => errors.push(a.join(" "));
  w.console.warn = (...a) => { const s = a.join(" "); if (!/Not implemented/.test(s)) errors.push("warn: " + s); };
  w.addEventListener("error", e => errors.push(String(e.error || e.message)));

  w.eval(fs.readFileSync(path.join(ROOT, "assets/engine.js"), "utf8"));
  w.eval(fs.readFileSync(path.join(ROOT, "assets/feed.js"), "utf8"));
  const inline = html.match(/<script>([\s\S]*?)<\/script>/g).pop().replace(/^<script>/, "").replace(/<\/script>$/, "");
  w.eval(inline);

  w.DeskFeed.fetchAll = () => Promise.resolve({
    data: { m1: chosen.m1, m5: chosen.m5, m15: chosen.m15 },
    source: "binance-mirror", sourceName: "Binance (mirror)",
    resolvedSymbol: "XAUTUSDT", primarySymbol: "XAUTUSDT", aliasUsed: false,
    lastCandleTime: chosen.endT,
    attempts: [{ source: "binance-mirror", symbol: "XAUTUSDT", ok: true }]
  });

  w.analyzeNow(true);
  const t0 = Date.now();
  while (Date.now() - t0 < 15000 && !w.__chart) await new Promise(r => setTimeout(r, 200));

  const chart = w.__chart || null;
  const tip = w.__testChartPick ? w.__testChartPick(0) : null;
  const canvas = w.document.getElementById("chart");
  const stCount = w.document.getElementById("stCount").textContent;
  const stLast = w.document.getElementById("stLast").textContent;

  // export a PNG of the real canvas for visual evidence
  let png = null;
  try {
    let buf = null;
    if (typeof canvas.toBuffer === "function") buf = canvas.toBuffer("image/png");
    else {
      const url = canvas.toDataURL("image/png");
      buf = Buffer.from(url.split(",")[1], "base64");
    }
    png = path.join(ROOT, "work/chart_evidence.png");
    fs.writeFileSync(png, buf);
    console.log(`png bytes: ${buf.length} -> ${png}`);
  } catch (e) { console.log("png export failed: " + e.message); }

  const out = {
    window_as_of: asOf,
    chart_bars: chart ? chart.bars : null,
    chart_markers: chart ? chart.markers : null,
    chart_method: chart ? chart.method : null,
    canvas_px: canvas.width + "x" + canvas.height,
    stats_signals: stCount,
    stats_last_signal: stLast,
    tooltip: tip ? tip.replace(/\s+/g, " ").trim() : null,
    console_errors: errors
  };
  console.log(JSON.stringify(out, null, 2));

  const ok = chart && chart.bars === 180 && chart.markers >= 1 && !!tip &&
    /ورود/.test(tip) && errors.length === 0;
  console.log(ok ? "CHART_TEST_OK" : "CHART_TEST_FAIL");
  process.exit(ok ? 0 : 1);
})();
