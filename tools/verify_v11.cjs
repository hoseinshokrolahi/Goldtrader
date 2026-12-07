#!/usr/bin/env node
/* v1.1: verify pinned-symbol fetch + no-lookahead chart replay on live data. */
const feed = require("../assets/feed.js");
const engine = require("../assets/engine.js");

(async () => {
  const t0 = Date.now();
  const res = await feed.fetchAll();
  const r = engine.analyze(res.data, {
    symbol: engine.CFG.symbol, resolvedSymbol: res.resolvedSymbol,
    source: res.sourceName, fetchedAt: Date.now(), lastCandleTime: res.lastCandleTime
  });
  const t1 = Date.now();
  const rep = engine.replaySignals(res.data, { count: 180 });
  const t2 = Date.now();

  console.log(JSON.stringify({
    primarySymbol: feed.SYMBOL,
    attempts: res.attempts,
    source: res.sourceName,
    resolvedSymbol: res.resolvedSymbol,
    aliasUsed: res.aliasUsed,
    candles: { m1: res.data.m1.length, m5: res.data.m5.length, m15: res.data.m15.length },
    price: r.price,
    confidence: r.confidence,
    direction: r.fusion.direction,
    gatePass: r.gatePass,
    fetchAndAnalyzeMs: t1 - t0,
    replay: {
      method: rep.method, scanned: rep.scanned, markers: rep.markers.length,
      ms: t2 - t1,
      sample: rep.markers.slice(-3)
    }
  }, null, 2));
  require("fs").writeFileSync(__dirname + "/last_result.json", JSON.stringify({
    attempts: res.attempts, source: res.sourceName, resolvedSymbol: res.resolvedSymbol,
    candles: { m1: res.data.m1.length, m5: res.data.m5.length, m15: res.data.m15.length },
    result: r
  }));
  require("fs").writeFileSync(__dirname + "/last_replay.json", JSON.stringify({
    analysis: r, replay: rep, source: res.sourceName, resolvedSymbol: res.resolvedSymbol,
    attempts: res.attempts, candles: { m1: res.data.m1.length, m5: res.data.m5.length, m15: res.data.m15.length }
  }));
})();
