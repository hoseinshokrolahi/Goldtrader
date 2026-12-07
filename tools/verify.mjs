#!/usr/bin/env node
/* Verification harness: real fetch of XAUUSDT/XAUTUSDT klines -> six-agent verdict. */
const feed = require("../assets/feed.js.js".replace(".js.js", ".js"));
const engine = require("../assets/engine.js");

(async () => {
  const t0 = Date.now();
  let res;
  try {
    res = await feed.fetchAll();
  } catch (e) {
    console.log("DATA UNAVAILABLE:", e.message);
    console.log(JSON.stringify(e.attempts, null, 2));
    process.exit(2);
  }
  const r = engine.analyze(res.data, {
    symbol: "XAUUSDT",
    resolvedSymbol: res.resolvedSymbol,
    source: res.sourceName,
    fetchedAt: Date.now(),
    lastCandleTime: res.lastCandleTime
  });
  const out = {
    attempts: res.attempts,
    source: res.sourceName,
    resolvedSymbol: res.resolvedSymbol,
    candles: { m1: res.data.m1.length, m5: res.data.m5.length, m15: res.data.m15.length },
    lastCandle: new Date(res.lastCandleTime).toISOString(),
    elapsedMs: Date.now() - t0,
    result: r
  };
  console.log(JSON.stringify(out, null, 2));
})();
