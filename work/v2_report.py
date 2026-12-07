#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""v2 (new exits) vs v1 (fixed SL/TP/time) — comparison, equity, hand checks."""
from __future__ import annotations
import json, gzip, shutil
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

ROOT = Path(__file__).resolve().parents[1]
OUT, FILES = ROOT / "work/out", ROOT / "files"

v2 = {n: pd.read_csv(OUT / f"trades_v2_{n}.csv") for n in ("oos", "is", "combined")}

RENAME = {"entryTime": "entry_time", "exitTime": "exit_time", "exitPrice": "exit_price",
          "exit_reason": "reason", "direction": "dir", "barsHeld": "bars_held",
          "bar_held": "bars_held"}

def norm(df):
    df = df.rename(columns=RENAME)
    df["entry_time"] = pd.to_datetime(df["entry_time"], utc=True)
    return df

old_oos = norm(pd.read_csv(FILES / "trades_oos_30d.csv"))
old_is = norm(pd.read_csv(FILES / "trades_B_sl3_tp6_t120.csv"))
new_oos = norm(v2["oos"].copy())
new_is = norm(v2["is"].copy())

old = pd.concat([old_oos, old_is], ignore_index=True).sort_values("entry_time").reset_index(drop=True)
new = pd.concat([new_oos, new_is], ignore_index=True).sort_values("entry_time").reset_index(drop=True)
boundary = pd.Timestamp("2026-11-07T08:06:00Z")

def desc(df, col="R_net"):
    r = df[col].values
    wins, losses = r[r > 0], r[r <= 0]
    eq = np.cumsum(r); dd = float((eq - np.maximum.accumulate(np.concatenate([[0], eq]))[1:]).min())
    return dict(trades=len(df), win=round(len(wins) / len(df) * 100, 1),
                R=round(float(r.sum()), 2),
                pf=round(float(wins.sum() / abs(losses.sum())), 3) if losses.sum() < 0 else None,
                exp=round(float(r.mean()), 3), dd=round(dd, 2),
                bars=int(round(df["bars_held"].mean())) if "bars_held" in df else
                     int(round(df["barsHeld"].mean())))

print("OLD  OOS:", desc(old_oos))
print("NEW  OOS:", desc(new_oos))
print("OLD   IS:", desc(old_is))
print("NEW   IS:", desc(new_is))
print("OLD comb:", desc(old))
print("NEW comb:", desc(new))

# ---------- equity: old vs new, OOS then IS ----------
fig, ax = plt.subplots(figsize=(11.5, 5.8), facecolor="#0d131a")
ax.set_facecolor("#0d131a")
for df, color, lbl, w in [
    (old, "#8b98a8", f"v1 fixed SL/TP/time  ({old['R_net'].sum():+.1f}R)", 1.6),
    (new, "#d9b45b", f"v2 partial + trail + no-progress  ({new['R_net'].sum():+.1f}R)", 2.0),
]:
    x = [df["entry_time"].iloc[0] - pd.Timedelta(minutes=1)] + list(df["entry_time"])
    y = np.concatenate([[0], np.cumsum(df["R_net"].values)])
    ax.plot(x, y, color=color, lw=w, label=lbl)

ax.axvline(boundary, color="#7fb7ff", ls="--", lw=1.2)
trans = ax.get_xaxis_transform()
ax.text(boundary - pd.Timedelta(days=1), 0.045, "out-of-sample  →", color="#7fb7ff", fontsize=9,
        ha="right", transform=trans)
ax.text(boundary + pd.Timedelta(days=1), 0.045, "←  in-sample", color="#7fb7ff", fontsize=9,
        ha="left", transform=trans)
ax.axhline(0, color="#2b3a4c", lw=1)
ax.axvspan(new["entry_time"].iloc[0], boundary, color="#1b2a3a", alpha=.35)
ax.set_title("GoldDesk v1 vs v2 — net R after costs (OOS first, then in-sample)", color="#e8eef6", fontsize=12, loc="left")
ax.set_ylabel("cumulative net R", color="#c3ccd8")
ax.tick_params(colors="#8c9aad", labelsize=9)
for s in ax.spines.values():
    s.set_color("#233040")
ax.grid(True, color="#1b2432", lw=.7)
ax.xaxis.set_major_formatter(mdates.DateFormatter("%d %b"))
leg = ax.legend(loc="lower left", fontsize=9, facecolor="#121821", edgecolor="#233040")
for t in leg.get_texts():
    t.set_color("#c3ccd8")
