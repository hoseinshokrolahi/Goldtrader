#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Out-of-sample report: comparison, combined equity, hand verification."""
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
FILES.mkdir(exist_ok=True)

oos = json.loads((OUT / "oos.json").read_text())
O, OT = oos["summary"], pd.DataFrame(oos["trades"])
IS_NAME = "B SL3/TP6 t120 f0.16"
V = json.loads((OUT / "variants.json").read_text())
IS = next(v for v in V["variants"] if v["name"] == IS_NAME)
IT = pd.DataFrame(V["tradesByVariant"][IS_NAME])

payload = json.loads(gzip.decompress((ROOT / "work/data/xautusdt_1m_oos_30d.json.gz").read_bytes()))
bars = pd.DataFrame(payload["candles"])

print("=" * 80)
print("OUT-OF-SAMPLE  2026-10-08 08:06 -> 2026-11-07 08:05 UTC")
print("=" * 80)
print(f"bars in window {O['data']['barsInWindow']} | warm-up {O['data']['warmupBars']} | gaps {O['data']['gaps']}")
print(f"evaluated {O['scan']['evaluated']} | raw signals {O['scan']['rawSignalBars']} ({O['scan']['gatePassRatePct']}%)")
print(f"trades {O['net']['trades']} | TP/SL/TIME {O['exits']['TP']}/{O['exits']['SL']}/{O['exits']['TIME']}")
print(f"gross win {O['gross']['winRate']}%  net win {O['net']['winRate']}%")
print(f"net R {O['net']['totalR']}  PF {O['net']['profitFactor']}  exp {O['net']['expectancy']}  DD {O['net']['maxDD']}")

# ---- combined ---------------------------------------------------------------
comb = pd.concat([OT, IT], ignore_index=True).sort_values("entryTime").reset_index(drop=True)
comb["cumR"] = comb["R_net"].cumsum()
boundary = pd.to_datetime("2026-11-07T08:06:00Z")
comb_win = (comb["R_net"] > 0).sum()
comb_total = comb["R_net"].sum()
comb_winsum = comb.loc[comb["R_net"] > 0, "R_net"].sum()
comb_losssum = comb.loc[comb["R_net"] <= 0, "R_net"].sum()
comb_pf = comb_winsum / abs(comb_losssum)
eq = np.concatenate([[0], comb["cumR"].values])
peak = np.maximum.accumulate(eq)
comb_dd = (eq - peak).min()

print(f"\ncombined: {len(comb)} trades, net win {comb_win/len(comb)*100:.1f}%, "
      f"total {comb_total:+.2f}R, PF {comb_pf:.3f}, maxDD {comb_dd:.2f}R")

row_comb = {
    "window": "combined", "trades": len(comb), "grossWin": None,
    "netWin": round(comb_win / len(comb) * 100, 2), "totalR": round(comb_total, 3),
    "pf": round(comb_pf, 3), "exp": round(comb_total / len(comb), 4),
    "dd": round(comb_dd, 3), "exits": f"{(comb['reason']=='TP').sum()}/{(comb['reason']=='SL').sum()}/{(comb['reason']=='TIME').sum()}"
}

# ---- equity chart ------------------------------------------------------------
x = [boundary - pd.Timedelta(days=30)] + list(pd.to_datetime(comb["entryTime"], utc=True))
fig, ax = plt.subplots(figsize=(11.5, 5.8), facecolor="#0d131a")
ax.set_facecolor("#0d131a")
ax.plot(x, eq, color="#d9b45b", lw=1.7, zorder=3)
ax.axvline(boundary, color="#7fb7ff", ls="--", lw=1.3, zorder=2)
ytop = ax.get_ylim()[1] * 0.92 if ax.get_ylim()[1] > 0 else 2
ax.text(boundary - pd.Timedelta(days=1), ytop, "out-of-sample (Oct 8 – Nov 7) →",
        color="#7fb7ff", fontsize=9, ha="right")
ax.text(boundary + pd.Timedelta(days=1), ytop, "← in-sample (Nov 7 – Dec 7)",
        color="#7fb7ff", fontsize=9, ha="left")
ax.axhline(0, color="#2b3a4c", lw=1)
ax.axvspan(x[0], boundary, color="#1b2a3a", alpha=.35, zorder=1)
ax.set_title("GoldDesk fixed config (SL3/TP6, f0.16, t120) — net R: out-of-sample then in-sample",
             color="#e8eef6", fontsize=12, loc="left")
