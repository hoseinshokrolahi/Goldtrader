#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Charts + hand verification for the v1.1 stop/filter variant grid."""
from __future__ import annotations
import json, gzip
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "work/out"
FILES = ROOT / "files"

V = json.loads((OUT / "variants.json").read_text())
variants = V["variants"]
trades_by = V["tradesByVariant"]
payload = json.loads(gzip.decompress((ROOT / "work/data/xautusdt_1m_30d.json.gz").read_bytes()))
bars = pd.DataFrame(payload["candles"])

base = next(v for v in variants if v["name"].startswith("baseline"))
best = next(v for v in variants if v["name"] == "B SL3/TP6 t120 f0.16")
alt = next(v for v in variants if v["name"] == "A SL3/TP3 t120 f0.16")
print("baseline reproduced:", base["net"]["trades"], base["net"]["winRate"], base["net"]["totalR"])

# ---------- equity comparison -------------------------------------------------
def eq(name):
    ts = trades_by[name]
    r = np.cumsum([t["R_net"] for t in ts])
    t0 = pd.to_datetime(ts[0]["entryTime"], utc=True)
    return [t0] + list(pd.to_datetime([t["entryTime"] for t in ts], utc=True)), np.concatenate([[0], r])

fig, ax = plt.subplots(figsize=(11, 5.6), facecolor="#0d131a")
ax.set_facecolor("#0d131a")
for name, color, lbl, w in [
    (base["name"], "#8b98a8", f"baseline SL1.5/TP3 · t60 · no filter  ({base['net']['totalR']:+.1f}R)", 1.6),
    (alt["name"], "#d9b45b", f"A SL3/TP3 · t120 · f0.16  ({alt['net']['totalR']:+.1f}R)", 1.5),
    (best["name"], "#3ddc84", f"B SL3/TP6 · t120 · f0.16  ({best['net']['totalR']:+.1f}R)", 2.2),
]:
    x, y = eq(name)
    ax.plot(x, y, color=color, lw=w, label=lbl)
ax.axhline(0, color="#2b3a4c", lw=1)
ax.set_title("GoldDesk v1.1 — net cumulative R (after costs): baseline vs re-tuned variants",
             color="#e8eef6", fontsize=12, loc="left")
ax.set_ylabel("cumulative R", color="#c3ccd8")
ax.tick_params(colors="#8c9aad", labelsize=9)
for s in ax.spines.values():
    s.set_color("#233040")
ax.grid(True, color="#1b2432", lw=.7)
ax.xaxis.set_major_formatter(mdates.DateFormatter("%d %b"))
leg = ax.legend(loc="lower left", fontsize=9, facecolor="#121821", edgecolor="#233040")
for t in leg.get_texts():
    t.set_color("#c3ccd8")