fig.tight_layout()
p = FILES / "v2_vs_v1_equity.png"
fig.savefig(p, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
plt.close(fig)

# ---------- hand verification of 2 v2 trades ----------
payload = json.loads(gzip.decompress((ROOT / "work/data/xautusdt_1m_oos_30d.json.gz").read_bytes()))
bars = pd.DataFrame(payload["candles"])
v2oos = v2["oos"].copy()
v2oos["entryTime"] = pd.to_datetime(v2oos["entryTime"], utc=True)
lines, ok_all = [], True

def replay(tr):
    """Independent re-derivation from the raw 1m bars, sign-aware."""
    sign = 1 if tr["dir"] == "LONG" else -1
    entry, atr = tr["entry"], tr["atr"]
    sl0 = entry - sign * 3.0 * atr
    part = entry + sign * 2.0 * atr
    t0 = int(pd.Timestamp(tr["entryTime"]).timestamp() * 1000)
    i0 = int(np.argmax(bars["t"].values >= t0))
    sl, trail, best, partial_done, partial_px = sl0, sl0, entry, False, None
    exit_i, exit_px, reason = None, None, None
    mfe = 0.0
    for j in range(i0 + 1, min(i0 + 480, len(bars) - 1) + 1):
        b = bars.iloc[j]; hi, lo, cl = b["h"], b["l"], b["c"]
        if (sign > 0 and lo <= sl) or (sign < 0 and hi >= sl):
            exit_i, exit_px, reason = j, sl, ("SL" if not partial_done else "TRAIL"); break
        if not partial_done and ((sign > 0 and hi >= part) or (sign < 0 and lo <= part)):
            partial_done, partial_px = True, part
            trail, sl = entry, entry
        if partial_done:
            best = max(best, hi) if sign > 0 else min(best, lo)
            cand = best - sign * 1.5 * atr
            trail = max(trail, cand) if sign > 0 else min(trail, cand)
            sl = trail
            if (sign > 0 and lo <= trail) or (sign < 0 and hi >= trail):
                exit_i, exit_px, reason = j, trail, "TRAIL"; break
        mfe = max(mfe, sign * ((hi if sign > 0 else lo) - entry) / (3.0 * atr))
        if not partial_done and j - i0 == 60 and mfe < 0.5:
            exit_i, exit_px, reason = j, cl, "TIMEOUT"; break
        if j == i0 + 480:
            exit_i, exit_px, reason = j, cl, "TIMEOUT"; break
    return dict(i0=i0, sl0=sl0, part=part, partial=partial_done, partial_px=partial_px,
                trail=trail, best=best, i=exit_i, px=exit_px, reason=reason)

picks = [v2oos[v2oos["reason"] == "PARTIAL+TRAIL"].iloc[0], v2oos[v2oos["reason"] == "TIMEOUT"].iloc[0]]
for tr in picks:
    r = replay(tr)
    ok_sl = abs(r["sl0"] - tr["sl0"]) <= 0.02
    ok_part = (not r["partial"] and pd.isna(tr["partialPx"])) or (
        r["partial"] and pd.notna(tr["partialPx"]) and abs(r["part"] - tr["partialPx"]) <= 0.02)
    expect_reason = "PARTIAL+TRAIL" if (r["partial"] and r["reason"] == "TRAIL") else \
                    ("PARTIAL+TIMEOUT" if r["partial"] else r["reason"])
    ok_exit = abs(r["px"] - tr["exitPrice"]) <= 0.02 and expect_reason == tr["reason"]
    ok_all &= ok_sl and ok_part and ok_exit
    lines += [
        f"trade #{tr['n']} {tr['dir']} entry={tr['entry']:.2f} atr={tr['atr']:.4f} bars={tr['barsHeld']}",
        f"  SL0 = {tr['entry']:.2f} {'-' if r['sl0']<tr['entry'] else '+'} 3.0*{tr['atr']:.4f} = {r['sl0']:.2f} "
        f"(csv {tr['sl0']:.2f}) {'OK' if ok_sl else 'MISMATCH'}",
        f"  partial = {tr['entry']:.2f} {'+' if r['part']>tr['entry'] else '-'} 2.0*{tr['atr']:.4f} = {r['part']:.2f} "
        f"(csv {('%.2f' % tr['partialPx']) if pd.notna(tr['partialPx']) else '—'}) {'OK' if ok_part else 'MISMATCH'}",
    ]
    if r["partial"]:
        lines.append(f"  partial hit, trail floored at entry; best extreme {r['best']:.2f} -> "
                     f"trail {r['trail']:.2f} = best {'-' if tr['dir']=='LONG' else '+'} 1.5*ATR  "
                     f"(csv exit {tr['exitPrice']:.2f})")
    lines += [
        f"  exit bar {r['i']} ({expect_reason}) @ {r['px']:.2f} — csv {tr['exitTime']} {tr['exitPrice']:.2f} "
        f"{'OK' if ok_exit else 'MISMATCH'}",
        f"  R gross {tr['R_gross']:+.3f} · cost {tr['costR']:.3f} · R net {tr['R_net']:+.3f}",
    ]

text = "\n".join(lines)
(OUT / "spotcheck_v2.txt").write_text(text, encoding="utf-8")
print("\n" + text)
print("SPOTCHECK_ALL_OK=", ok_all)

for n in ("oos", "is"):
    shutil.copyfile(OUT / f"trades_v2_{n}.csv", FILES / f"trades_v2_{n}.csv")
print("artifacts:", p.name, "trades_v2_oos.csv", "trades_v2_is.csv")
