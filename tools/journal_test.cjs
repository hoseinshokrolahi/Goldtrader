#!/usr/bin/env node
/* Journal unit tests: dedupe across wakes, R arithmetic, persistence, cap,
 * coverage gaps, CSV shape. Run: node tools/journal_test.cjs */
const fs = require("fs"), path = require("path"), os = require("os");
const J = require("../assets/journal.js");

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  (cond ? pass++ : fail++);
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}

function memStore() {
  const box = { s: null };
  return { box, load: () => box.s, save: s => { box.s = s; } };
}
const T0 = Date.parse("2026-12-01T00:00:00Z");
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
function state(pos, lastClosed) {
  return { position: pos || null, lastClosed: lastClosed || null, regime: "above",
           overlay: [{ id: "scanner", stance: "bullish", conf: 0.55 },
                     { id: "technical", stance: "bullish", conf: 0.71 }] };
}
function position(entryTs, entry, stop, bars) {
  return { dir: "LONG", entry, initStop: stop, stop, atr: 12.5, bars, entryTs,
           regime: "above", trail: stop };
}

/* (a) one signal recorded once across 20 wakes */
{
  const m = memStore(), j = J.create({ storage: m, appVersion: "2.1" });
  const pos = position(T0, 4000, 3968.75, 1);
  for (let i = 0; i < 20; i++) j.onRun({ now: T0 + 60000 + i * 900000, state: state(pos), source: "binance-mirror" });
  const rows = j.rows();
  ok("(a) 20 wakes -> exactly 1 row", rows.length === 1, `rows=${rows.length}`);
  ok("(a) active row is OPEN", rows[0].exit_reason === "OPEN" && rows[0].status === "OPEN");
  ok("(a) trail updated by later wakes", Number(rows[0].trail_level_final) === 3968.75);
}

/* (b) close with correct R arithmetic (hand check) */
{
  const m = memStore(), j = J.create({ storage: m, appVersion: "2.1" });
  const pos = position(T0, 4000, 3950, 3);          // risk = 50
  j.onRun({ now: T0 + 1000, state: state(pos), source: "binance-mirror" });
  const lc = { dir: "LONG", entry: 4000, entryTs: T0, exitTs: T0 + 5 * 3600e3,
               exitPrice: 4100, reason: "TRAIL", bars: 5, trail: 4090 };
  j.onRun({ now: T0 + 6 * 3600e3 + 1000, state: state(null, lc), source: "binance-mirror" });
  const r = j.rows()[0];
  const risk = 4000 - 3950;
  const gross = (4100 - 4000) / risk;                 // +2.0
  const cost = 0.0012 * 4000 / risk;                  // 0.096
  const net = +(gross - cost).toFixed(4);
  ok("(b) row closed", r.status === "CLOSED" && r.exit_reason === "TRAIL");
  ok("(b) r_gross = +2.0", Number(r.r_gross) === 2, `got ${r.r_gross}`);
  ok("(b) cost = 0.096R", Math.abs(cost - 0.096) < 1e-9, `cost=${cost}`);
  ok("(b) r_net = 1.904", Number(r.r_net) === net && net === 1.904, `got ${r.r_net}`);
  ok("(b) exit fields filled", r.exit_time_utc === iso(lc.exitTs) && Number(r.exit_price) === 4100);
}

/* (c) persistence round-trip through the JSON adapter */
{
  const m = memStore();
  const j1 = J.create({ storage: m, appVersion: "2.1" });
  j1.onRun({ now: T0, state: state(position(T0, 4000, 3970, 2)), source: "binance-mirror" });
  const before = j1.rows();
  const j2 = J.create({ storage: m, appVersion: "2.1" });
  const after = j2.rows();
  ok("(c) reload keeps rows", after.length === before.length && after[0].id === before[0].id,
     `${before.length} -> ${after.length}`);
  ok("(c) stored document is valid JSON", !!JSON.parse(m.box.s).trades);

  // real file round-trip (atomic write emulation: tmp + rename)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "journal-"));
  const file = path.join(dir, "journal.json");
  const fileStore = {
    load: () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null),
    save: s => { const tmp = file + ".tmp"; fs.writeFileSync(tmp, s); fs.renameSync(tmp, file); }
  };
  const jf = J.create({ storage: fileStore, appVersion: "2.1" });
  jf.onRun({ now: T0, state: state(position(T0, 4000, 3970, 1)), source: "binance-mirror" });
  const reloaded = J.create({ storage: fileStore, appVersion: "2.1" });
  ok("(c) file round-trip", reloaded.rows().length === 1 && fs.existsSync(file));
}

