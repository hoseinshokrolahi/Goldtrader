/* ============================================================================
 * GoldDesk Signal Journal (v2.1)
 * ============================================================================
 * Records EVERY live signal the app sees, updates the open trade's trail and
 * closes it with the engine's own exit, so live output can be compared with
 * the backtest CSV (same columns, same R arithmetic).
 *
 * Storage: JSON document behind a pluggable adapter
 *   - Android: files/journal.json written atomically (tmp + rename) via bridge
 *   - browser/tests: localStorage
 *
 * Honest limits encoded in the data:
 *   - `gaps` records periods when the app was not checking (> 2h). The journal
 *     can only contain what the phone was awake for.
 *   - capped at 500 rows, oldest pruned.
 * ==========================================================================*/
(function (root) {
  "use strict";

  var GAP_MS = 2 * 3600 * 1000;     // > 2h between checks = missed coverage
  var CAP = 500;
  var COST_RT = 0.0012;             // 0.04% fee + 0.02% slippage per side
  var COLS = ["id", "signal_time_utc", "direction", "entry_price", "stop_initial",
    "atr_at_entry", "trail_level_final", "exit_time_utc", "exit_price", "exit_reason",
    "bars_held", "r_gross", "r_net", "regime_4h", "agents_overlay", "source", "app_version"];

  function iso(ms) { return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"); }
  function num(x, d) { return (x === null || x === undefined || isNaN(x)) ? "" : (Math.round(x * Math.pow(10, d)) / Math.pow(10, d)); }

  function defaultStorage() {
    if (root.AndroidJournal && root.AndroidJournal.load) {
      return { load: function () { return root.AndroidJournal.load(); },
               save: function (s) { root.AndroidJournal.save(s); } };
    }
    return {
      load: function () { try { return root.localStorage.getItem("journal"); } catch (e) { return null; } },
      save: function (s) { try { root.localStorage.setItem("journal", s); } catch (e) {} }
    };
  }

  function empty() { return { v: 1, nextId: 1, trades: [], gaps: [], lastCheck: null }; }

  function create(options) {
    options = options || {};
    var store = options.storage || defaultStorage();
    var version = options.appVersion || "2.1";
    var data = empty();

    function load() {
      try {
        var raw = store.load();
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && parsed.trades) data = parsed;
        }
      } catch (e) { data = empty(); }
      if (!data.gaps) data.gaps = [];
      if (!data.nextId) data.nextId = data.trades.length + 1;
      return data;
    }

    function serialize() { return JSON.stringify(data); }

    function save() {
      try { store.save(serialize()); } catch (e) {}
    }

    function overlayString(overlay) {
      return (overlay || []).map(function (a) {
        return a.id + ":" + a.stance + "/" + Math.round((a.conf || 0) * 100);
      }).join("|");
    }

    function openRow(direction) {
      for (var i = data.trades.length - 1; i >= 0; i--) {
        if (data.trades[i].status === "OPEN" && data.trades[i].direction === direction) return data.trades[i];
      }
      return null;
    }

    function makeRow(pos, st, run) {
      var id = "T" + String(data.nextId++).padStart(4, "0");
      return {
        id: id, status: "OPEN",
        signal_time_utc: iso(pos.entryTs), direction: pos.dir,
        entry_price: num(pos.entry, 2), stop_initial: num(pos.initStop, 2),
        atr_at_entry: num(pos.atr, 4), trail_level_final: num(pos.stop, 2),
        exit_time_utc: "", exit_price: "", exit_reason: "OPEN",
        bars_held: pos.bars || 0, r_gross: "", r_net: "",
        regime_4h: pos.regime || st.regime || "",
        agents_overlay: overlayString(st.overlay),
        source: run.source || "", app_version: version,
        _dirSign: pos.dir === "LONG" ? 1 : -1
      };
    }

    function closeRow(row, lc) {
      var entry = Number(row.entry_price), stop = Number(row.stop_initial);
      var risk = Math.abs(entry - stop);
      var sign = row.direction === "LONG" ? 1 : -1;
      var exitPx = Number(lc.exitPrice);
      var gross = risk > 0 ? sign * (exitPx - entry) / risk : 0;
      var cost = risk > 0 ? COST_RT * entry / risk : 0;
      row.trail_level_final = num(lc.trail != null ? lc.trail : lc.exitPrice, 2);
      row.exit_time_utc = iso(lc.exitTs);
      row.exit_price = num(exitPx, 2);
      row.exit_reason = lc.reason === "MAXHOLD" ? "TIMECAP" : (lc.reason || "TRAIL");
      row.bars_held = lc.bars != null ? lc.bars : row.bars_held;
      row.r_gross = num(gross, 4);
      row.r_net = num(gross - cost, 4);
      row.status = "CLOSED";
      return row;
    }

    /** One journal update per analysis run (every 15 min, or manual). */
    function onRun(run) {
      var now = run.now || Date.now();
      var st = run.state;
      if (!st) return summary();

      if (data.lastCheck && now - data.lastCheck > GAP_MS) {
        data.gaps.push({ from: iso(data.lastCheck), to: iso(now),
                         hours: +( (now - data.lastCheck) / 3600000 ).toFixed(1) });
        if (data.gaps.length > 100) data.gaps = data.gaps.slice(-100);
      }
      data.lastCheck = now;

      var pos = st.position;
      if (pos) {
        var row = openRow(pos.dir);
        if (row && row.signal_time_utc !== iso(pos.entryTs)) row = null;
        if (!row) {
          // a signal appearing after a previous position closed
          data.trades.forEach(function (r) { if (r.status === "OPEN") r.status = "STALE"; });
          row = makeRow(pos, st, run);
          data.trades.push(row);
        } else {
          row.trail_level_final = num(pos.stop, 2);
          row.bars_held = pos.bars || row.bars_held;
        }
      } else {
        var lc = st.lastClosed;
        data.trades.forEach(function (r) {
          if (r.status !== "OPEN") return;
          if (lc && iso(lc.entryTs) === r.signal_time_utc && lc.dir === r.direction) {
            closeRow(r, lc);
          }
        });
      }

      prune();
      save();
      return summary();
    }

    function prune() {
      if (data.trades.length <= CAP) return;
      var active = data.trades.filter(function (t) { return t.status === "OPEN"; });
      var closed = data.trades.filter(function (t) { return t.status !== "OPEN"; });
      var keep = Math.max(0, CAP - active.length);
      data.trades = closed.slice(closed.length - keep).concat(active);
    }

    function closed() { return data.trades.filter(function (t) { return t.status === "CLOSED"; }); }

    function summary() {
      var c = closed();
      var rs = c.map(function (t) { return Number(t.r_net); }).filter(function (x) { return !isNaN(x); });
      var wins = rs.filter(function (x) { return x > 0; });
      var total = rs.reduce(function (a, b) { return a + b; }, 0);
      return {
        closed: c.length,
        wins: wins.length,
        winRate: rs.length ? +(wins.length / rs.length * 100).toFixed(1) : 0,
        totalR: +total.toFixed(2),
        avgR: rs.length ? +(total / rs.length).toFixed(3) : 0,
        open: data.trades.filter(function (t) { return t.status === "OPEN"; }).length,
        gaps: data.gaps.length,
        rows: data.trades.length,
        backtest: { trades: 18, winRate: 33.3, totalR: 1.64 },
        delta: { trades: c.length - 18, winRate: +( (rs.length ? wins.length / rs.length * 100 : 0) - 33.3).toFixed(1),
                 totalR: +(total - 1.64).toFixed(2) }
      };
    }

    function csv() {
      var lines = [COLS.join(",")];
      var rows = data.trades.slice().sort(function (a, b) {
        return String(a.signal_time_utc).localeCompare(String(b.signal_time_utc));
      });
      var D = { entry_price: 2, stop_initial: 2, trail_level_final: 2, exit_price: 2,
                atr_at_entry: 4, r_gross: 4, r_net: 4, bars_held: 0 };
      rows.forEach(function (t) {
        lines.push(COLS.map(function (c) {
          var v = t[c];
          if (v !== "" && v !== null && v !== undefined && D[c] !== undefined && !isNaN(Number(v))) {
            v = Number(v).toFixed(D[c]);
          }
          if (v === null || v === undefined) return "";
          var s = String(v);
          if (s.indexOf(",") >= 0 || s.indexOf('"') >= 0) s = '"' + s.replace(/"/g, '""') + '"';
          return s;
        }).join(","));
      });
      return lines.join("\n") + "\n";
    }

    function summaryJson() {
      var s = summary();
      var times = data.trades.map(function (t) { return t.signal_time_utc; }).sort();
      return JSON.stringify({
        app_version: version,
        generated_at: iso(Date.now()),
        range: { from: times[0] || null, to: times[times.length - 1] || null },
        closed_trades: s.closed,
        live_win_rate: s.winRate,
        live_total_r: s.totalR,
        avg_r: s.avgR,
        backtest_reference: s.backtest,
        delta: s.delta,
        coverage_gaps: data.gaps.length,
        rows_capped_at: CAP
      }, null, 1);
    }

    function rows() {
      return data.trades.slice().sort(function (a, b) {
        return String(b.signal_time_utc).localeCompare(String(a.signal_time_utc));
      });
    }
    function gaps() { return data.gaps.slice(); }
    function reset() { data = empty(); save(); }

    load();
    return { onRun: onRun, summary: summary, rows: rows, gaps: gaps, csv: csv,
             summaryJson: summaryJson, save: save, load: load, reset: reset,
             COLS: COLS, CAP: CAP, GAP_MS: GAP_MS };
  }

  var API = { create: create, COLS: COLS, CAP: CAP, GAP_MS: GAP_MS, iso: iso };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.DeskJournal = API;
})(typeof window !== "undefined" ? window : globalThis);