fig.tight_layout()
p1 = FILES / "variant_equity_compare.png"
fig.savefig(p1, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
plt.close(fig)

# ---------- win-rate bar chart ------------------------------------------------
order = [base] + [v for v in variants if v is not base]
labels, vals, nets = [], [], []
for v in order:
    short = v["name"].replace("baseline ", "BASE ").replace("A SL3/TP3 ", "A ").replace("B SL3/TP6 ", "B ")
    short = short.replace("f0.00", "no filter").replace("f0.10", "f0.10").replace("f0.16", "f0.16").replace("f0.25", "f0.25")
    labels.append(short)
    vals.append(v["net"]["winRate"])
    nets.append(v["net"]["totalR"])

fig, ax = plt.subplots(figsize=(13, 6), facecolor="#0d131a")
ax.set_facecolor("#0d131a")
colors = ["#8b98a8"] + ["#d9b45b" if l.startswith("A") else "#3ddc84" for l in labels[1:]]
br = ax.bar(range(len(labels)), vals, color=colors, alpha=.9)
ax.axhline(base["net"]["winRate"], color="#ff8b80", ls="--", lw=1.2,
           label=f"baseline net win {base['net']['winRate']:.1f}%")
for i, (b, n) in enumerate(zip(br, nets)):
    ax.text(b.get_x() + b.get_width() / 2, b.get_height() + 0.7,
            f"{vals[i]:.1f}%\n{n:+.0f}R", ha="center", va="bottom", fontsize=6.4, color="#c3ccd8")
ax.set_xticks(range(len(labels)))
ax.set_xticklabels(labels, rotation=55, ha="right", fontsize=7, color="#8c9aad")
ax.set_ylim(0, 62)
ax.set_ylabel("net win rate %", color="#c3ccd8")
ax.set_title("Net win rate across variants (bar label: net win % / net total R)", color="#e8eef6", fontsize=12, loc="left")
ax.tick_params(colors="#8c9aad", labelsize=8)
for s in ax.spines.values():
    s.set_color("#233040")
ax.grid(True, axis="y", color="#1b2432", lw=.7)
leg = ax.legend(fontsize=9, facecolor="#121821", edgecolor="#233040")
for t in leg.get_texts():
    t.set_color("#c3ccd8")
fig.tight_layout()
p2 = FILES / "variant_winrate_bars.png"
fig.savefig(p2, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
plt.close(fig)

# ---------- hand verification (SL3/TP3, t240, f0.16) -------------------------
name = "A SL3/TP3 t240 f0.16"
ts = trades_by[name]
picks = [next(t for t in ts if t["reason"] == "TP"),
         next(t for t in ts if t["reason"] == "SL"),
         next(t for t in ts if t["reason"] == "TIME")]
lines, all_ok = [], True
for tr in picks:
    sign = 1 if tr["dir"] == "LONG" else -1
    sl_calc = tr["entry"] - sign * 3.0 * tr["atr"]
    tp_calc = tr["entry"] + sign * 3.0 * tr["atr"]
    ok_sl = abs(sl_calc - tr["sl"]) <= 0.011
    ok_tp = abs(tp_calc - tr["tp"]) <= 0.011
    j0 = int(tr["entryIdx"]); found = None
    for j in range(j0 + 1, min(j0 + 240, len(bars) - 1) + 1):
        b = bars.iloc[j]
        hit_sl = (b["l"] <= tr["sl"]) if sign > 0 else (b["h"] >= tr["sl"])
        hit_tp = (b["h"] >= tr["tp"]) if sign > 0 else (b["l"] <= tr["tp"])
        if hit_sl: found = (j, "SL", tr["sl"]); break
        if hit_tp: found = (j, "TP", tr["tp"]); break
        if j == j0 + 240: found = (j, "TIME", b["c"]); break
    j, reason, px = found
    ok_exit = (j == int(tr["exitIdx"])) and (reason == tr["reason"])
    rg = sign * (px - tr["entry"]) / abs(tr["entry"] - tr["sl"])
    all_ok = all_ok and ok_sl and ok_tp and ok_exit
    lines += [
        f"trade #{tr['n']} {tr['dir']} entry={tr['entry']:.2f} atr={tr['atr']:.4f} ({tr['atrPct']:.4f}%)",
        f"  SL = {tr['entry']:.2f} {'-' if sign>0 else '+'} 3.0*{tr['atr']:.4f} = {sl_calc:.2f} (csv {tr['sl']:.2f}) {'OK' if ok_sl else 'MISMATCH'}",
        f"  TP = {tr['entry']:.2f} {'+' if sign>0 else '-'} 3.0*{tr['atr']:.4f} = {tp_calc:.2f} (csv {tr['tp']:.2f}) {'OK' if ok_tp else 'MISMATCH'}",
        f"  entry bar {j0} -> exit {j} ({j-j0} bars) first touch {reason} @ {px:.2f} "
        f"(csv {tr['exitTime']} {tr['exitPrice']:.2f}) {'OK' if ok_exit else 'MISMATCH'}",
        f"  R gross = {rg:+.3f} (csv {tr['R_gross']:+.3f})",
    ]
text = "\n".join(lines)
(OUT / "spotcheck_v11_variant.txt").write_text(text, encoding="utf-8")
print(text)
print("SPOTCHECK_ALL_OK=", all_ok)

# ---------- copy CSVs ---------------------------------------------------------
import shutil
csv_map = {
    "trades_baseline_SL1.5_TP3_t60_nofilter.csv": "trades_baseline.csv",
    "trades_A_SL3_TP3_t60_f0.16.csv": "trades_A_sl3_tp3_t60.csv",
    "trades_A_SL3_TP3_t120_f0.16.csv": "trades_A_sl3_tp3_t120.csv",
    "trades_A_SL3_TP3_t240_f0.16.csv": "trades_A_sl3_tp3_t240.csv",
    "trades_B_SL3_TP6_t60_f0.16.csv": "trades_B_sl3_tp6_t60.csv",
    "trades_B_SL3_TP6_t120_f0.16.csv": "trades_B_sl3_tp6_t120.csv",
    "trades_B_SL3_TP6_t240_f0.16.csv": "trades_B_sl3_tp6_t240.csv",
}
for src, dst in csv_map.items():
    shutil.copyfile(OUT / src, FILES / dst)
print("artifacts:", p1.name, p2.name, *csv_map.values())
