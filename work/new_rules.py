#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GoldDesk v2 exit/entry rules — validated on both windows with the SAME engine.

New trade model (all parameters named, defaults match the LEAN constants):
  entry      : gatePass (unchanged engine) + stop-distance >= 4x round-trip cost
  initial SL : 3.0 x ATR(15m)                 -> defines R
  partial    : 50% at +2.0 x ATR, remainder trailed
  trail      : 1.5 x ATR from best price since entry, floor = entry (after partial)
  no-progress: at bar 60, if MFE < 0.5R -> close at market
  hard cap   : 480 bars (safety, previously 120 fixed)
  costs      : 0.04% fee + 0.02% slippage per side (round trip 0.12%)
"""
from __future__ import annotations
import gzip, json
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "work/out"
FILES = ROOT / "files"

# --- named parameters (identical to GoldDeskAlgorithm.cs) --------------------
INITIAL_STOP_ATR = 3.0
PARTIAL_ATR = 2.0
PARTIAL_FRACTION = 0.5
TRAIL_ATR = 1.5
NO_PROGRESS_BARS = 60
NO_PROGRESS_R = 0.5
MAX_BARS_HELD = 480
FEE = 0.0004
SLIP = 0.0002
ROUND_TRIP_COST = (FEE + SLIP) * 2          # 0.0012
MIN_STOP_TO_COST = 4.0                      # rule: stop distance >= 4x round-trip cost

def load(path):
    return json.loads(gzip.decompress((ROOT / path).read_bytes()))["candles"]

def simulate(signals, bars, window_end=None):
    trades = []
    last = None
    ignored_open = 0
    ignored_end = 0
    in_trade_until = -1
    for s in signals:
        if window_end and s["t"] > window_end:
            continue
        atr = s["atr"]; entry = s["close"]; sign = 1 if s["dir"] == "LONG" else -1
        # --- rule: stop distance (in %) must be >= 4x round-trip cost
        stop_pct = INITIAL_STOP_ATR * atr / entry * 100
        if stop_pct < MIN_STOP_TO_COST * ROUND_TRIP_COST * 100:
            continue
        prev, last = last, s
        if prev and prev["dir"] == s["dir"] and s["i"] == prev["i"] + 1:
            continue
        if s["i"] <= in_trade_until:
            ignored_open += 1
            continue
        if s["i"] + MAX_BARS_HELD >= len(bars):
            ignored_end += 1
            continue

        sl = entry - sign * INITIAL_STOP_ATR * atr
        initial_sl = sl
        risk = abs(entry - sl)                      # = 3*ATR
        partial_level = entry + sign * PARTIAL_ATR * atr
        partial_done = False
        partial_px = None
        trail = None
        best = entry
        exit_i = None; exit_px = None; reason = None
        mfe = 0.0

        for j in range(s["i"] + 1, s["i"] + MAX_BARS_HELD + 1):
            b = bars[j]
            hi, lo, cl = b["h"], b["l"], b["c"]
            # 1) stop first (conservative if both touched)
            if (sign > 0 and lo <= sl) or (sign < 0 and hi >= sl):
                exit_i, exit_px, reason = j, sl, ("SL" if not partial_done else "TRAIL")
                break
            # 2) partial at +2 ATR
            if not partial_done and ((sign > 0 and hi >= partial_level) or (sign < 0 and lo <= partial_level)):
                partial_done = True
                partial_px = partial_level
                trail = entry                      # move stop to breakeven after booking half
                sl = trail
                # best is updated from next bar (no intrabar look-ahead)
            # 3) trailing on the remainder
            if partial_done:
                best = max(best, hi) if sign > 0 else min(best, lo)
                cand = best - sign * TRAIL_ATR * atr
                trail = max(trail, cand) if sign > 0 else min(trail, cand)
                sl = trail
                if (sign > 0 and lo <= trail) or (sign < 0 and hi >= trail):
                    exit_i, exit_px, reason = j, trail, "TRAIL"
                    break
            # 4) no-progress timeout
            mfe = max(mfe, sign * ((hi if sign > 0 else lo) - entry) / risk)
            if not partial_done and j - s["i"] == NO_PROGRESS_BARS and mfe < NO_PROGRESS_R:
                exit_i, exit_px, reason = j, cl, "TIMEOUT"
                break
            if j == s["i"] + MAX_BARS_HELD:
                exit_i, exit_px, reason = j, cl, "TIMEOUT"
                break
        if exit_i is None:
            ignored_end += 1
            continue

        if partial_done:
            gross = 0.5 * sign * (partial_px - entry) / risk + 0.5 * sign * (exit_px - entry) / risk
            kind = "PARTIAL+TRAIL" if reason == "TRAIL" else "PARTIAL+TIMEOUT"
        else:
            gross = sign * (exit_px - entry) / risk
            kind = "SL" if reason == "SL" else "TIMEOUT"
        cost = ROUND_TRIP_COST * entry / risk
        trades.append({
            "n": len(trades) + 1, "entryTime": pd.to_datetime(s["t"], unit="ms", utc=True),
            "dir": s["dir"], "confidence": s["conf"], "entry": +entry, "sl0": +round(initial_sl, 2),
            "atr": atr, "atrPct": s["atrPct"], "stopPct": round(stop_pct, 4),
            "exitTime": pd.to_datetime(bars[exit_i]["t"] + 60000, unit="ms", utc=True),
            "exitPrice": +exit_px, "reason": kind, "barsHeld": exit_i - s["i"],
            "R_gross": round(gross, 4), "costR": round(cost, 4), "R_net": round(gross - cost, 4),
            "partial": bool(partial_done), "partialPx": +partial_px if partial_done else None})
        in_trade_until = exit_i
    return trades, ignored_open, ignored_end


def metrics(t):
    if not t:
        return dict(trades=0, netWin=0, netR=0, pf=0, exp=0, dd=0, avgBars=0,
                    partialPct=0, slPct=0, trailPct=0, timeoutPct=0, avgWin=0, avgLoss=0)
    r = np.array([x["R_net"] for x in t])
    wins = r[r > 0]; losses = r[r <= 0]
    eq = np.cumsum(r); dd = float((eq - np.maximum.accumulate(np.concatenate([[0], eq]))[1:]).min())
    reasons = pd.Series([x["reason"] for x in t])
    return dict(
        trades=len(t),
        netWin=round(len(wins) / len(t) * 100, 2),
        netR=round(float(r.sum()), 3),
        pf=round(float(wins.sum() / abs(losses.sum())), 3) if losses.sum() < 0 else None,
        exp=round(float(r.mean()), 4),
        dd=round(dd, 3),
        avgBars=round(float(np.mean([x["barsHeld"] for x in t])), 1),
        partialPct=round(float((reasons.str.startswith("PARTIAL")).mean() * 100), 1),
        slPct=round(float((reasons == "SL").mean() * 100), 1),
        trailPct=round(float((reasons == "PARTIAL+TRAIL").mean() * 100), 1),
        timeoutPct=round(float((reasons.str.contains("TIMEOUT")).mean() * 100), 1),
        avgWin=round(float(wins.mean()), 3) if len(wins) else 0,
        avgLoss=round(float(losses.mean()), 3) if len(losses) else 0)


if __name__ == "__main__":
    windows = {
        "OOS": dict(data="work/data/xautusdt_1m_oos_30d.json.gz",
                    sigs="work/out/raw_signals_oos.json",
                    end=pd.Timestamp("2026-11-07T08:05:00Z")),
        "IS": dict(data="work/data/xautusdt_1m_30d.json.gz",
                   sigs="work/out/raw_signals.json", end=None),
    }
    result, all_trades = {}, []
    for name, w in windows.items():
        bars = load(w["data"])
        sigs = json.loads((ROOT / w["sigs"]).read_text())["signals"]
        end_ms = int(w["end"].timestamp() * 1000) if w["end"] is not None else None
        tr, io, ie = simulate(sigs, bars, end_ms)
        m = metrics(tr); m["ignoredWhileOpen"] = io; m["unresolved"] = ie
        result[name] = m
        df = pd.DataFrame(tr)
        df.to_csv(OUT / f"trades_v2_{name.lower()}.csv", index=False)
        all_trades.append(df)
        print(f"{name}: {json.dumps(m)}")

    comb = pd.concat(all_trades, ignore_index=True).sort_values("entryTime").reset_index(drop=True)
    cm = metrics(comb.to_dict("records"))
    result["COMBINED"] = cm
    print("COMBINED:", json.dumps(cm))
    comb.to_csv(OUT / "trades_v2_combined.csv", index=False)
    (OUT / "v2_metrics.json").write_text(json.dumps(result, indent=1))