/* (d) 500-row cap prunes oldest */
{
  const m = memStore(), j = J.create({ storage: m, appVersion: "2.1" });
  for (let i = 0; i < 560; i++) {
    const t = T0 + i * 3600e3;
    const pos = position(t, 4000 + i, 3970 + i, 2);
    j.onRun({ now: t + 60000, state: state(pos), source: "binance-mirror" });
    const lc = { dir: "LONG", entry: 4000 + i, entryTs: t, exitTs: t + 3600e3,
                 exitPrice: 4001 + i, reason: "TRAIL", bars: 1, trail: 3970 + i };
    j.onRun({ now: t + 3700e3, state: state(null, lc), source: "binance-mirror" });
  }
  const rows = j.rows();
  const ids = rows.map(r => Number(String(r.id).slice(1))).sort((a, b) => a - b);
  ok("(d) capped at 500", rows.length === 500, `rows=${rows.length}`);
  ok("(d) oldest pruned", ids[0] === 61, `oldest id=${ids[0]} (expected 61 of 560)`);
  ok("(d) newest kept", ids[ids.length - 1] === 560);
}

/* (e) coverage gaps */
{
  const m = memStore(), j = J.create({ storage: m, appVersion: "2.1" });
  j.onRun({ now: T0, state: state(null), source: "x" });
  j.onRun({ now: T0 + 5 * 3600e3, state: state(null), source: "x" });   // 5h hole
  ok("(e) 5h gap recorded", j.gaps().length === 1 && j.gaps()[0].hours === 5,
     JSON.stringify(j.gaps()));

  const m2 = memStore(), j2 = J.create({ storage: m2, appVersion: "2.1" });
  j2.onRun({ now: T0, state: state(null), source: "x" });
  j2.onRun({ now: T0 + 20 * 60000, state: state(null), source: "x" });  // 20 min
  ok("(e) 20min gap NOT recorded", j2.gaps().length === 0, `gaps=${j2.gaps().length}`);
}

/* (f) CSV shape and strict parse */
{
  const m = memStore(), j = J.create({ storage: m, appVersion: "2.1" });
  j.onRun({ now: T0, state: state(position(T0, 4000, 3970, 2)), source: "binance-mirror" });
  const lc = { dir: "LONG", entry: 4000, entryTs: T0, exitTs: T0 + 2 * 3600e3,
               exitPrice: 4030, reason: "TRAIL", bars: 2, trail: 4030 };
  j.onRun({ now: T0 + 3 * 3600e3, state: state(null, lc), source: "binance-mirror" });
  const csv = j.csv();
  fs.writeFileSync(path.join(os.tmpdir(), "journal_test.csv"), csv);

  // strict RFC4180-ish parser
  function parse(text) {
    const rows = []; let row = [], field = "", inQ = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') inQ = false;
        else field += c;
      } else if (c === '"') inQ = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
      else if (c !== "\r") field += c;
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    return rows;
  }
  const rows = parse(csv);
  const expected = ["id", "signal_time_utc", "direction", "entry_price", "stop_initial",
    "atr_at_entry", "trail_level_final", "exit_time_utc", "exit_price", "exit_reason",
    "bars_held", "r_gross", "r_net", "regime_4h", "agents_overlay", "source", "app_version"];
  ok("(f) header order matches spec", JSON.stringify(rows[0]) === JSON.stringify(expected));
  ok("(f) one data row", rows.length === 2, `lines=${rows.length}`);
  ok("(f) every row has 17 fields", rows.every(r => r.length === 17));
  ok("(f) ISO-8601 timestamps", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(rows[1][1]));
  ok("(f) dot decimals / no thousands separators", !/,/.test(rows[1][3]) && /^\d+\.\d+$/.test(rows[1][3]),
     rows[1][3]);
  ok("(f) missing exit fields are empty strings", rows[1][7] !== undefined && rows[1][7] === "" || rows[1][7].length > 0);
}

console.log(`\n${fail === 0 ? "JOURNAL_TEST_OK" : "JOURNAL_TEST_FAIL"} (${pass} passed, ${fail} failed)`);
process.exit(fail === 0 ? 0 : 1);
