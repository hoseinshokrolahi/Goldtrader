#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Frozen structural choice -> held-out run on the requested last 30 days."""
from __future__ import annotations
import json, shutil, sys
from pathlib import Path
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.dates as mdates

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "work"))
import htf
from htf import Cfg, simulate, stats

FILES, OUT = ROOT / "files", ROOT / "work/out"
VAL = (pd.Timestamp("2026-10-08T08:06:00Z"), pd.Timestamp("2026-11-07T08:05:00Z"))
TEST = (pd.Timestamp("2026-11-07T08:06:00Z"), pd.Timestamp("2026-12-07T08:05:00Z"))
COMB = (VAL[0], TEST[1])

# FROZEN on the validation slice only — nothing below was chosen on Nov 7 – Dec 7.
FROZEN = Cfg(donchian=24, use_4h=True, stop_atr=2.5, trail_atr=3.0, max_hold_h=168)

df1m = htf.load_1m()
b1h = htf.resample(df1m, 60)
b4h = htf.resample(df1m, 240)

def run(cfg, window, label):
    tr, sc, sh = simulate(cfg, df1m, b1h, b4h, *window)
    s = stats(tr)
    print(f"{label:26s} trades={s['trades']:3d} gross={s['grossWin']:5.1f}% net={s['netWin']:5.1f}% "
          f"R={s['netR']:+7.2f} PF={str(s['pf']):>5} exp={s['exp']:+.3f} DD={s['dd']:7.2f} "
          f"avgH={s['avgHours']:5.1f} exits={s['exits']} skipped_cost={sc} se={s['seWin']}")
    return tr, s, sc, sh

print("=== FROZEN: Donchian-24 · 4h EMA50 filter · stop 2.5×ATR · trail 3.0×ATR · 7d ===")
val, s_val, sc_val, _ = run(FROZEN, VAL, "VALIDATION (Oct 8-Nov 7)")
test, s_test, sc_test, _ = run(FROZEN, TEST, "HELD-OUT  (Nov 7-Dec 7)")
comb, s_comb, sc_comb, _ = run(FROZEN, COMB, "COMBINED  (60 days)")

maker = Cfg(**{**FROZEN.__dict__, "maker": True})
print("\n=== maker-entry variant (limit, strict trade-through fill, 0.02%+0.01%/side) ===")
m_val, ms_val, _, _ = run(maker, VAL, "maker VALIDATION")
m_test, ms_test, _, _ = run(maker, TEST, "maker HELD-OUT")
m_comb, ms_comb, _, _ = run(maker, COMB, "maker COMBINED")

for name, tr in (("val", val), ("test", test), ("combined", comb),
                 ("maker_val", m_val), ("maker_test", m_test)):
    pd.DataFrame(tr).to_csv(OUT / f"htf_trades_{name}.csv", index=False)

# ---------------- equity: held-out + validation, new vs old ----------------
old = pd.concat([
    pd.read_csv(FILES / "trades_oos_30d.csv"),
    pd.read_csv(FILES / "trades_B_sl3_tp6_t120.csv"),
], ignore_index=True).rename(columns={"entry_time": "entryTime"})
old["entryTime"] = pd.to_datetime(old["entryTime"], utc=True)
old = old.sort_values("entryTime")
new = pd.DataFrame(val + test).sort_values("entryTime")
boundary = TEST[0]

fig, ax = plt.subplots(figsize=(11.5, 5.8), facecolor="#0d131a")
ax.set_facecolor("#0d131a")
for df, col, lbl, w in [
    (old, "#8b98a8", f"old 1m desk (v1 exits)  {old['R_net'].sum():+.1f}R", 1.4),
    (new, "#3ddc84", f"new 1h structure  {new['R_net'].sum():+.1f}R", 2.2),
]:
    x = [df["entryTime"].iloc[0] - pd.Timedelta(minutes=1)] + list(df["entryTime"])
    y = np.concatenate([[0], np.cumsum(df["R_net"].values)])
    ax.plot(x, y, color=col, lw=w, label=lbl)