ax.set_ylabel("cumulative net R", color="#c3ccd8")
ax.tick_params(colors="#8c9aad", labelsize=9)
for s in ax.spines.values():
    s.set_color("#233040")
ax.grid(True, color="#1b2432", lw=.7)
ax.xaxis.set_major_formatter(mdates.DateFormatter("%d %b"))
fig.tight_layout()
p1 = FILES / "oos_combined_equity.png"
fig.savefig(p1, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
plt.close(fig)

# ---- hand verification of 2 OOS trades --------------------------------------
picks = [OT[OT["reason"] == "TIME"].iloc[0], OT[OT["reason"] == "SL"].iloc[0]]
lines, ok_all = [], True
for tr in picks:
    sign = 1 if tr["dir"] == "LONG" else -1
    sl_calc = tr["entry"] - sign * 3.0 * tr["atr"]
    tp_calc = tr["entry"] + sign * 6.0 * tr["atr"]
    ok_sl = abs(sl_calc - tr["sl"]) <= 0.011
    ok_tp = abs(tp_calc - tr["tp"]) <= 0.011
    j0 = int(tr["entryIdx"]); found = None
    for j in range(j0 + 1, min(j0 + 120, len(bars) - 1) + 1):
        b = bars.iloc[j]
        hit_sl = (b["l"] <= tr["sl"]) if sign > 0 else (b["h"] >= tr["sl"])
        hit_tp = (b["h"] >= tr["tp"]) if sign > 0 else (b["l"] <= tr["tp"])
        if hit_sl: found = (j, "SL", tr["sl"]); break
        if hit_tp: found = (j, "TP", tr["tp"]); break
        if j == j0 + 120: found = (j, "TIME", b["c"]); break
    j, reason, px = found
    ok_exit = (j == int(tr["exitIdx"])) and (reason == tr["reason"])
    rg = sign * (px - tr["entry"]) / abs(tr["entry"] - tr["sl"])
    ok_all &= ok_sl and ok_tp and ok_exit
    lines += [
        f"trade #{tr['n']} {tr['dir']} entry={tr['entry']:.2f} atr={tr['atr']:.4f} ({tr['atrPct']:.4f}%)",
        f"  SL = {tr['entry']:.2f} {'-' if sign>0 else '+'} 3.0*{tr['atr']:.4f} = {sl_calc:.2f} (csv {tr['sl']:.2f}) {'OK' if ok_sl else 'MISMATCH'}",
        f"  TP = {tr['entry']:.2f} {'+' if sign>0 else '-'} 6.0*{tr['atr']:.4f} = {tp_calc:.2f} (csv {tr['tp']:.2f}) {'OK' if ok_tp else 'MISMATCH'}",
        f"  entry bar {j0} -> exit {j} ({j-j0} bars) first touch {reason} @ {px:.2f} "
        f"(csv {tr['exitTime']} {tr['exitPrice']:.2f}) {'OK' if ok_exit else 'MISMATCH'}",
        f"  R gross = {rg:+.3f} (csv {tr['R_gross']:+.3f})",
    ]
text = "\n".join(lines)
(OUT / "spotcheck_oos.txt").write_text(text, encoding="utf-8")
print("\n" + text)
print("SPOTCHECK_ALL_OK=", ok_all)

# ---- deliverables ------------------------------------------------------------
shutil.copyfile(OUT / "trades_oos.csv", FILES / "trades_oos_30d.csv")
raw = ROOT / "work/data/xautusdt_1m_oos_30d.json.gz"
shutil.copyfile(raw, FILES / raw.name)

summary = {
    "oos": {k: O["net"][k] for k in ("trades", "winRate", "totalR", "profitFactor", "expectancy", "maxDD")} | {"grossWin": O["gross"]["winRate"], "exits": O["exits"], "gate": O["scan"]["gatePassRatePct"], "se": O["seWinPct"]},
    "is": {k: IS["net"][k] for k in ("trades", "winRate", "totalR", "profitFactor", "expectancy", "maxDD")} | {"grossWin": IS["gross"]["winRate"], "exits": IS["exits"]},
    "combined": row_comb
}
(OUT / "oos_summary.json").write_text(json.dumps(summary, indent=1))
print("\nsummary:", json.dumps(summary, indent=1))
print("artifacts:", p1.name, "trades_oos_30d.csv", raw.name)
