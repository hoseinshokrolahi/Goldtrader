/* ============================================================================
 * Market data with exchange failover — no API keys.
 *
 * v1.1: the instrument is PINNED to XAUTUSDT (Tether Gold, 1 XAUT = 1 fine
 * troy oz). Every venue is asked for XAUTUSDT first. Only if NO venue can
 * serve XAUTUSDT does a second, last-resort pass try the legacy "XAUUSDT"
 * alias, so a venue that ever lists that literal pair still works. The UI
 * always shows which symbol actually resolved.
 *
 * Order: Binance -> Binance mirror -> Bybit v5 -> OKX -> MEXC -> Bitget
 * ==========================================================================*/
(function (root) {
  "use strict";

  var TIMEOUT = 9000;
  var PRIMARY_SYMBOL = "XAUTUSDT";

  // Native bridge on Android avoids CORS entirely (HttpURLConnection).
  function httpJson(url, timeout) {
    if (root.AndroidFeed && typeof root.AndroidFeed.fetchJson === "function") {
      return new Promise(function (resolve, reject) {
        var raw = root.AndroidFeed.fetchJson(url, timeout || TIMEOUT);
        if (!raw) return reject(new Error("native fetch empty"));
        try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
      });
    }
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeout || TIMEOUT);
    return fetch(url, { signal: ctrl ? ctrl.signal : undefined, headers: { "Accept": "application/json" } })
      .then(function (r) {
        if (!r.ok) { var e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
        return r.json();
      })
      .then(function (j) { clearTimeout(timer); return j; })
      .catch(function (e) { clearTimeout(timer); throw e; });
  }

  var INTERVALS = ["1m", "5m", "15m"];

  // ---- adapters --------------------------------------------------------------
  var SOURCES = [
    {
      id: "binance",
      name: "Binance",
      base: "https://api.binance.com",
      symbol: "XAUTUSDT",
      alias: "XAUUSDT",
      url: function (base, sym, tf) {
        return base + "/api/v3/klines?symbol=" + encodeURIComponent(sym) + "&interval=" + tf + "&limit=" + (tf === "1m" ? 1000 : 500);
      },
      parse: function (j) {
        if (!Array.isArray(j)) throw new Error("unexpected payload");
        return j.map(function (k) {
          return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] };
        });
      },
      error: function (j) { return j && (j.code === -1121 || /Invalid symbol/i.test(j.msg || "")); }
    },
    {
      id: "binance-mirror",
      name: "Binance (mirror)",
      base: "https://data-api.binance.vision",
      symbol: "XAUTUSDT",
      alias: "XAUUSDT",
      url: function (base, sym, tf) {
        return base + "/api/v3/klines?symbol=" + encodeURIComponent(sym) + "&interval=" + tf + "&limit=" + (tf === "1m" ? 1000 : 500);
      },
      parse: function (j) {
        if (!Array.isArray(j)) throw new Error("unexpected payload");
        return j.map(function (k) {
          return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] };
        });
      },
      error: function (j) { return j && (j.code === -1121 || /Invalid symbol/i.test(j.msg || "")); }
    },
    {
      id: "bybit",
      name: "Bybit",
      base: "https://api.bybit.com",
      symbol: "XAUTUSDT",
      alias: "XAUUSDT",
      url: function (base, sym, tf) {
        var iv = tf === "1m" ? "1" : tf === "5m" ? "5" : "15";
        return base + "/v5/market/kline?category=spot&symbol=" + encodeURIComponent(sym) +
          "&interval=" + iv + "&limit=" + (tf === "1m" ? 1000 : 500);
      },
      parse: function (j) {
        if (!j || j.retCode !== 0) throw new Error(j && j.retMsg ? j.retMsg : "bybit error");
        var list = (j.result && j.result.list) || [];
        return list.map(function (k) {
          return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[6] };
        }).reverse();
      },
      error: function (j) { return j && j.retCode !== 0 && /symbol/i.test(j.retMsg || ""); }
    },
    {
      id: "okx",
      name: "OKX",
      base: "https://www.okx.com",
      symbol: "XAUT-USDT",
      alias: "XAU-USDT",
      url: function (base, sym, tf) {
        return base + "/api/v5/market/candles?instId=" + encodeURIComponent(sym) +
          "&bar=" + tf + "&limit=300";
      },
      parse: function (j) {
        if (!j || j.code !== "0") throw new Error(j && j.msg ? j.msg : "okx error");
        return (j.data || []).map(function (k) {
          return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] };
        }).reverse();
      },
      error: function (j) { return j && j.code === "51001"; }
    },
    {
      id: "mexc",
      name: "MEXC",
      base: "https://api.mexc.com",
      symbol: "GOLD(XAUT)USDT",
      alias: "XAUUSDT",
      url: function (base, sym, tf) {
        return base + "/api/v3/klines?symbol=" + encodeURIComponent(sym) + "&interval=" + tf + "&limit=" + (tf === "1m" ? 1000 : 500);
      },
      parse: function (j) {
        if (!Array.isArray(j)) throw new Error("unexpected payload");
        return j.map(function (k) {
          return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] };
        });
      },
      error: function (j) { return j && j.code === -1121; }
    },
    {
      id: "bitget",
      name: "Bitget",
      base: "https://api.bitget.com",
      symbol: "XAUTUSDT",
      alias: "XAUUSDT",
      url: function (base, sym, tf) {
        var g = tf === "1m" ? "1min" : tf === "5m" ? "5min" : "15min";
        return base + "/api/v2/spot/market/candles?symbol=" + encodeURIComponent(sym) +
          "&granularity=" + g + "&limit=" + (tf === "1m" ? 1000 : 500);
      },
      parse: function (j) {
        if (!j || j.code !== "00000") throw new Error(j && j.msg ? j.msg : "bitget error");
        return (j.data || []).map(function (k) {
          return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[6] };
        }).reverse();
      },
      error: function (j) { return j && (j.code === "40034" || j.code === "40096"); }
    }
  ];

  var attempts = [];
  function logAttempt(a) { attempts.push(a); }

  // Fetch all three timeframes from ONE source for ONE symbol; all-or-nothing.
  function fromSource(src, sym) {
    return Promise.all(INTERVALS.map(function (tf) {
      return httpJson(src.url(src.base, sym, tf)).then(function (j) {
        if (src.error && src.error(j)) throw new Error("invalid symbol");
        var c = src.parse(j);
        if (!c || c.length < 60) throw new Error("too few candles (" + (c ? c.length : 0) + ")");
        c = c.filter(function (k) { return isFinite(k.c) && k.c > 0 && isFinite(k.t); });
        c.sort(function (a, b) { return a.t - b.t; });
        return { tf: tf, candles: c };
      });
    })).then(function (res) {
      var out = { m1: null, m5: null, m15: null };
      res.forEach(function (r) {
        if (r.tf === "1m") out.m1 = r.candles;
        else if (r.tf === "5m") out.m5 = r.candles;
        else out.m15 = r.candles;
      });
      return out;
    });
  }

  function fetchAll() {
    attempts = [];
    var i = 0;

    // Pass 1: every venue is asked for the pinned XAUTUSDT symbol.
    function primaryPass() {
      if (i >= SOURCES.length) return aliasPass(0);
      var src = SOURCES[i++];
      var t0 = Date.now();
      return fromSource(src, src.symbol).then(function (data) {
        logAttempt({ source: src.id, symbol: src.symbol, ok: true, ms: Date.now() - t0 });
        return {
          data: data, source: src.id, sourceName: src.name,
          resolvedSymbol: src.symbol, primarySymbol: PRIMARY_SYMBOL,
          aliasUsed: false, attempts: attempts.slice(),
          lastCandleTime: data.m15[data.m15.length - 1].t
        };
      }).catch(function (e) {
        logAttempt({ source: src.id, symbol: src.symbol, ok: false, why: e.message, ms: Date.now() - t0 });
        return primaryPass();
      });
    }

    // Pass 2 (last resort only): the legacy literal XAUUSDT alias.
    function aliasPass(j) {
      if (j >= SOURCES.length) {
        var err = new Error("همه منابع داده ناموفق بودند");
        err.attempts = attempts.slice();
        return Promise.reject(err);
      }
      var src = SOURCES[j];
      var t0 = Date.now();
      return fromSource(src, src.alias).then(function (data) {
        logAttempt({ source: src.id, symbol: src.alias, ok: true, fallback: true, ms: Date.now() - t0 });
        return {
          data: data, source: src.id, sourceName: src.name,
          resolvedSymbol: src.alias, primarySymbol: PRIMARY_SYMBOL,
          aliasUsed: true, attempts: attempts.slice(),
          lastCandleTime: data.m15[data.m15.length - 1].t
        };
      }).catch(function (e) {
        logAttempt({ source: src.id, symbol: src.alias, ok: false, why: e.message, ms: Date.now() - t0 });
        return aliasPass(j + 1);
      });
    }

    return primaryPass();
  }

  var API = { fetchAll: fetchAll, SOURCES: SOURCES, INTERVALS: INTERVALS, SYMBOL: PRIMARY_SYMBOL };
  /* ======================= v2.0: HTF feed (1h / 4h / 1m chart) ===============
   * The strategy decides on closed 1h bars with 4h context, so we ask the
   * exchange for those intervals directly (equivalent to aggregating 1m and
   * far cheaper on a phone). 1m is still fetched, but only for the 3h chart. */
  function fetchHTF() {
    var plan = [
      { srcId: "binance-mirror", base: "https://data-api.binance.vision", path: "/api/v3/klines", parse: "binance" },
      { srcId: "binance", base: "https://api.binance.com", path: "/api/v3/klines", parse: "binance" },
      { srcId: "mexc", base: "https://api.mexc.com", path: "/api/v3/klines", parse: "binance", symbol: "GOLD(XAUT)USDT" }
    ];
    var attempts = [];

    function get(base, path, sym, interval, limit) {
      var u = base + path + "?symbol=" + encodeURIComponent(sym) + "&interval=" + interval + "&limit=" + limit;
      return httpJson(u, 12000);
    }
    function parseBinance(j) {
      if (!Array.isArray(j)) throw new Error("bad payload");
      return j.map(function (k) {
        return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] };
      });
    }
    function trySource(p, i) {
      if (i >= plan.length) {
        var e = new Error("همه منابع داده ناموفق بودند");
        e.attempts = attempts; return Promise.reject(e);
      }
      var s = plan[i], sym = s.symbol || "XAUTUSDT", t0 = Date.now();
      return Promise.all([
        get(s.base, s.path, sym, "1h", 1000),
        get(s.base, s.path, sym, "4h", 500),
        get(s.base, s.path, sym, "1m", 1000)
      ]).then(function (res) {
        var h1 = parseBinance(res[0]), h4 = parseBinance(res[1]), m1 = parseBinance(res[2]);
        if (h1.length < 80 || h4.length < 60 || m1.length < 120) throw new Error("too few bars");
        attempts.push({ source: s.srcId, symbol: sym, ok: true, ms: Date.now() - t0 });
        return { h1: h1, h4: h4, m1: m1, source: s.srcId, sourceName: s.srcId,
                 resolvedSymbol: sym, attempts: attempts, lastBar: h1[h1.length - 1].t };
      }).catch(function (err) {
        attempts.push({ source: s.srcId, symbol: sym, ok: false, why: err.message });
        return trySource(p, i + 1);
      });
    }
    return trySource(plan, 0);
  }

  API.fetchHTF = fetchHTF;

  if (typeof module !== "undefined" && module.exports) module.exports = API;
  root.DeskFeed = API;
})(typeof window !== "undefined" ? window : globalThis);
