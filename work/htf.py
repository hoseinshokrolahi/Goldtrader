#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GoldDesk HTF — structural rework: 1h decisions, 4h context, ATR trailing exit.

WHY (diagnosis, not tuning):
  1m ATR ~0.18% of price vs 0.12% round-trip cost -> the tradable move is barely
  larger than the cost. No SL/TP tweak fixes that. The fix is structural: decide
  on 1h bars (ATR(1h) ~0.4-0.8% of price, several times the cost), hold for hours
  to days, trade 10-30 times a month instead of hundreds.

STRUCTURE
  - Signal: Donchian breakout of the last N closed 1h bars (trend/breakout regime).
  - Context: 4h trend filter (4h close vs 4h EMA), built from 1m as well.
  - Entry: market at the 1h close (taker) or resting limit with trade-through fill (maker).
  - Stop: 2.5 x ATR(14, 1h) from entry; trailed at 3.0 x ATR from the best price since entry.
  - No fixed take-profit: winners are trailed, not truncated by a calendar clock.
  - Max hold: 7 days (safety, not the primary exit).
  - Cost rule: stop distance (%) >= 4 x round-trip cost (rule, same as before).

SELECTION PROTOCOL
  Candidates are evaluated ONLY on the validation slice (2026-10-08 -> 2026-11-07).
  The winner is frozen and then run once on the held-out slice (2026-11-07 ->
  2026-12-07). The held-out number is the headline.
