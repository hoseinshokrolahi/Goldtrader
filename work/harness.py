#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Python harness for the XAUUSDT six-agent desk.

Fetches the SAME public endpoints as assets/feed.js (Binance -> mirror -> Bybit
-> OKX -> MEXC -> Bitget), recomputes the indicators with pandas and prints the
six-agent verdict. Used to cross-check the JavaScript engine numerically.

    python3 work/harness.py            # fetch + verdict
    python3 work/harness.py --parity   # also compare against tools/last_result.json
"""
from __future__ import annotations
import json, math, sys, urllib.request, urllib.error
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
TFS = ("1m", "5m", "15m")
UA = {"User-Agent": "Mozilla/5.0 (XAUUSDT-Desk/1.0)"}
GATE = 70.0

SOURCES = [
    ("Binance", "https://api.binance.com", "XAUTUSDT", "XAUUSDT",
     lambda b, s, tf: f"{b}/api/v3/klines?symbol={s}&interval={tf}&limit=500"),
    ("Binance (mirror)", "https://data-api.binance.vision", "XAUTUSDT", "XAUUSDT",
     lambda b, s, tf: f"{b}/api/v3/klines?symbol={s}&interval={tf}&limit=500"),
    ("Bybit", "https://api.bybit.com", "XAUTUSDT", "XAUUSDT",
     lambda b, s, tf: f"{b}/v5/market/kline?category=spot&symbol={s}&interval="
                      f"{ {'1m':'1','5m':'5','15m':'15'}[tf] }&limit=500"),
    ("OKX", "https://www.okx.com", "XAUT-USDT", "XAU-USDT",
     lambda b, s, tf: f"{b}/api/v5/market/candles?instId={s}&bar={tf}&limit=300"),
    ("MEXC", "https://api.mexc.com", "GOLD(XAUT)USDT", "XAUUSDT",
     lambda b, s, tf: f"{b}/api/v3/klines?symbol={urllib.parse.quote(s)}&interval={tf}&limit=500"),
    ("Bitget", "https://api.bitget.com", "XAUTUSDT", "XAUUSDT",
     lambda b, s, tf: f"{b}/api/v2/spot/market/candles?symbol={s}&granularity="
                      f"{ {'1m':'1min','5m':'5min','15m':'15min'}[tf] }&limit=500"),
]


def get(url: str, timeout: int = 12):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def parse_binance(j):
    if not isinstance(j, list):
        raise ValueError("not a list")
    return pd.DataFrame([dict(t=int(k[0]), o=float(k[1]), h=float(k[2]), l=float(k[3]),
                              c=float(k[4]), v=float(k[5]), q=float(k[7])) for k in j])


def parse_bybit(j):
    if j.get("retCode") != 0:
        raise ValueError(j.get("retMsg", "bybit error"))
    rows = j["result"]["list"]
    df = pd.DataFrame([dict(t=int(k[0]), o=float(k[1]), h=float(k[2]), l=float(k[3]),
                            c=float(k[4]), v=float(k[5]), q=float(k[6])) for k in rows])
    return df.sort_values("t").reset_index(drop=True)


def parse_okx(j):
    if j.get("code") != "0":
        raise ValueError(j.get("msg", "okx error"))
    df = pd.DataFrame([dict(t=int(k[0]), o=float(k[1]), h=float(k[2]), l=float(k[3]),
                            c=float(k[4]), v=float(k[5]), q=float(k[7])) for k in j["data"]])
    return df.sort_values("t").reset_index(drop=True)


def parse_bitget(j):
    if j.get("code") != "00000":
        raise ValueError(j.get("msg", "bitget error"))
    df = pd.DataFrame([dict(t=int(k[0]), o=float(k[1]), h=float(k[2]), l=float(k[3]),
                            c=float(k[4]), v=float(k[5]), q=float(k[6])) for k in j["data"]])
    return df.sort_values("t").reset_index(drop=True)


PARSERS = {"Binance": parse_binance, "Binance (mirror)": parse_binance, "Bybit": parse_bybit,
           "OKX": parse_okx, "MEXC": parse_binance, "Bitget": parse_bitget}


def fetch_all():
    """Pass 1: XAUTUSDT on every venue (pinned). Pass 2: legacy XAUUSDT alias only."""
    attempts = []
    for phase in ("primary", "alias"):
        for name, base, primary, alias, urlf in SOURCES:
            sym = primary if phase == "primary" else alias
            parse = PARSERS[name]
            try:
                data = {}
                for tf in TFS:
                    j = get(urlf(base, sym, tf))
                    df = parse(j)
                    if len(df) < 60:
                        raise ValueError(f"{tf}: only {len(df)} candles")
                    data[tf] = df
                attempts.append({"source": name, "symbol": sym, "ok": True})
                return name, sym, data, attempts
            except Exception as e:  # noqa: BLE001
                attempts.append({"source": name, "symbol": sym, "ok": False, "why": str(e)[:120]})
    raise RuntimeError("all data sources failed: " + json.dumps(attempts))


# ---------------- indicators (same formulas as assets/engine.js) --------------
def wilder(s: pd.Series, p: int) -> pd.Series:
    return s.ewm(alpha=1 / p, adjust=False).mean()


def rsi(close: pd.Series, p: int = 14) -> pd.Series:
    d = close.diff()
    up = d.clip(lower=0.0)
    dn = -d.clip(upper=0.0)
    rs = wilder(up, p) / wilder(dn, p).replace(0, np.nan)
    return (100 - 100 / (1 + rs)).fillna(50)


def atr14(df: pd.DataFrame, p: int = 14) -> float:
    prev = df["c"].shift(1)
    tr = pd.concat([df["h"] - df["l"], (df["h"] - prev).abs(), (df["l"] - prev).abs()], axis=1).max(axis=1)
    return float(wilder(tr.iloc[1:], p).iloc[-1])


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def metrics(df: pd.DataFrame, bars_per_year: int):
    c = df["c"]
    price = float(c.iloc[-1])
    r = float(rsi(c).iloc[-1])
    fast = float(c.tail(20).mean())
    slow = float(c.tail(50).mean())
    a = atr14(df)
    m20 = (price / float(c.iloc[-21]) - 1) * 100
    m60 = (price / float(c.iloc[-61]) - 1) * 100
    rets = np.log(c / c.shift(1)).dropna().tail(200)
    vol = float(rets.std(ddof=1) * math.sqrt(bars_per_year) * 100)
    score = 0.0
    score += 0.45 if price > fast else -0.45
    score += 0.35 if fast > slow else -0.35
    score += clamp(m20 / 15.0, -0.35, 0.35)
    if r > 75:
        score -= 0.30
    elif r < 30:
        score += 0.20
    if vol > 55:
        score -= 0.15
    score = clamp(score, -1.3, 1.3)
    return dict(price=price, rsi=r, smaFast=fast, smaSlow=slow, atr=a, atrPct=a / price * 100,
                mom20=m20, mom60=m60, volAnn=vol, score=score, bars=len(df))


def stance_of(s):
    return "bullish" if s >= 0.20 else "bearish" if s <= -0.20 else "neutral"


FA = {"bullish": "صعودی", "bearish": "نزولی", "neutral": "خنثی"}


def main():
    parity = "--parity" in sys.argv
    name, sym, data, attempts = fetch_all()
    print("=" * 78)
    print("  XAUUSDT SIX-AGENT DESK — Python harness")
    print("=" * 78)
    for a in attempts:
        print(f"  attempt  {a['source']:<18} {a['symbol']:<14} ok={a['ok']} {a.get('why','')}")
    print(f"\n  source used : {name}  symbol: {sym}")
    print(f"  candles     : " + ", ".join(f"{tf}={len(data[tf])}" for tf in TFS))
    print(f"  last candle : {pd.to_datetime(data['15m']['t'].iloc[-1], unit='ms', utc=True)}")

    m1 = metrics(data["1m"], 525600)
    m5 = metrics(data["5m"], 105120)
    m15 = metrics(data["15m"], 35040)
    print("\n  -- indicators ------------------------------------------------")
    for label, m in (("1m", m1), ("5m", m5), ("15m", m15)):
        print(f"  {label:<4} price={m['price']:.2f} RSI={m['rsi']:.1f} SMA20={m['smaFast']:.2f} "
              f"SMA50={m['smaSlow']:.2f} ATR={m['atr']:.4f} ({m['atrPct']:.3f}%) "
              f"mom20={m['mom20']:+.3f}% volAnn={m['volAnn']:.1f}% score={m['score']:+.3f} "
              f"[{stance_of(m['score'])}]")

    # --- MTF fusion (15m direction, 5m confirm, 1m timing) ---
    def dirn(m):
        return "LONG" if m["score"] >= 0.12 else "SHORT" if m["score"] <= -0.12 else "FLAT"
    d15, d5, d1 = dirn(m15), dirn(m5), dirn(m1)
    aligned = d15 != "FLAT" and d15 == d5 == d1
    veto = (aligned and d15 == "LONG" and m1["rsi"] > 78) or (aligned and d15 == "SHORT" and m1["rsi"] < 22)
    direction = "FLAT" if (not aligned or veto) else d15

    # --- agents (ported deterministically) ---
    qv = float(data["15m"]["q"].tail(20).mean()) if "q" in data["15m"] else 0.0
    spr = float(((data["15m"]["h"] - data["15m"]["l"]) / data["15m"]["c"]).tail(20).mean() * 100)
    liq = 1.0 if qv > 2e6 else 0.75 if qv > 5e5 else 0.5 if qv > 1e5 else 0.25
    sc_conf = clamp(0.40 + 0.35 * liq + (0.15 if 6 < m15["volAnn"] < 45 else 0) - (0.15 if spr > 0.35 else 0), 0.3, 0.9)

    df15 = data["15m"]
    tp = (df15["h"] + df15["l"] + df15["c"]) / 3
    vw = float((tp * df15["v"]).tail(200).sum() / max(df15["v"].tail(200).sum(), 1e-9))
    basis = (m15["price"] / vw - 1) * 100
    c15 = df15["c"].tail(21)
    persist = float((c15.diff().dropna() > 0).sum() / 20)
    fscore = clamp(basis / 0.6, -0.4, 0.4) + (persist - 0.5) * 0.8
    if m15["volAnn"] > 40:
        fscore *= 0.6
    fscore = clamp(fscore, -0.8, 0.8)

    tscore = clamp(0.5 * m15["score"] + 0.3 * m5["score"] + 0.2 * m1["score"], -1.2, 1.2)

    bull_pts = sum([m15["mom20"] > 0, m5["mom20"] > 0, m15["price"] > m15["smaSlow"],
                    45 < m15["rsi"] < 70, m15["score"] > 0.6])
    bear_pts = sum([m15["mom20"] < 0, m5["mom20"] < 0, m15["price"] < m15["smaSlow"],
                    m15["rsi"] > 70, m15["volAnn"] > 35, m1["rsi"] > 75])
    bull_conf = clamp(0.45 + 0.08 * bull_pts, 0.45, 0.85) if bull_pts else 0.42
    bear_conf = clamp(0.42 + 0.09 * bear_pts, 0.42, 0.88) if bear_pts else 0.40
    bull_sign = bull_conf * (1 if bull_conf >= 0.55 else 0.2) if bull_pts else -0.3
    bear_sign = -bear_conf * (1 if bear_conf >= 0.55 else 0.2) if bear_pts else 0.2

    signs = [clamp(m15["score"] * 0.5, -0.6, 0.6), fscore, tscore, bull_sign, bear_sign]
    consensus = float(np.mean(signs)); disp = float(np.std(signs, ddof=1))
    cons_v = consensus * 0.55 - disp * 0.6 - clamp(m15["volAnn"] / 100, 0, 0.5)
    neut = consensus; aggr = consensus * 1.35
    chair = 0.45 * cons_v + 0.30 * neut + 0.25 * aggr
    if m15["volAnn"] > 55:
        chair *= 0.7
    risk_conf = clamp(0.35 + abs(chair), 0.35, 0.90)
    risk_grade = "high" if (m15["volAnn"] > 55 or disp > 0.62) else "medium" if (m15["volAnn"] > 30 or disp > 0.42) else "low"

    print("\n  -- six agents ------------------------------------------------")
    print(f"  scanner      conf={sc_conf:.3f} liq={liq:.2f} quoteVol20={qv:,.0f} spread={spr:.3f}%")
    print(f"  fundamentals conf={clamp(0.38+abs(fscore)*0.45,0.38,0.72):.3f} basis={basis:+.3f}% persist={persist*100:.0f}% (degraded: no P/E)")
    print(f"  technical    score={tscore:+.3f} conf={clamp(0.45+abs(tscore)*0.55,0.45,0.92):.3f}")
    print(f"  bull         {bull_conf:.3f} ({bull_pts} positives)   bear {bear_conf:.3f} ({bear_pts} negatives)")
    print(f"  risk chair   {chair:+.3f} conf={risk_conf:.3f} dispersion={disp:.2f} grade={risk_grade} "
          f"[cons {cons_v:+.2f} / neut {neut:+.2f} / aggr {aggr:+.2f}]")

    # --- composite confidence (v1.1: mirrors assets/engine.js exactly) ---
    scoring_dir = direction if direction != "FLAT" else (d15 if d15 != "FLAT" else ("LONG" if m15["score"] >= 0 else "SHORT"))
    sgn = 1 if scoring_dir == "LONG" else -1
    strength = clamp((abs(m15["score"]) - 0.05) / 0.85, 0, 1)
    agent_signs = [clamp(m15["score"] * 0.5, -0.6, 0.6), fscore, tscore, bull_sign, bear_sign]
    agent_confs = [sc_conf, clamp(0.38 + abs(fscore) * 0.45, 0.38, 0.72),
                   clamp(0.45 + abs(tscore) * 0.55, 0.45, 0.92), bull_conf, bear_conf]
    lean_w = 0.0
    total_w = 0.0
    agree_n = 0
    for sv, cf in zip(agent_signs, agent_confs):
        w = 0.6 + cf * 0.4
        total_w += w
        d = sv * sgn
        if d > 0.05:
            lean_w += w
            agree_n += 1
        elif d > -0.05:
            lean_w += w * 0.5
    agreement = lean_w / total_w
    rc = risk_conf * (0.78 if risk_grade == "high" else 0.93 if risk_grade == "medium" else 1.0)
    raw = 100 * (0.35 * strength + 0.40 * agreement + 0.25 * rc)
    raw *= (0.62 + 0.38 * strength)
    vol_p = (m15["volAnn"] - 50) * 0.55 if m15["volAnn"] > 50 else 0
    dis_p = (disp - 0.50) * 55 if disp > 0.50 else 0
    al_p = 0 if (aligned and not veto) else 20
    if veto:
        al_p += 15
    conf = clamp(raw - vol_p - dis_p - al_p, 0, 100)

    print("\n  -- fusion / gate ---------------------------------------------")
    print(f"  1m={d1} 5m={d5} 15m={d15} aligned={aligned} timing_veto={veto} direction={direction}")
    print(f"  composite confidence = {conf:.1f}%  (strength {strength:.2f}, agreement {agreement:.2f}, "
          f"risk {rc:.2f}, penalties vol {vol_p:.1f} / disp {dis_p:.1f} / align {al_p})")
    gate = direction != "FLAT" and conf >= GATE and risk_grade != "high"
    if gate:
        p = m15["price"]; a = m15["atr"]
        sl = p - 1.5 * a if direction == "LONG" else p + 1.5 * a
        tpk = p + 3.0 * a if direction == "LONG" else p - 3.0 * a
        print(f"\n  SIGNAL  {direction}  entry={p:.2f}  SL={sl:.2f}  TP={tpk:.2f}  ATR={a:.4f}  "
              f"R:R={abs(tpk-p)/abs(p-sl):.2f}")
    else:
        print(f"\n  NO SIGNAL — SILENCE (gate needs >= {GATE:.0f}% + aligned + risk not high)")

    if parity:
        f = ROOT / "tools" / "last_result.json"
        if f.exists():
            js = json.loads(f.read_text())["result"]
            print("\n  -- parity vs JS engine ---------------------------------------")
            rows = [("price", m15["price"], js["price"]),
                    ("RSI 15m", m15["rsi"], js["tf"]["m15"]["rsi"]),
                    ("SMA50 15m", m15["smaSlow"], js["tf"]["m15"]["smaSlow"]),
                    ("ATR 15m", m15["atr"], js["tf"]["m15"]["atr"]),
                    ("momentum20 15m", m15["mom20"], js["tf"]["m15"]["mom20"]),
                    ("volAnn 15m", m15["volAnn"], js["tf"]["m15"]["volAnn"]),
                    ("confidence", conf, js["confidence"])]
            for label, py, jsv in rows:
                delta = abs(py - jsv)
                print(f"  {label:<16} python={py:>12.4f}  js={jsv:>12.4f}  delta={delta:.4f} "
                      f"{'OK' if delta < 0.06 else 'CHECK'}")
        else:
            print("  (no tools/last_result.json for parity)")


if __name__ == "__main__":
    import urllib.parse  # noqa: E402
    main()
