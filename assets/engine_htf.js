/* ============================================================================
 * GoldDesk HTF engine — 1h decisions, 4h regime, ATR trailing exit (v2.0)
 * ============================================================================
 * Faithful port of golddesk_htf.py / GoldDeskAlgorithm.cs (v3):
 *   - Donchian breakout of the previous 24 CLOSED 1h bars (current bar excluded)
 *   - 4h EMA50 regime filter (built from 1h/4h closes)
 *   - stop 2.5x Wilder ATR(1h); trail 3.0x ATR from the best price
 *   - no fixed TP, 7-day safety cap, one position at a time
 *   - cost rule: stop distance >= 4x round-trip cost (0.12%)
 *
 * Two exit-precision modes:
 *   mode '1m' — exits evaluated on 1m bars (what the Python harness does;
 *               used by the Node parity/backtest test)
 *   mode '1h' — exits evaluated on closed 1h bars (what the phone runs: it
 *               cannot hold 30 days of 1m bars; documented delta in the report)
 *
 * The six agents are computed as a SOFT overlay only. They never block an entry.
 * ==========================================================================*/
(function (root) {
  "use strict";

  var CFG = {
    donchian: 24,
    ema4h: 50,
    stopAtr: 2.5,
    trailAtr: 3.0,
    maxHoldHours: 168,
    atrPeriod: 14,
    minStopToCost: 4.0,
    roundTripCost: 0.0012,   // 0.04% fee + 0.02% slip, per side
    basis: "structural"      // entry trigger = Donchian breakout, agents advisory
  };

  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function mean(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; }
  function round(x, d) { var p = Math.pow(10, d || 2); return Math.round(x * p) / p; }

  /* ---------- indicators (identical formulas to the Python harness) -------- */
  function atrSeries(h1, period) {
    var out = new Array(h1.length).fill(null);
    if (h1.length < period + 2) return out;
    var alpha = 1 / period;
    var atr = null, prevClose = h1[0].c;
    for (var i = 1; i < h1.length; i++) {
      var b = h1[i];
      var tr = Math.max(b.h - b.l, Math.abs(b.h - prevClose), Math.abs(b.l - prevClose));
      atr = (atr === null) ? tr : atr + alpha * (tr - atr);
      out[i] = atr;
      prevClose = b.c;
    }
    return out;
  }

  function ema(values, period) {
    if (!values.length) return 0;
    var alpha = 2 / (period + 1), e = values[0];
    for (var i = 1; i < values.length; i++) e += alpha * (values[i] - e);
    return e;
  }

  function rsi(closes, period) {
    period = period || 14;
    if (closes.length < 2) return 50;
    var up = 0, dn = 0, alpha = 1 / period;
    for (var i = 1; i < closes.length; i++) {
      var d = closes[i] - closes[i - 1];
      up += alpha * ((d > 0 ? d : 0) - up);
      dn += alpha * ((d < 0 ? -d : 0) - dn);
    }
    if (dn === 0) return 100;
    return 100 - 100 / (1 + up / dn);
  }

  /* ---------- 4h regime aligned to closed 1h bars -------------------------
   * A 4h bar may only be used after its close (open + 4h). */
  function regimeFor(h4, t) {
    var last = null;
    for (var i = 0; i < h4.length; i++) {
      if (h4[i].t + 4 * 3600000 <= t) last = h4[i];
      else break;
    }
    return last;
  }

  function ema4hAt(h4, t) {
    var closes = [];
    for (var i = 0; i < h4.length; i++) {
      if (h4[i].t + 4 * 3600000 <= t) closes.push(h4[i].c);
      else break;
    }
    if (closes.length < CFG.ema4h) return null;
    return ema(closes, CFG.ema4h);
  }

  /* ---------- six-agent overlay (advisory, never a veto) ------------------ */
  function overlay(h1, i, h4ema) {
    var n = i + 1;
    var closes = h1.slice(0, n).map(function (k) { return k.c; });
    var price = closes[n - 1];
    var r = rsi(closes, 14);
    var fast = mean(closes.slice(Math.max(0, n - 20)));
    var slow = mean(closes.slice(Math.max(0, n - 50)));
    var m20 = n > 21 ? (price / closes[n - 21] - 1) * 100 : 0;
    var score = (price > fast ? 0.45 : -0.45) + (fast > slow ? 0.35 : -0.35) + clamp(m20 / 15, -0.35, 0.35);
    if (r > 75) score -= 0.30; else if (r < 30) score += 0.20;
    score = clamp(score, -1.3, 1.3);
    var stance = score >= 0.2 ? "bullish" : score <= -0.2 ? "bearish" : "neutral";
    var regime = h4ema == null ? "unknown" : (price > h4ema ? "above" : "below");
    var bull = score > 0.25 ? 0.55 + Math.min(0.3, score * 0.25) : 0.42;
    var bear = score < -0.25 ? 0.55 + Math.min(0.33, -score * 0.25) : 0.42;
    return [
      { id: "scanner", name: "اسکنر بازار", stance: stance, conf: 0.55,
        note: "نقدینگی و رژیم نوسان روی ۱h" },
      { id: "fundamentals", name: "تحلیل بنیادی", stance: "neutral", conf: 0.40,
        note: "بدون P/E برای توکن طلا؛ فقط بیس/نوسان" },
      { id: "technical", name: "تحلیل تکنیکال", stance: stance, conf: round(clamp(0.45 + Math.abs(score) * 0.55, 0.45, 0.92), 3),
        note: "RSI " + r.toFixed(0) + " · مومنتوم ۲۰h " + (m20 >= 0 ? "+" : "") + m20.toFixed(2) + "٪ · EMA50(4h): " +
              (regime === "above" ? "بالاتر" : "پایین‌تر") },
      { id: "bull", name: "پژوهشگر گاوی", stance: bull >= 0.55 ? "bullish" : "neutral", conf: round(bull, 3),
        note: "قدرت سمت خرید در ساختار فعلی" },
      { id: "bear", name: "پژوهشگر خرسی", stance: bear >= 0.55 ? "bearish" : "neutral", conf: round(bear, 3),
        note: "قدرت سمت فروش در ساختار فعلی" },
      { id: "risk", name: "مدیر ریسک", stance: "neutral", conf: round(clamp(0.4 + Math.abs(score) * 0.2, 0.4, 0.7), 3),
        note: "تعیین‌کننده نیست؛ فقط زمینه. تریگر = شکست دانچیان" }
    ];
  }

  /* ---------- core replay / state ----------------------------------------
   * data: {h1:[...], h4:[...], m1:[...]?}
   * opts: {mode:'1m'|'1h', startTs, endTs}
   */
  function run(data, opts) {
    opts = opts || {};
    var h1 = (data.h1 || []).filter(function (b) { return isFinite(b.c); });
    var h4 = data.h4 || [];
    var m1 = data.m1 || null;
    var mode = opts.mode || (m1 && m1.length ? "1m" : "1h");
    var startTs = opts.startTs || 0;
    var endTs = opts.endTs || Infinity;

    // Python computes ATR over the full resampled series (including the still
    // forming bucket) and then indexes it by closed bars. Mirror that exactly
    // when the caller supplies the full series (offline parity test).
    var atrSource = data.h1All || h1;
    var atrFull = atrSeries(atrSource, CFG.atrPeriod);
    var atrByT = {};
    for (var ai = 0; ai < atrSource.length; ai++) atrByT[atrSource[ai].t] = atrFull[ai];
    var atrArr = h1.map(function (b) { return atrByT[b.t]; });
    var trades = [];
    var lastExitTs = -1;
    var skippedCost = 0, skippedOverlap = 0;
    var lastSignal = null;

    for (var i = CFG.donchian; i < h1.length; i++) {
      var bar = h1[i];
      if (bar.t < startTs || bar.t >= endTs) continue;
      var atr = atrArr[i];
      if (!atr || !isFinite(atr)) continue;

      var prior = h1.slice(i - CFG.donchian, i);       // current bar excluded
      var hi = -Infinity, lo = Infinity;
      for (var k = 0; k < prior.length; k++) {
        if (prior[k].h > hi) hi = prior[k].h;
        if (prior[k].l < lo) lo = prior[k].l;
      }
      var dir = bar.c > hi ? 1 : (bar.c < lo ? -1 : 0);
      if (!dir) continue;

      var ema4 = ema4hAt(h4, bar.t);
      if (ema4 == null) continue;                 // not enough 4h context yet
      if (dir > 0 && !(bar.c > ema4)) continue;
      if (dir < 0 && !(bar.c < ema4)) continue;

      var stopPct = CFG.stopAtr * atr / bar.c;
      if (stopPct < CFG.minStopToCost * CFG.roundTripCost) { skippedCost++; continue; }

      if (i + 1 >= h1.length) continue;
      var next = h1[i + 1];
      if (next.t <= lastExitTs) { skippedOverlap++; continue; }

      // entry: 1h mode -> next bar open; 1m mode -> close of the first 1m bar of that hour
      var entry, entryTs, m1Start = null;
      if (mode === "1m" && m1 && m1.length) {
        m1Start = firstIndexAtOrAfter(m1, next.t);
        if (m1Start < 0) continue;
        entry = m1[m1Start].c;
        entryTs = m1[m1Start].t;
      } else {
        entry = next.o;
        entryTs = next.t;
      }
      var risk = CFG.stopAtr * atr;
      var stop = entry - dir * risk;
      var best = entry;
      var exitTs = null, exitPx = null, reason = null, bars = 0;

      if (mode === "1m" && m1 && m1.length) {
        for (var j = m1Start + 1; j < m1.length && j <= m1Start + CFG.maxHoldHours * 60; j++) {
          var b = m1[j];
          if ((dir > 0 && b.l <= stop) || (dir < 0 && b.h >= stop)) {
            exitTs = b.t; exitPx = stop;
            reason = (dir > 0 && best > entry) || (dir < 0 && best < entry) ? "TRAIL" : "STOP";
            bars = j - m1Start; break;
          }
          best = dir > 0 ? Math.max(best, b.h) : Math.min(best, b.l);
          var cand = best - dir * CFG.trailAtr * atr;
          stop = dir > 0 ? Math.max(stop, cand) : Math.min(stop, cand);
          if (j === m1Start + CFG.maxHoldHours * 60) { exitTs = b.t; exitPx = b.c; reason = "MAXHOLD"; bars = j - m1Start; }
        }
      } else {
        for (var q = i + 1; q < h1.length && q <= i + CFG.maxHoldHours; q++) {
          var h = h1[q];
          if ((dir > 0 && h.l <= stop) || (dir < 0 && h.h >= stop)) {
            exitTs = h.t; exitPx = stop;
            reason = (dir > 0 && best > entry) || (dir < 0 && best < entry) ? "TRAIL" : "STOP";
            bars = q - i; break;
          }
          best = dir > 0 ? Math.max(best, h.h) : Math.min(best, h.l);
          var c2 = best - dir * CFG.trailAtr * atr;
          stop = dir > 0 ? Math.max(stop, c2) : Math.min(stop, c2);
          if (q === i + CFG.maxHoldHours) { exitTs = h.t; exitPx = h.c; reason = "MAXHOLD"; bars = q - i; }
        }
      }
      if (exitTs === null) {
        // still open at the end of data: report it, do not count as a closed trade
        trades.push({
          open: true, dir: dir > 0 ? "LONG" : "SHORT", entry: round(entry, 2),
          entryTs: entryTs, entryBar: bar.t, stop: round(stop, 2), initStop: round(entry - dir * risk, 2),
          atr: round(atr, 4), atrPct: round(atr / bar.c * 100, 3), trail: round(stop, 2),
          bars: h1.length - 1 - i, regime: ema4 == null ? "unknown" : (bar.c > ema4 ? "above" : "below")
        });
        // mirror the Python harness: an unresolved trade is excluded from stats
        // and does NOT block later signals
        continue;
      }

      var gross = dir * (exitPx - entry) / risk;
      var cost = CFG.roundTripCost * entry / risk;
      trades.push({
        open: false, dir: dir > 0 ? "LONG" : "SHORT", entry: round(entry, 2), entryTs: entryTs,
        entryBar: bar.t, stop: round(entry - dir * risk, 2), initStop: round(entry - dir * risk, 2),
        atr: round(atr, 4), atrPct: round(atr / bar.c * 100, 3),
        exitTs: exitTs, exitPrice: round(exitPx, 2), exitTsRaw: exitTs,
        trail: round(stop, 2), bars: bars, reason: reason,
        R_gross: round(gross, 4), costR: round(cost, 4), R_net: round(gross - cost, 4),
        regime: ema4 == null ? "unknown" : (bar.c > ema4 ? "above" : "below")
      });
      lastExitTs = exitTs;
      lastSignal = { bar: i, dir: dir, atr: atr, ema4: ema4 };
    }

    return { mode: mode, trades: trades, skippedCost: skippedCost, skippedOverlap: skippedOverlap, lastSignal: lastSignal };
  }

  function firstIndexAtOrAfter(arr, t) {
    var lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (arr[mid].t >= t) { ans = mid; hi = mid - 1; } else lo = mid + 1;
    }
    return ans;
  }

  /* ---------- live state for the app -------------------------------------
   * Returns the currently open position (if the last trade is still open),
   * the latest closed trade, and the regime/overlay for the newest closed bar. */
  function state(data) {
    var r = run(data, { mode: "1h" });
    var open = null, lastClosed = null;
    for (var i = r.trades.length - 1; i >= 0; i--) {
      var t = r.trades[i];
      if (t.open) open = t; else if (!lastClosed) lastClosed = t;
      if (open && lastClosed) break;
    }
    var h1 = data.h1 || [], h4 = data.h4 || [];
    var idx = h1.length - 1;
    var bar = h1[idx];
    var atr = atrSeries(h1, CFG.atrPeriod)[idx];
    var ema4 = bar ? ema4hAt(h4, bar.t) : null;
    var regime = (bar && ema4 != null) ? (bar.c > ema4 ? "above" : "below") : "unknown";

    // raw breakout state of the newest closed bar (for the "no signal" text)
    var hi = -Infinity, lo = Infinity;
    if (idx >= CFG.donchian) {
      for (var k = idx - CFG.donchian; k < idx; k++) { if (h1[k].h > hi) hi = h1[k].h; if (h1[k].l < lo) lo = h1[k].l; }
    }
    var broke = bar ? (bar.c > hi ? "LONG" : (bar.c < lo ? "SHORT" : null)) : null;
    var stopPct = (bar && atr) ? CFG.stopAtr * atr / bar.c * 100 : null;

    return {
      ok: !!bar && !!atr,
      lastBarTs: bar ? bar.t + 3600000 : null,
      price: bar ? bar.c : null,
      atr: atr ? round(atr, 4) : null,
      atrPct: (atr && bar) ? round(atr / bar.c * 100, 3) : null,
      regime: regime,
      ema4h: ema4 == null ? null : round(ema4, 2),
      donHi: hi === -Infinity ? null : round(hi, 2),
      donLo: lo === Infinity ? null : round(lo, 2),
      boxBreak: broke,
      stopPct: stopPct == null ? null : round(stopPct, 3),
      costOk: stopPct != null ? stopPct >= CFG.minStopToCost * CFG.roundTripCost * 100 : false,
      position: open,
      lastClosed: lastClosed,
      overlay: bar ? overlay(h1, idx, ema4) : [],
      skippedCost: r.skippedCost
    };
  }

  var API = { CFG: CFG, run: run, state: state, atrSeries: atrSeries, ema: ema, rsi: rsi, round: round };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.DeskHTF = API;
})(typeof window !== "undefined" ? window : globalThis);