"""
from __future__ import annotations
import gzip, json
from dataclasses import dataclass, asdict
from pathlib import Path
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
FILES = ROOT / "files"
OUT = ROOT / "work/out"

FEE_TAKER = 0.0004
SLIP = 0.0002
FEE_MAKER = 0.0002
SLIP_MAKER = 0.0001
ROUND_TRIP_TAKER = (FEE_TAKER + SLIP) * 2      # 0.12%
ROUND_TRIP_MAKER = (FEE_MAKER + SLIP_MAKER) * 2  # 0.06%
MIN_STOP_TO_COST = 4.0
ATR_PERIOD = 14


# --------------------------------------------------------------------------- data
def load_1m() -> pd.DataFrame:
    frames = []
    for f in ("files/xautusdt_1m_oos_30d.json.gz", "files/xautusdt_1m_30d.json.gz"):
        p = json.loads(gzip.decompress((ROOT / f).read_bytes()))
        frames.append(pd.DataFrame(p["candles"]))
    df = pd.concat(frames, ignore_index=True).drop_duplicates("t").sort_values("t").reset_index(drop=True)
    df["dt"] = pd.to_datetime(df["t"], unit="ms", utc=True)
    return df


def resample(df1m: pd.DataFrame, minutes: int) -> pd.DataFrame:
    """OHLCV bars aligned to the epoch, built from 1m only."""
    span = minutes * 60_000
    g = df1m.groupby(df1m["t"] // span)
    out = pd.DataFrame({
        "t": g["t"].min(),
        "o": g["o"].first(), "h": g["h"].max(), "l": g["l"].min(), "c": g["c"].last(),
        "v": g["v"].sum(),
    })
    out["dt"] = pd.to_datetime(out["t"], unit="ms", utc=True)
    # keep only buckets where all minutes are present (complete bars)
    counts = g["t"].count()
    out["complete"] = counts.reindex(out.index).values == minutes
    return out.reset_index(drop=True)


def wilder(s: pd.Series, period: int) -> pd.Series:
    return s.ewm(alpha=1 / period, adjust=False).mean()


def atr_series(bars: pd.DataFrame, period: int = ATR_PERIOD) -> pd.Series:
    prev = bars["c"].shift(1)
    tr = pd.concat([bars["h"] - bars["l"], (bars["h"] - prev).abs(), (bars["l"] - prev).abs()], axis=1).max(axis=1)
    return wilder(tr.iloc[1:], period).reindex(bars.index).ffill()


def ema(s: pd.Series, period: int) -> pd.Series:
    return s.ewm(span=period, adjust=False).mean()


def rsi(s: pd.Series, period: int = 14) -> pd.Series:
    d = s.diff()
    up = d.clip(lower=0); dn = -d.clip(upper=0)
    rs = wilder(up, period) / wilder(dn, period).replace(0, np.nan)
    return (100 - 100 / (1 + rs)).fillna(50)


# ----------------------------------------------------------------------- strategy
@dataclass
class Cfg:
    donchian: int = 20
    ema4h: int = 50
    use_4h: bool = True
    stop_atr: float = 2.5
    trail_atr: float = 3.0
    max_hold_h: int = 168
    maker: bool = False
    min_atr_pct: float = 0.20     # derived: 2.5*ATR% >= 4*0.12% => ATR% >= 0.192%


def simulate(cfg: Cfg, df1m: pd.DataFrame, bars1h: pd.DataFrame, bars4h: pd.DataFrame,
             start: pd.Timestamp, end: pd.Timestamp):
    b = bars1h[(bars1h["complete"]) & (bars1h["dt"] >= start) & (bars1h["dt"] < end)].copy()
    b["atr"] = atr_series(bars1h, ATR_PERIOD).loc[b.index]
    b["don_hi"] = b["h"].rolling(cfg.donchian, min_periods=cfg.donchian).max().shift(1)
    b["don_lo"] = b["l"].rolling(cfg.donchian, min_periods=cfg.donchian).min().shift(1)

    # 4h context aligned onto each 1h bar (only fully closed 4h bars)
    b4 = bars4h[bars4h["complete"]].copy()
    b4["ema"] = ema(b4["c"], cfg.ema4h)
    b4 = b4[["dt", "c", "ema"]].rename(columns={"c": "c4", "ema": "ema4"})
    # a 4h bar may only be used AFTER it has closed -> align on its close time
    b4["dt"] = b4["dt"] + pd.Timedelta(hours=4)
    b = pd.merge_asof(b.sort_values("dt"), b4.sort_values("dt"), on="dt", direction="backward")

    m1_t = df1m["t"].values
    m1_h = df1m["h"].values
    m1_l = df1m["l"].values
    m1_c = df1m["c"].values

    trades, skipped_cost, skipped_hold = [], 0, 0
    in_pos_until = -1

    for i in range(cfg.donchian + 1, len(b)):
        row = b.iloc[i]
        if not np.isfinite(row["atr"]) or not np.isfinite(row["don_hi"]):
            continue
        atr_pct = row["atr"] / row["c"] * 100
        long_break = row["c"] > row["don_hi"]
        short_break = row["c"] < row["don_lo"]
        if not (long_break or short_break):
            continue
        direction = 1 if long_break else -1
        if cfg.use_4h:
            if not np.isfinite(row.get("ema4", np.nan)):
                continue
            if direction > 0 and not (row["c"] > row["ema4"]):
                continue
            if direction < 0 and not (row["c"] < row["ema4"]):
                continue
        # cost rule (structural, not fitted): stop distance >= 4x round-trip cost
        cost_rt = ROUND_TRIP_MAKER if cfg.maker else ROUND_TRIP_TAKER
        if cfg.stop_atr * atr_pct < MIN_STOP_TO_COST * cost_rt * 100:
            skipped_cost += 1
            continue
        entry_t = int(row["t"]) + 3_600_000           # next bar's open (1h close)
        j0 = np.searchsorted(m1_t, entry_t)
        if j0 >= len(m1_t) - 2:
            skipped_hold += 1
            continue
        if j0 <= in_pos_until:                        # no overlapping positions (index compare)
            continue

        # --- entry (market at next 1h open = first 1m bar of next hour) or maker limit
        if cfg.maker:
            # resting limit 0.25*ATR better than the breakout close, valid 3 hours
            limit = row["c"] - direction * 0.25 * row["atr"]
            fill = None
            for j in range(j0, min(j0 + 180, len(m1_t))):
                if (direction > 0 and m1_l[j] < limit) or (direction < 0 and m1_h[j] > limit):
                    fill = (j, limit); break
            if fill is None:
                continue
            j_entry, entry = fill
        else:
            j_entry, entry = j0, m1_c[j0]

        atr0 = row["atr"]
        risk = cfg.stop_atr * atr0
        stop = entry - direction * risk
        best = entry
        exit_j, exit_px, reason = None, None, None
        max_bars = cfg.max_hold_h * 60
        for j in range(j_entry + 1, min(j_entry + max_bars, len(m1_t))):
            hi, lo = m1_h[j], m1_l[j]
            if (direction > 0 and lo <= stop) or (direction < 0 and hi >= stop):
                exit_j, exit_px = j, stop
                reason = "TRAIL" if (direction > 0 and best > entry) or (direction < 0 and best < entry) else "STOP"
                break
            best = max(best, hi) if direction > 0 else min(best, lo)
            trail = best - direction * cfg.trail_atr * atr0
            stop = max(stop, trail) if direction > 0 else min(stop, trail)
            if j == j_entry + max_bars - 1:
                exit_j, exit_px, reason = j, m1_c[j], "MAXHOLD"
        if exit_j is None:
            skipped_hold += 1
            continue

        gross = direction * (exit_px - entry) / risk
        cost = cost_rt * entry / risk
        trades.append({
            "entryTime": pd.to_datetime(m1_t[j_entry], unit="ms", utc=True),
            "dir": "LONG" if direction > 0 else "SHORT",
            "entry": round(float(entry), 2), "stop0": round(float(entry - direction * risk), 2),
            "atr": round(float(atr0), 4), "atrPct": round(float(atr_pct), 3),
            "stopPct": round(float(risk / entry * 100), 3),
            "exitTime": pd.to_datetime(m1_t[exit_j], unit="ms", utc=True),
            "exitPrice": round(float(exit_px), 2), "reason": reason,
            "hoursHeld": round((exit_j - j_entry) / 60, 1),
            "R_gross": round(float(gross), 4), "costR": round(float(cost), 4),
            "R_net": round(float(gross - cost), 4),
        })
        in_pos_until = exit_j

    return trades, skipped_cost, skipped_hold


def stats(trades):
    if not trades:
        return dict(trades=0, grossWin=0, netWin=0, netR=0, pf=0, exp=0, dd=0, avgHours=0,
                    exits={}, seWin=0)
    d = pd.DataFrame(trades)
    r = d["R_net"].values
    w, l = r[r > 0], r[r <= 0]
    eq = np.cumsum(r)
    dd = float((eq - np.maximum.accumulate(np.concatenate([[0], eq]))[1:]).min())
    return dict(
        trades=len(d),
        grossWin=round(float((d["R_gross"] > 0).mean() * 100), 1),
        netWin=round(float(len(w) / len(r) * 100), 1),
        netR=round(float(r.sum()), 2),
        pf=round(float(w.sum() / abs(l.sum())), 3) if len(l) and l.sum() < 0 else None,
        exp=round(float(r.mean()), 3),
        dd=round(dd, 2),
        avgHours=round(float(d["hoursHeld"].mean()), 1),
        exits=d["reason"].value_counts().to_dict(),
        seWin=round(float(np.sqrt((len(w) / len(r)) * (1 - len(w) / len(r)) / len(r)) * 100), 2),
    )