ax.axvline(boundary, color="#7fb7ff", ls="--", lw=1.2)
tr = ax.get_xaxis_transform()
ax.text(boundary - pd.Timedelta(days=1), 0.045, "validation (chosen here)  →", color="#7fb7ff", fontsize=9,
        ha="right", transform=tr)
ax.text(boundary + pd.Timedelta(days=1), 0.045, "←  held-out (never tuned)", color="#7fb7ff", fontsize=9,
        ha="left", transform=tr)
ax.axhline(0, color="#2b3a4c", lw=1)
ax.axvspan(new["entryTime"].iloc[0], boundary, color="#1b2a3a", alpha=.3)
ax.set_title("GoldDesk HTF: 1h Donchian + 4h filter — net R after costs", color="#e8eef6", fontsize=12, loc="left")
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
png = FILES / "htf_equity.png"
fig.savefig(png, dpi=150, facecolor=fig.get_facecolor(), bbox_inches="tight")
plt.close(fig)

# ---------------- hand verification ----------------
bars = df1m
lines, ok_all = [], True
picks = [pd.DataFrame(test).iloc[1], pd.DataFrame(test).iloc[-2]]
for tr_ in picks:
    sign = 1 if tr_["dir"] == "LONG" else -1
    stop0 = tr_["entry"] - sign * tr_["stopPct"] / 100 * tr_["entry"]
    risk = abs(tr_["entry"] - stop0)
    t0 = int(pd.Timestamp(tr_["entryTime"]).timestamp() * 1000)
    j0 = int(np.argmax(bars["t"].values >= t0))
    # replay trail
    stop, best, hit_j, hit_px = stop0, tr_["entry"], None, None
    h = bars["h"].values; l = bars["l"].values; c = bars["c"].values
    atr0 = tr_["atr"]
    for j in range(j0 + 1, min(j0 + 168 * 60, len(bars))):
        if (sign > 0 and l[j] <= stop) or (sign < 0 and h[j] >= stop):
            hit_j, hit_px = j, stop; break
        best = max(best, h[j]) if sign > 0 else min(best, l[j])
        cand = best - sign * 3.0 * atr0
        stop = max(stop, cand) if sign > 0 else min(stop, cand)
    ok = hit_j is not None and abs(hit_px - tr_["exitPrice"]) < 0.05
    ok_all &= ok and abs(stop0 - tr_["stop0"]) < 0.05
    lines += [
        f"trade {tr_['entryTime']} {tr_['dir']} entry={tr_['entry']:.2f} atr={tr_['atr']:.4f} "
        f"stopPct={tr_['stopPct']:.3f}%",
        f"  initial stop = {tr_['entry']:.2f} {'-' if sign>0 else '+'} 2.5*{tr_['atr']:.4f} = {stop0:.2f} "
        f"(csv {tr_['stop0']:.2f}) {'OK' if abs(stop0-tr_['stop0'])<0.05 else 'MISMATCH'}",
        f"  trail = best({best:.2f}) {'-' if sign>0 else '+'} 3.0*ATR = {stop:.2f}; exit bar {hit_j} "
        f"@ {hit_px:.2f} vs csv {tr_['exitTime']} {tr_['exitPrice']:.2f} {'OK' if ok else 'MISMATCH'}",
        f"  R gross {tr_['R_gross']:+.3f} · cost {tr_['costR']:.3f} · R net {tr_['R_net']:+.3f}",
    ]
text = "\n".join(lines)
(OUT / "spotcheck_htf.txt").write_text(text, encoding="utf-8")
print("\n" + text)
print("SPOTCHECK_ALL_OK=", ok_all)

summary = {"frozen": FROZEN.__dict__, "validation": s_val, "heldout": s_test, "combined": s_comb,
           "maker": {"validation": ms_val, "heldout": ms_test, "combined": ms_comb}}
(OUT / "htf_summary.json").write_text(json.dumps(summary, indent=1))
for f in ("htf_trades_test.csv", "htf_trades_val.csv", "htf_trades_combined.csv", "htf_summary.json"):
    shutil.copyfile(OUT / f, FILES / f)
print("artifacts:", png.name, "htf_trades_test.csv", "htf_trades_combined.csv")
