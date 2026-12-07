#!/usr/bin/env node
/* DOM test of the journal tab. Rows used here are TEST FIXTURES, not live signals. */
const fs = require("fs"), path = require("path"), zlib = require("zlib");
const { JSDOM } = require("/home/user/node_modules/jsdom");

const ROOT = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "assets/index.html"), "utf8");

function load1m() {
  const f = f => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, f)))).candles;
  return [...f("files/xautusdt_1m_oos_30d.json.gz"), ...f("files/xautusdt_1m_30d.json.gz")]
    .sort((a, b) => a.t - b.t);
}
function resample(m1, minutes) {
  const span = minutes * 60000, out = []; let cur = null;
  for (const k of m1) {
    const b = Math.floor(k.t / span) * span;
    if (!cur || cur.b !== b) { if (cur) out.push(cur); cur = { b, t: b, o: k.o, h: k.h, l: k.l, c: k.c, n: 1 }; }
    else { cur.h = Math.max(cur.h, k.h); cur.l = Math.min(cur.l, k.l); cur.c = k.c; cur.n++; }
  }
  if (cur) out.push(cur);
  return out.map(x => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: 0, complete: x.n === minutes }));
}

(async () => {
  const dom = new JSDOM(html, { url: "file:///android_asset/index.html", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  const errors = [];
  w.fetch = fetch;
  // in-memory journal storage standing in for the Android file bridge
  const box = { s: null };
  w.AndroidJournal = { load: () => box.s, save: s => { box.s = s; } };
  w.console.error = (...a) => errors.push(a.join(" "));
  w.addEventListener("error", e => errors.push(String(e.error || e.message)));

  for (const f of ["engine_htf.js", "journal.js", "feed.js"])
    w.eval(fs.readFileSync(path.join(ROOT, "assets", f), "utf8"));
  const inline = html.match(/<script>([\s\S]*?)<\/script>/g).pop().replace(/^<script>/, "").replace(/<\/script>$/, "");
  w.eval(inline);

  const m1 = load1m();
  const h1 = resample(m1, 60).filter(b => b.complete);
  const h4 = resample(m1, 240).filter(b => b.complete);
  w.DeskFeed.fetchHTF = () => Promise.resolve({ h1, h4, m1: m1.slice(-1000), source: "fixture-feed",
    sourceName: "fixture-feed", resolvedSymbol: "XAUTUSDT", attempts: [], lastBar: h1[h1.length - 1].t });
  w.dispatchEvent(new w.Event("load"));
  await new Promise(r => setTimeout(r, 800));

  // ---- empty state ----
  w.JOURNAL.reset();
  w.setTab("journal");
  const emptyText = w.document.getElementById("jList").textContent;

  // ---- TEST FIXTURES (explicitly synthetic, fixed numbers) ----
  const T = Date.parse("2026-12-05T00:00:00Z");
  const pos = (dir, entry, stop, atr, t, bars) => ({ dir, entry, initStop: stop, stop, atr, bars,
    entryTs: t, regime: "above", trail: stop });
  const mx = () => [{ id: "scanner", stance: "bullish", conf: 0.55 }, { id: "technical", stance: "bullish", conf: 0.7 },
    { id: "fundamentals", stance: "neutral", conf: 0.4 }, { id: "bull", stance: "bullish", conf: 0.6 },
    { id: "bear", stance: "neutral", conf: 0.45 }, { id: "risk", stance: "neutral", conf: 0.5 }];
  const st = (p, lc) => ({ position: p || null, lastClosed: lc || null, regime: "above", overlay: mx() });

  // gap: first check, then 5 hours later
  w.JOURNAL.onRun({ now: T, state: st(null), source: "fixture" });
  w.JOURNAL.onRun({ now: T + 5 * 3600e3, state: st(pos("LONG", 4000, 3950, 12, T + 4 * 3600e3, 1)), source: "fixture" });
  // close trade A at 4100 (TRAIL)
  w.JOURNAL.onRun({ now: T + 6 * 3600e3, state: st(null, { dir: "LONG", entry: 4000, entryTs: T + 4 * 3600e3,
    exitTs: T + 5 * 3600e3, exitPrice: 4100, reason: "TRAIL", bars: 1, trail: 4100 }), source: "fixture" });
  // trade B: SHORT entry 4100 stop 4150 -> exit 4140 (STOP)
  w.JOURNAL.onRun({ now: T + 7 * 3600e3, state: st(pos("SHORT", 4100, 4150, 14, T + 6 * 3600e3, 1)), source: "fixture" });
  w.JOURNAL.onRun({ now: T + 8 * 3600e3, state: st(null, { dir: "SHORT", entry: 4100, entryTs: T + 6 * 3600e3,
    exitTs: T + 7 * 3600e3, exitPrice: 4140, reason: "STOP", bars: 1, trail: 4150 }), source: "fixture" });

  // simulate opening the journal again (fresh instance from the same storage)
  w.setTab("journal");
  w.renderJournal();

  const d = w.document;
  const txt = id => d.getElementById(id).textContent.replace(/\s+/g, " ").trim();
  const rows = [...d.querySelectorAll("#jList .jrow")].filter(r => !r.classList.contains("head"));
  const gapRows = d.querySelectorAll("#jList .gaprow").length;

  // expansion
  const detailId = rows[0].getAttribute("onclick").match(/toggleJRow\(this, (\d+)\)/)[1];
  w.toggleJRow(rows[0], Number(detailId));
  const detail = d.getElementById("jd" + detailId);
  const detailVisible = detail && detail.style.display === "block";
  const detailText = detail ? detail.textContent.replace(/\s+/g, " ").trim() : "";

  const summary = { closed: txt("jClosed"), win: txt("jWin"), totalR: txt("jR"), avg: txt("jAvg") };
  const compare = txt("jCompare");

  const out = {
    fixture_note: "rows below come from tools/journal_test fixtures, NOT live signals",
    empty_state: emptyText.slice(0, 70),
    summary, comparison_row: compare,
    table_rows: rows.length, gap_markers: gapRows,
    first_row_text: rows[0] ? rows[0].textContent.replace(/\s+/g, " ").trim() : null,
    expanded: detailVisible, detail_snippet: detailText.slice(0, 120),
    console_errors: errors
  };
  console.log(JSON.stringify(out, null, 2));

  const ok = /ژورنال خالی/.test(emptyText) &&
    summary.closed === "۲" && Math.abs(parseFloat(summary.totalR.replace("+", "")) - 1.01) < 0.02 &&
    /۳۳٫۳/.test(compare) && /۱۸/.test(compare) &&
    rows.length === 2 && gapRows === 1 && detailVisible && /ATR/.test(detailText) &&
    errors.length === 0;
  console.log(ok ? "JOURNAL_DOM_OK" : "JOURNAL_DOM_FAIL");
  process.exit(ok ? 0 : 1);
})();
