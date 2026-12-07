/* ============================================================================
 * XAUUSDT SIX-AGENT DESK — deterministic analysis engine
 * Ported from trading_desk.py (stub_technical / stub_bull / stub_bear /
 * stub_risk / _score_to_stance / rsi) and extended to a 3-timeframe fusion.
 * No LLM, no API key. Pure functions -> identical output in Node and WebView.
 * ==========================================================================*/
(function (root) {
  "use strict";

  var CFG = {
    symbol: "XAUTUSDT",        // pinned instrument (v1.1)
    fast_ma: 20,
    slow_ma: 50,
    rsi_period: 14,
    atr_period: 14,
    stop_atr_mult: 1.5,      // SL = 1.5 * ATR(15m)
    tp_atr_mult: 3.0,        // TP = 3.0 * ATR(15m)  -> 1:2 R:R
    gate: 70,                // composite confidence gate
    dir_floor: 0.12,         // minimum |technical score| for a timeframe to have a direction
    neutral_band: 0.05
  };

  // ---------- small numeric helpers ----------------------------------------
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function mean(a) { var s = 0, i; for (i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : 0; }
  function stdev(a) {
    if (a.length < 2) return 0;
    var m = mean(a), s = 0, i;
    for (i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    return Math.sqrt(s / (a.length - 1));
  }
  function last(a, n) { return a.slice(Math.max(0, a.length - n)); }

  // Wilder smoothing identical to pandas .ewm(alpha=1/p, adjust=False)
  function wilder(values, period) {
    var out = [], i, prev = null;
    var alpha = 1 / period;
    for (i = 0; i < values.length; i++) {
      if (prev === null) { prev = values[i]; }
      else { prev = prev + alpha * (values[i] - prev); }
      out.push(prev);
    }
    return out;
  }

  // RSI (Wilder) — same formula as rsi() in trading_desk.py
  function rsiSeries(closes, period) {
    period = period || CFG.rsi_period;
    var up = [], down = [], i, d;
    up.push(0); down.push(0);
    for (i = 1; i < closes.length; i++) {
      d = closes[i] - closes[i - 1];
      up.push(d > 0 ? d : 0);
      down.push(d < 0 ? -d : 0);
    }
    var ru = wilder(up, period), rd = wilder(down, period), out = [];
    for (i = 0; i < closes.length; i++) {
      if (rd[i] === 0) out.push(100);
      else {
        var rs = ru[i] / rd[i];
        out.push(100 - 100 / (1 + rs));
      }
    }
    return out;
  }

  function smaAt(arr, n, idx) {
    var seg = arr.slice(Math.max(0, idx - n + 1), idx + 1);
    return mean(seg);
  }

  // ATR (Wilder) from candles [{o,h,l,c}]
  function atr(candles, period) {
    period = period || CFG.atr_period;
    var tr = [], i, c, p;
    for (i = 1; i < candles.length; i++) {
      c = candles[i]; p = candles[i - 1].c;
      tr.push(Math.max(c.h - c.l, Math.abs(c.h - p), Math.abs(c.l - p)));
    }
    if (!tr.length) return 0;
    var w = wilder(tr, period);
    return w[w.length - 1];
  }

  // ---------- per-timeframe metrics ----------------------------------------
  function tfMetrics(candles, barsPerYear, label) {
    var closes = candles.map(function (k) { return k.c; });
    var n = closes.length;
    var price = closes[n - 1];
    var rsiArr = rsiSeries(closes, CFG.rsi_period);
    var r14 = rsiArr[n - 1];
    var fast = smaAt(closes, CFG.fast_ma, n - 1);
    var slow = smaAt(closes, CFG.slow_ma, n - 1);
    var a = atr(candles, CFG.atr_period);
    var m20 = n > 21 ? (price / closes[n - 21] - 1) * 100 : 0;
    var m60 = n > 61 ? (price / closes[n - 61] - 1) * 100 : 0;

    var rets = [];
    for (var i = 1; i < n; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
    var sigma = stdev(last(rets, Math.min(200, rets.length)));
    var volAnn = sigma * Math.sqrt(barsPerYear) * 100;

    // ---- technical score: exact port of stub_technical() ----
    var score = 0;
    score += (price > fast) ? 0.45 : -0.45;
    score += (fast > slow) ? 0.35 : -0.35;
    score += clamp(m20 / 15.0, -0.35, 0.35);   // 15% move saturates (intraday gold)
    if (r14 > 75) score -= 0.30;               // overbought
    else if (r14 < 30) score += 0.20;          // oversold bounce potential
    if (volAnn > 55) score -= 0.15;
    score = clamp(score, -1.3, 1.3);

    var stance = scoreToStance(score);
    var conf = clamp(0.45 + Math.abs(score) * 0.55, 0.45, 0.92);
    var atrPct = a / price * 100;

    return {
      label: label,
      bars: n,
      price: price,
      rsi: r14,
      smaFast: fast,
      smaSlow: slow,
      atr: a,
      atrPct: atrPct,
      mom20: m20,
      mom60: m60,
      volAnn: volAnn,
      score: score,
      stance: stance,
      conf: conf
    };
  }

  function scoreToStance(score) {
    if (score >= 0.20) return "bullish";
    if (score <= -0.20) return "bearish";
    return "neutral";
  }
  function stanceFa(s) {
    return s === "bullish" ? "صعودی" : s === "bearish" ? "نزولی" : "خنثی";
  }

  // ---------- AGENT 1: market scanner --------------------------------------
  // Liquidity + volatility regime. Deterministic, from klines only.
  function agentScanner(tf, candles15) {
    var qv = 0, i, k;
    for (i = Math.max(0, candles15.length - 20); i < candles15.length; i++) {
      k = candles15[i];
      qv += (k.q != null ? k.q : k.c * k.v);
    }
    qv /= Math.min(20, candles15.length);
    // spread proxy: (high-low)/close on last 20 bars
    var spr = [];
    for (i = Math.max(0, candles15.length - 20); i < candles15.length; i++) {
      spr.push((candles15[i].h - candles15[i].l) / candles15[i].c);
    }
    var spread = mean(spr) * 100;
    var vol = tf.volAnn;

    var liq = qv > 2e6 ? 1 : qv > 5e5 ? 0.75 : qv > 1e5 ? 0.5 : 0.25;
    var regimeBonus = (vol > 6 && vol < 45) ? 0.15 : 0;   // tradable but not chaotic
    var conf = clamp(0.40 + 0.35 * liq + regimeBonus - (spread > 0.35 ? 0.15 : 0), 0.3, 0.9);

    // scanner has a directional lean only via short-term momentum
    var lean = clamp(tf.score * 0.5, -0.6, 0.6);
    var stance = scoreToStance(lean);
    var rationale = "نقدینگی ۲۰ کندل: " + fmtMoney(qv) + " دلار، اسپرد میانگین " +
      spread.toFixed(3) + "٪، نوسان سالانه " + vol.toFixed(1) + "٪ — رژیم " +
      (vol > 45 ? "پرنوسان و پرریسک" : vol < 6 ? "کم‌نوسان" : "قابل‌معامله");
    return { id: "scanner", name: "اسکنر بازار", stance: stance, conf: conf, sign: lean, rationale: rationale, liquidity: liq, spread: spread, quoteVol: qv };
  }

  // ---------- AGENT 2: fundamentals (DEGRADED for XAUUSDT) ------------------
  // There are no P/E, EPS, book-value style fundamentals for a gold token pair.
  // We degrade to a basis / volatility / trend-persistence view and say so.
  function agentFundamentals(tf15, candles15) {
    var closes = candles15.map(function (k) { return k.c; });
    // VWAP over last 200 bars as a "fair value" proxy -> basis in %
    var pv = 0, vv = 0, i, k;
    for (i = Math.max(0, candles15.length - 200); i < candles15.length; i++) {
      k = candles15[i];
      var tp = (k.h + k.l + k.c) / 3;
      pv += tp * k.v; vv += k.v;
    }
    var vwap = vv > 0 ? pv / vv : closes[closes.length - 1];
    var basis = (closes[closes.length - 1] / vwap - 1) * 100;

    // trend persistence: share of last 20 bars closing up
    var upBars = 0, n = Math.min(20, closes.length - 1);
    for (i = closes.length - n; i < closes.length; i++) if (closes[i] > closes[i - 1]) upBars++;
    var persist = upBars / n;   // 0..1

    var score = 0;
    score += clamp(basis / 0.6, -0.4, 0.4);          // premium over VWAP
    score += (persist - 0.5) * 0.8;                   // directional persistence
    if (tf15.volAnn > 40) score *= 0.6;               // unstable regime -> less conviction
    score = clamp(score, -0.8, 0.8);

    var stance = scoreToStance(score);
    var conf = clamp(0.38 + Math.abs(score) * 0.45, 0.38, 0.72);
    var rationale = "بنیادی XAUUSDT: بدون P/E و EPS (جفت‌ارز توکن طلا) — نمای جایگزین: " +
      "بیس نسبت به VWAP دویست‌کندلی " + (basis >= 0 ? "+" : "") + basis.toFixed(3) + "٪، " +
      "پایداری روند " + (persist * 100).toFixed(0) + "٪، نوسان " + tf15.volAnn.toFixed(1) +
      "٪؛ فاندینگ/بیس رسمی در دسترس نیست.";
    return { id: "fundamentals", name: "تحلیل بنیادی", stance: stance, conf: conf, sign: score, rationale: rationale, basis: basis, persist: persist, vwap: vwap, degraded: true };
  }

  // ---------- AGENT 3: technical (multi-TF weighted) ----------------------
  function agentTechnical(m1, m5, m15) {
    // 15m sets direction (weight .50), 5m confirms (.30), 1m times (.20)
    var score = 0.50 * m15.score + 0.30 * m5.score + 0.20 * m1.score;
    score = clamp(score, -1.2, 1.2);
    var stance = scoreToStance(score);
    var conf = clamp(0.45 + Math.abs(score) * 0.55, 0.45, 0.92);
    var rationale = "تکنیکال وزنی: ۱۵m " + m15.score.toFixed(2) + " («" + stanceFa(m15.stance) +
      "»، RSI " + m15.rsi.toFixed(0) + ")، ۵m " + m5.score.toFixed(2) +
      " (RSI " + m5.rsi.toFixed(0) + ")، ۱m " + m1.score.toFixed(2) +
      " (RSI " + m1.rsi.toFixed(0) + ") — امتیاز ترکیبی " + score.toFixed(2) + ".";
    return { id: "technical", name: "تحلیل تکنیکال", stance: stance, conf: conf, sign: score, rationale: rationale };
  }

  // ---------- AGENT 4: bull researcher ------------------------------------
  function agentBull(m1, m5, m15) {
    var positives = [];
    if (m15.mom20 > 0) positives.push("مومنتوم ۲۰ کندلی ۱۵m: +" + m15.mom20.toFixed(2) + "٪");
    if (m5.mom20 > 0) positives.push("مومنتوم ۵m تأییدکننده: +" + m5.mom20.toFixed(2) + "٪");
    if (m15.price > m15.smaSlow) positives.push("قیمت بالای SMA۵۰ در ۱۵m (روند صعودی)");
    if (m15.rsi > 45 && m15.rsi < 70) positives.push("RSI در ناحیه سالم " + m15.rsi.toFixed(0));
    if (m15.score > 0.6) positives.push("امتیاز روند ۱۵m قوی (" + m15.score.toFixed(2) + ")");

    if (!positives.length) {
      return { id: "bull", name: "پژوهشگر گاوی", stance: "bearish", conf: 0.42, sign: -0.3,
        rationale: "پرونده گاوی ضعیف است: مومنتوم مثبت، قیمت بالای روند و RSI سالم هر سه غایب‌اند." };
    }
    var conf = clamp(0.45 + 0.08 * positives.length, 0.45, 0.85);
    var stance = conf >= 0.55 ? "bullish" : "neutral";
    return { id: "bull", name: "پژوهشگر گاوی", stance: stance, conf: conf, sign: conf * (stance === "bullish" ? 1 : 0.2),
      rationale: "کیس لانگ: " + positives.join("؛ ") + ". تأیید نهایی: شکست سطح بالا با حجم." };
  }

  // ---------- AGENT 5: bear researcher ------------------------------------
  function agentBear(m1, m5, m15) {
    var negatives = [];
    if (m15.mom20 < 0) negatives.push("مومنتوم ۲۰ کندلی ۱۵m: " + m15.mom20.toFixed(2) + "٪");
    if (m5.mom20 < 0) negatives.push("مومنتوم ۵m تأییدکننده: " + m5.mom20.toFixed(2) + "٪");
    if (m15.price < m15.smaSlow) negatives.push("قیمت زیر SMA۵۰ در ۱۵m (روند نزولی)");
    if (m15.rsi > 70) negatives.push("RSI " + m15.rsi.toFixed(0) + " کشیده و اشباع خرید");
    if (m15.volAnn > 35) negatives.push("نوسان سالانه " + m15.volAnn.toFixed(0) + "٪");
    if (m1.rsi > 75) negatives.push("RSI ۱m اشباع خرید " + m1.rsi.toFixed(0) + " (ریسک ورود دیرهنگام)");

    if (!negatives.length) {
      return { id: "bear", name: "پژوهشگر خرسی", stance: "bullish", conf: 0.40, sign: 0.2,
        rationale: "چیز قابل‌شورتی نیست: روند، مومنتوم و اشباع هیچ تریگر نزولی نمی‌دهند." };
    }
    var conf = clamp(0.42 + 0.09 * negatives.length, 0.42, 0.88);
    var stance = conf >= 0.55 ? "bearish" : "neutral";
    return { id: "bear", name: "پژوهشگر خرسی", stance: stance, conf: conf, sign: -conf * (stance === "bearish" ? 1 : 0.2),
      rationale: "کیس شورت: " + negatives.join("؛ ") + ". تأیید نهایی: شکست SMA۵۰ با حجم." };
  }

  // ---------- AGENT 6: risk manager (3-voice debate) ----------------------
  // Port of stub_risk(): conservative .45 / neutral .30 / aggressive .25
  function agentRisk(m15, verdicts) {
    var signs = verdicts.map(function (v) { return v.sign; });
    var consensus = mean(signs);
    var disagreement = stdev(signs);
    var vol = m15.volAnn;

    var conservative = consensus * 0.55 - disagreement * 0.6 - clamp(vol / 100, 0, 0.5);
    var neutral = consensus;
    var aggressive = consensus * 1.35;
    var chair = 0.45 * conservative + 0.30 * neutral + 0.25 * aggressive;
    if (vol > 55) chair *= 0.7;

    var stance = scoreToStance(chair);
    var conf = clamp(0.35 + Math.abs(chair), 0.35, 0.90);
    var riskGrade;
    if (vol > 55 || disagreement > 0.62) riskGrade = "high";
    else if (vol > 30 || disagreement > 0.42) riskGrade = "medium";
    else riskGrade = "low";

    var rationale = "مناظره ریسک → محافظه‌کار " + conservative.toFixed(2) + "، خنثی " +
      neutral.toFixed(2) + "، تهاجمی " + aggressive.toFixed(2) + "؛ امتیاز رئیس " +
      chair.toFixed(2) + ". پراکندگی " + disagreement.toFixed(2) + "، نوسان " + vol.toFixed(1) +
      "٪ → ریسک " + (riskGrade === "low" ? "کم" : riskGrade === "medium" ? "متوسط" : "بالا") + ".";
    if (stance === "bullish") rationale += " تأیید لانگ با استاپ سخت.";
    else if (stance === "bearish") rationale += " مسدودکردن لانگ؛ شورت فقط با استاپ سخت.";
    else rationale += " تا توافق تحلیلگران، خارج از بازار بمان.";

    return { id: "risk", name: "مدیر ریسک", stance: stance, conf: conf, sign: chair, rationale: rationale,
      conservative: conservative, neutral: neutral, aggressive: aggressive, chair: chair,
      disagreement: disagreement, riskGrade: riskGrade };
  }

  // ---------- MTF fusion ------------------------------------------------
  // 15m sets direction, 5m confirms, 1m times entry. All three must agree.
  function fuse(m1, m5, m15) {
    function dirOf(m) {
      if (m.score >= CFG.dir_floor) return "LONG";
      if (m.score <= -CFG.dir_floor) return "SHORT";
      return "FLAT";
    }
    var d15 = dirOf(m15), d5 = dirOf(m5), d1 = dirOf(m1);
    var aligned = d15 !== "FLAT" && d15 === d5 && d5 === d1;

    var notes = [];
    notes.push("۱۵m جهت: " + (d15 === "FLAT" ? "بدون جهت" : d15 === "LONG" ? "خرید" : "فروش") +
      " (امتیاز " + m15.score.toFixed(2) + ")");
    notes.push("۵m تأیید: " + (d5 === "FLAT" ? "خیر" : d5 === "LONG" ? "خرید" : "فروش") +
      " (امتیاز " + m5.score.toFixed(2) + ")");
    notes.push("۱m تایمینگ: " + (d1 === "FLAT" ? "بدون تریگر" : d1 === "LONG" ? "خرید" : "فروش") +
      " (امتیاز " + m1.score.toFixed(2) + ")");

    // timing veto: do not buy into a blown-off 1m, do not sell into a washed 1m
    var timingVeto = false, vetoReason = "";
    if (aligned && d15 === "LONG" && m1.rsi > 78) { timingVeto = true; vetoReason = "RSI ۱m بالای ۷۸ — ورود دیرهنگام"; }
    if (aligned && d15 === "SHORT" && m1.rsi < 22) { timingVeto = true; vetoReason = "RSI ۱m زیر ۲۲ — ورود دیرهنگام"; }
    if (aligned && d15 === "LONG" && m15.rsi > 76) { timingVeto = true; vetoReason = "RSI ۱۵m بالای ۷۶ — تعقیب سقف"; }
    if (aligned && d15 === "SHORT" && m15.rsi < 24) { timingVeto = true; vetoReason = "RSI ۱۵m زیر ۲۴ — تعقیب کف"; }

    var direction = aligned ? d15 : "FLAT";
    var alignmentScore = aligned ? 1 : (d15 !== "FLAT" && (d15 === d5 || d15 === d1) ? 0.5 : 0);

    return { d1: d1, d5: d5, d15: d15, aligned: aligned && !timingVeto, direction: timingVeto ? "FLAT" : direction,
      alignmentScore: alignmentScore, notes: notes, timingVeto: timingVeto, vetoReason: vetoReason };
  }

  // ---------- composite confidence 0..100 --------------------------------
  function composite(dir, fusion, agents, m15) {
    var by = {};
    agents.forEach(function (a) { by[a.id] = a; });

    var dirSign = dir === "LONG" ? 1 : -1;
    // 1) directional strength of the 15m leg (0..1). 0.9 of score = full marks.
    var strength = clamp((Math.abs(m15.score) - 0.05) / 0.85, 0, 1);
    // 2) stance agreement: confidence-weighted share of the five analysts that
    //    actually stand on the trade's side (0..1)
    var leanW = 0, total = 0, agreeN = 0;
    ["scanner", "fundamentals", "technical", "bull", "bear"].forEach(function (id) {
      var a = by[id];
      var w = 0.6 + a.conf * 0.4;              // confident agents count more
      total += w;
      var s = a.sign * dirSign;
      if (s > 0.05) { leanW += w; agreeN++; }
      else if (s > -0.05) { leanW += w * 0.5; }
    });
    var agreement = total ? leanW / total : 0;
    // 3) risk manager's conviction, discounted for a medium/high grade
    var risk = by.risk;
    var riskConf = clamp(risk.conf, 0, 1);
    if (risk.riskGrade === "high") riskConf *= 0.78;
    else if (risk.riskGrade === "medium") riskConf *= 0.93;

    var raw = 100 * (0.35 * strength + 0.40 * agreement + 0.25 * riskConf);
    // Weak 15m trend cannot carry a high score: scale down below full strength.
    raw *= (0.62 + 0.38 * strength);

    // penalties
    var volPen = m15.volAnn > 50 ? (m15.volAnn - 50) * 0.55 : 0;
    var disagreePen = risk.disagreement > 0.50 ? (risk.disagreement - 0.50) * 55 : 0;
    var alignPen = fusion.aligned ? 0 : 20;
    if (fusion.timingVeto) alignPen += 15;

    var conf = clamp(raw - volPen - disagreePen - alignPen, 0, 100);

    return {
      confidence: Math.round(conf * 10) / 10,
      parts: {
        strength: Math.round(strength * 100) / 100,
        agreement: Math.round(agreement * 100) / 100,
        agreeAgents: agreeN,
        riskConf: Math.round(risk.conf * 100) / 100,
        volPenalty: Math.round(volPen * 10) / 10,
        disagreementPenalty: Math.round(disagreePen * 10) / 10,
        alignmentPenalty: Math.round(alignPen * 10) / 10
      }
    };
  }

  // ---------- trade plan ------------------------------------------------
  function buildPlan(dir, price, a, digits) {
    var sl = dir === "LONG" ? price - CFG.stop_atr_mult * a : price + CFG.stop_atr_mult * a;
    var tp = dir === "LONG" ? price + CFG.tp_atr_mult * a : price - CFG.tp_atr_mult * a;
    var risk = Math.abs(price - sl), reward = Math.abs(tp - price);
    return {
      direction: dir,
      entry: round(price, digits),
      stopLoss: round(sl, digits),
      takeProfit: round(tp, digits),
      atr: round(a, digits),
      stopDistPct: round(risk / price * 100, 3),
      tpDistPct: round(reward / price * 100, 3),
      rr: round(reward / Math.max(risk, 1e-9), 2),
      stopAtrMult: CFG.stop_atr_mult,
      tpAtrMult: CFG.tp_atr_mult
    };
  }
  function round(x, d) { var p = Math.pow(10, d || 2); return Math.round(x * p) / p; }
  function fmtMoney(x) {
    if (x >= 1e9) return (x / 1e9).toFixed(2) + "B";
    if (x >= 1e6) return (x / 1e6).toFixed(2) + "M";
    if (x >= 1e3) return (x / 1e3).toFixed(1) + "K";
    return x.toFixed(0);
  }

  // ---------- CHART REPLAY ----------------------------------------------
  // Rebuilds 5m/15m bars from 1m data up to a given bar, so the replay sees
  // exactly what the live engine saw at that moment — no future bars.
  function aggFrom(m1, endIdx, minutes) {
    var span = minutes * 60000;
    var buckets = Math.max(75, Math.ceil(1500 / minutes));
    var startT = Math.floor(m1[endIdx].t / span) * span - (buckets - 1) * span;
    var s = endIdx;
    while (s > 0 && m1[s - 1].t >= startT) s--;
    var out = [], cur = null;
    for (var i = s; i <= endIdx; i++) {
      var k = m1[i], b = Math.floor(k.t / span) * span;
      if (!cur || cur.t !== b) {
        if (cur) out.push(cur);
        cur = { t: b, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, q: k.q || 0 };
      } else {
        if (k.h > cur.h) cur.h = k.h;
        if (k.l < cur.l) cur.l = k.l;
        cur.c = k.c; cur.v += k.v; cur.q += (k.q || 0);
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  // Fallback when the 1m history is too short to rebuild 60 15m bars:
  // only bars that had fully closed by time t are used (still no look-ahead).
  function closedSlice(arr, t, spanMs) {
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].t + spanMs <= t) out.push(arr[i]);
      else break;
    }
    return out;
  }

  /**
   * Replay the SAME gate over the last `count` closed 1m bars.
   * Returns one marker per bar where the gate would have passed.
   */
  function replaySignals(data, opts) {
    opts = opts || {};
    var count = opts.count || 180;
    if (!data || !data.m1 || data.m1.length < 120) {
      return { ok: false, markers: [], method: "none", reason: "کندل ۱m کافی نیست" };
    }
    var useAgg = data.m1.length >= 900;
    var last = data.m1.length - 1;
    var first = Math.max(60, last - count + 1);
    var markers = [];

    for (var i = first; i <= last; i++) {
      var t = data.m1[i].t;
      var c1 = data.m1.slice(Math.max(0, i - 999), i + 1);
      var c5, c15;
      if (useAgg) {
        c5 = aggFrom(c1, c1.length - 1, 5);
        c15 = aggFrom(c1, c1.length - 1, 15);
      } else {
        c5 = closedSlice(data.m5 || [], t + 1, 300000);
        c15 = closedSlice(data.m15 || [], t + 1, 900000);
      }
      if (c1.length < 60 || c5.length < 60 || c15.length < 60) continue;
      var r = analyze({ m1: c1, m5: c5, m15: c15 }, {});
      if (r.ok && r.gatePass && r.plan) {
        markers.push({
          t: t + 60000,              // close time of the 1m bar
          dir: r.plan.direction,
          confidence: r.confidence,
          entry: r.plan.entry,
          stopLoss: r.plan.stopLoss,
          takeProfit: r.plan.takeProfit,
          atr: r.plan.atr,
          price: r.price
        });
      }
    }
    return {
      ok: true, markers: markers, count: count,
      method: useAgg ? "aggregated-1m" : "closed-bars",
      scanned: last - first + 1
    };
  }

  // ---------- MAIN ------------------------------------------------------
  // data: {m1:[candles], m5:[...], m15:[...]}  candles ascending by time
  function analyze(data, meta) {
    meta = meta || {};
    if (!data || !data.m1 || !data.m5 || !data.m15 ||
        data.m1.length < 60 || data.m5.length < 60 || data.m15.length < 60) {
      return { ok: false, error: "داده کافی نیست (حداقل ۶۰ کندل در هر تایم‌فریم لازم است)." };
    }
    var m1 = tfMetrics(data.m1, 525600, "1m");     // 365*24*60
    var m5 = tfMetrics(data.m5, 105120, "5m");     // 365*24*12
    var m15 = tfMetrics(data.m15, 35040, "15m");   // 365*24*4

    var scanner = agentScanner(m15, data.m15);
    var fundamentals = agentFundamentals(m15, data.m15);
    var technical = agentTechnical(m1, m5, m15);
    var bull = agentBull(m1, m5, m15);
    var bear = agentBear(m1, m5, m15);
    var agents5 = [scanner, fundamentals, technical, bull, bear];
    var risk = agentRisk(m15, agents5);
    var agents = agents5.concat([risk]);

    var fusion = fuse(m1, m5, m15);
    var dir = fusion.direction;
    // The gauge always shows a number: score the 15m direction even when the
    // timeframes disagree, but the trade gate still requires full alignment.
    var scoringDir = dir !== "FLAT" ? dir : (fusion.d15 !== "FLAT" ? fusion.d15 : (m15.score >= 0 ? "LONG" : "SHORT"));
    var c = composite(scoringDir, fusion, agents, m15);

    var price = m15.price;
    var digits = price >= 1000 ? 2 : price >= 10 ? 2 : price >= 1 ? 3 : 5;
    var plan = dir === "FLAT" ? null : buildPlan(dir, price, m15.atr, digits);

    var gatePass = dir !== "FLAT" && fusion.aligned && c.confidence >= CFG.gate && risk.riskGrade !== "high";
    c.confidence = Math.round(c.confidence * 10) / 10;

    var gateReasons = [];
    if (dir === "FLAT") gateReasons.push(fusion.timingVeto ? ("وتوی تایمینگ: " + fusion.vetoReason) : "سه تایم‌فریم هم‌جهت نیستند");
    if (c.confidence < CFG.gate) gateReasons.push("اطمینان ترکیبی " + c.confidence.toFixed(1) + "٪ کمتر از آستانه " + CFG.gate + "٪ است");
    if (risk.riskGrade === "high") gateReasons.push("درجه ریسک «بالا» — گیت ایمنی بسته است");

    return {
      ok: true,
      symbol: meta.symbol || CFG.symbol,
      resolvedSymbol: meta.resolvedSymbol || CFG.symbol,
      source: meta.source || "unknown",
      sourceUrl: meta.sourceUrl || "",
      fetchedAt: meta.fetchedAt || Date.now(),
      lastCandleTime: meta.lastCandleTime || data.m15[data.m15.length - 1].t,
      price: round(price, digits),
      digits: digits,
      tf: { m1: summarizeTf(m1), m5: summarizeTf(m5), m15: summarizeTf(m15) },
      agents: agents.map(function (a) {
        return { id: a.id, name: a.name, stance: a.stance, stanceFa: stanceFa(a.stance),
          conf: round(a.conf, 3), rationale: a.rationale };
      }),
      riskGrade: risk.riskGrade,
      fusion: fusion,
      confidence: c.confidence,
      confidenceParts: c.parts,
      gate: CFG.gate,
      gatePass: gatePass,
      gateReasons: gateReasons,
      plan: plan,
      degradedFundamentals: true
    };
  }

  function summarizeTf(m) {
    return {
      price: round(m.price, 2), rsi: round(m.rsi, 1), score: round(m.score, 3),
      stance: m.stance, stanceFa: stanceFa(m.stance),
      smaFast: round(m.smaFast, 2), smaSlow: round(m.smaSlow, 2),
      atr: round(m.atr, 4), atrPct: round(m.atrPct, 3),
      mom20: round(m.mom20, 3), volAnn: round(m.volAnn, 1), bars: m.bars
    };
  }

  var API = {
    CFG: CFG, analyze: analyze, rsiSeries: rsiSeries, atr: atr,
    scoreToStance: scoreToStance, round: round, fmtMoney: fmtMoney,
    replaySignals: replaySignals, aggFrom: aggFrom
  };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.DeskEngine = API;
})(typeof window !== "undefined" ? window : globalThis);
