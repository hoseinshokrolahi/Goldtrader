#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GoldDesk v1.1 — 30-day backtest reporting: stats, equity curve, sample trade,
and a hand-verification of 3 trades straight from the raw 1m series."""
from __future__ import annotations
import gzip, json, statistics as st
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "work" / "out"
FILES = ROOT / "files"
FILES.mkdir(exist_ok=True)

payload = json.loads(gzip.decompress((ROOT / "work/data/xautusdt_1m_30d.json.gz").read_bytes()))
candles = payload["candles"]
df = pd.DataFrame(candles)
df["dt"] = pd.to_datetime(df["t"], unit="ms", utc=True)
data = json.loads((OUT / "trades.json").read_text())
S, trades = data["summary"], data["trades"]
t = pd.DataFrame(trades)

print("=" * 78)
print("  GoldDesk v1.1 — 30-day backtest on XAUTUSDT (1m, no look-ahead)")
print("=" * 78)
print(f"  data      : {payload['source']}  {S['data']['first']} -> {S['data']['last']}")
print(f"  bars      : {payload['bars']} 1m bars, gaps={payload['gapCount']}, missing={payload['missingBars']}")
print(f"  evaluated : {S['scan']['evaluatedBars']} bars  |  raw signal bars: {S['scan']['rawSignalBars']}"
      f"  ({S['scan']['gatePassRatePct']}%)")
print(f"  trades    : {S['trades']['unique']}  (long {S['trades']['longs']} / short {S['trades']['shorts']})")
print(f"  exits     : TP {S['trades']['exits']['TP']} · SL {S['trades']['exits']['SL']} · TIME {S['trades']['exits']['TIME']}")

# ---- extra descriptors -------------------------------------------------------
t["stop_pct"] = t["risk"] / t["entry"] * 100
print(f"  stop dist : mean {t['stop_pct'].mean():.3f}% of price (median {t['stop_pct'].median():.3f}%)")
print(f"  cost      : mean {t['costR'].mean():.2f}R per trade (max {t['costR'].max():.2f}R)")

# ---- equity curves -----------------------------------------------------------
def curve(col):
    eq = t[col].cumsum().values
    eqp = np.concatenate([[0.0], eq])
    peak = np.maximum.accumulate(eqp)
    dd = eqp - peak
    return eqp, dd

gross, dd_g = curve("R_gross")
net, dd_n = curve("R_net")
times = pd.to_datetime([t["entryTime"].iloc[0]] + list(t["entryTime"]), utc=True)

fig, ax = plt.subplots(2, 1, figsize=(11, 7.2), sharex=True,
                       gridspec_kw={"height_ratios": [3, 1.2], "hspace": 0.08})
fig.patch.set_facecolor("#0d131a")
for a in ax:
    a.set_facecolor("#0d131a")
    a.tick_params(colors="#8c9aad", labelsize=9)
    for s in a.spines.values():
        s.set_color("#233040")
    a.grid(True, color="#1b2432", linewidth=.7)

ax[0].plot(times, gross, color="#8b98a8", lw=1.4, label=f"Gross  {S['gross']['totalR']:+.1f}R")
ax[0].plot(times, net, color="#ff6b60", lw=1.8, label=f"Net of costs  {S['net']['totalR']:+.1f}R")
ax[0].axhline(0, color="#2b3a4c", lw=1)
ax[0].set_ylabel("Cumulative R", color="#c3ccd8")
ax[0].set_title("GoldDesk v1.1 — XAUTUSDT 30d backtest: cumulative R per trade",
                color="#e8eef6", fontsize=12, loc="left")
leg = ax[0].legend(loc="lower left", fontsize=9, facecolor="#121821", edgecolor="#233040")
for txt in leg.get_texts():
    txt.set_color("#c3ccd8")

ax[1].fill_between(times, dd_n, 0, color="#ef4444", alpha=.35)
ax[1].plot(times, dd_n, color="#ff8b80", lw=1)
ax[1].set_ylabel("DD (R)", color="#c3ccd8")
ax[1].xaxis.set_major_formatter(mdates.DateFormatter("%d %b"))
ax[1].set_xlabel("entry time (UTC)", color="#8c9aad")
fig.tight_layout()
eq_png = FILES / "equity_curve_xaut_30d.png"
fig.savefig(eq_png, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
plt.close(fig)

# ---- sample trade chart ------------------------------------------------------
tp_trades = t[t["reason"] == "TP"].sort_values("R_net", ascending=False)
sample = tp_trades.iloc[0]
i0, i1 = int(sample["entryIdx"]), int(sample["exitIdx"])
lo = max(0, i0 - 25)
hi = min(len(df) - 1, i1 + 25)
w = df.iloc[lo:hi + 1]
fig, ax = plt.subplots(figsize=(11, 5), facecolor="#0d131a")
ax.set_facecolor("#0d131a")
ax.plot(w["dt"], w["c"], color="#7fb7ff", lw=1.3, label="close 1m")
ax.fill_between(w["dt"], w["l"], w["h"], color="#3d5a80", alpha=.25, label="high-low")
ax.axhline(sample["tp"], color="#22c55e", ls="--", lw=1.4, label=f"TP {sample['tp']}")
ax.axhline(sample["sl"], color="#ef4444", ls="--", lw=1.4, label=f"SL {sample['sl']}")
ax.axhline(sample["entry"], color="#d9b45b", ls=":", lw=1.2, label=f"entry {sample['entry']}")
ax.axvspan(w["dt"].iloc[0], pd.to_datetime(sample["entryTime"]), color="#12202c", alpha=.5)
ax.scatter([pd.to_datetime(sample["entryTime"])], [sample["entry"]], marker="^", s=140,
           color="#f0cf82", edgecolor="#0a0e13", zorder=5, label="entry")
ax.scatter([pd.to_datetime(sample["exitTime"])], [sample["exitPrice"]], marker="v", s=140,
           color="#22c55e", edgecolor="#0a0e13", zorder=5, label="exit (TP)")
ax.set_title(f"Sample trade #{int(sample['n'])} — {sample['dir']}  conf {sample['confidence']}%  "
             f"R net {sample['R_net']:+.2f}", color="#e8eef6", fontsize=12, loc="left")
ax.tick_params(colors="#8c9aad", labelsize=9)
for s in ax.spines.values():
    s.set_color("#233040")
ax.grid(True, color="#1b2432", lw=.7)
ax.xaxis.set_major_formatter(mdates.DateFormatter("%H:%M"))
leg = ax.legend(loc="best", fontsize=8, facecolor="#121821", edgecolor="#233040")
for txt in leg.get_texts():
    txt.set_color("#c3ccd8")
fig.tight_layout()
sample_png = FILES / "sample_trade_xaut.png"
fig.savefig(sample_png, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
plt.close(fig)

# ---- hand verification of 3 trades ------------------------------------------
def verify(row):
    sign = 1 if row["dir"] == "LONG" else -1
    sl_calc = row["entry"] - sign * 1.5 * row["atr"]
    tp_calc = row["entry"] + sign * 3.0 * row["atr"]
    lines = [
        f"trade #{int(row['n'])} {row['dir']} entry={row['entry']:.2f} atr={row['atr']:.4f}",
        f"  SL = {row['entry']:.2f} {'-' if sign>0 else '+'} 1.5*{row['atr']:.4f} = "
        f"{sl_calc:.2f}   (csv {row['sl']:.2f})  {'OK' if abs(sl_calc-row['sl'])<0.011 else 'MISMATCH'}",
        f"  TP = {row['entry']:.2f} {'+' if sign>0 else '-'} 3.0*{row['atr']:.4f} = "
        f"{tp_calc:.2f}   (csv {row['tp']:.2f})  {'OK' if abs(tp_calc-row['tp'])<0.011 else 'MISMATCH'}",
    ]
    # independent scan of the raw bars
    j0 = int(row["entryIdx"])
    found = None
    for j in range(j0 + 1, min(j0 + 60, len(df) - 1) + 1):
        b = df.iloc[j]
        hit_sl = b["l"] <= row["sl"] if sign > 0 else b["h"] >= row["sl"]
        hit_tp = b["h"] >= row["tp"] if sign > 0 else b["l"] <= row["tp"]
        if hit_sl:
            found = (j, "SL", row["sl"]); break
        if hit_tp:
            found = (j, "TP", row["tp"]); break
        if j == j0 + 60:
            found = (j, "TIME", b["c"]); break
    j, reason, px = found
    ok = (j == int(row["exitIdx"])) and (reason == row["reason"])
    lines += [
        f"  bar index entry {j0} -> exit {j} (held {j-j0} bars, csv {int(row['barsHeld'])})",
        f"  first touch: {reason} at {df.iloc[j]['dt']} price {px:.2f} "
        f"(csv {row['exitTime']} {row['exitPrice']:.2f})  {'OK' if ok else 'MISMATCH'}",
        f"  R gross = ({px:.2f} - {row['entry']:.2f})/{abs(row['entry']-row['sl']):.4f} = "
        f"{sign*(px-row['entry'])/abs(row['entry']-row['sl']):+.3f} (csv {row['R_gross']:+.3f})",
    ]
    return "\n".join(lines), ok

picks = [t[t["reason"] == "TP"].iloc[0], t[t["reason"] == "SL"].iloc[0], t[t["reason"] == "TIME"].iloc[0]]
checks = [verify(r) for _, r in zip(range(3), picks)]
all_ok = all(ok for _, ok in checks)
report = "\n".join(txt for txt, _ in checks)
(OUT / "spotcheck.txt").write_text(report, encoding="utf-8")
print("\n-- spot check (independent recomputation) ----------------------")
print(report)
print(f"\nSPOTCHECK_ALL_OK={all_ok}")

# ---- deliverable CSV ---------------------------------------------------------
trades_csv = FILES / "trades_xaut_30d.csv"
t.drop(columns=["stop_pct"]).to_csv(trades_csv, index=False)

print("\nartifacts:")
for p in (eq_png, sample_png, trades_csv):
    print(" ", p, p.stat().st_size, "bytes")
print(json.dumps({"equity_png": str(eq_png), "sample_png": str(sample_png),
                  "csv": str(trades_csv), "gross_dd_R": round(float(dd_g.min()), 3),
                  "net_dd_R": round(float(dd_n.min()), 3),
                  "net_dd_pct_1pct_risk": round(float(dd_n.min()), 2)}))
