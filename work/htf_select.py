#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Select ONE structure on the validation slice, freeze it, then report held-out."""
from __future__ import annotations
import json
from pathlib import Path
import pandas as pd
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))

import htf
from htf import Cfg, simulate, stats

VAL = (pd.Timestamp("2026-10-08T08:06:00Z"), pd.Timestamp("2026-11-07T08:05:00Z"))
TEST = (pd.Timestamp("2026-11-07T08:06:00Z"), pd.Timestamp("2026-12-07T08:05:00Z"))

df1m = htf.load_1m()
bars1h = htf.resample(df1m, 60)
bars4h = htf.resample(df1m, 240)
print(f"1m bars {len(df1m)} | 1h {len(bars1h)} ({bars1h['complete'].sum()} complete) | "
      f"4h {len(bars4h)} ({bars4h['complete'].sum()} complete) | "
      f"range {df1m['dt'].min()} -> {df1m['dt'].max()}")

CANDIDATES = {
    "D20 · 4h filter · 2.5/3.0 · 7d": Cfg(donchian=20, use_4h=True, stop_atr=2.5, trail_atr=3.0, max_hold_h=168),
    "D12 · 4h filter · 2.5/3.0 · 7d": Cfg(donchian=12, use_4h=True, stop_atr=2.5, trail_atr=3.0, max_hold_h=168),
    "D20 · no filter · 2.5/3.0 · 7d": Cfg(donchian=20, use_4h=False, stop_atr=2.5, trail_atr=3.0, max_hold_h=168),
    "D24 · 4h filter · 2.5/3.0 · 7d": Cfg(donchian=24, use_4h=True, stop_atr=2.5, trail_atr=3.0, max_hold_h=168),
    "D20 · 4h filter · 3.0/3.0 · 7d": Cfg(donchian=20, use_4h=True, stop_atr=3.0, trail_atr=3.0, max_hold_h=168),
}

print("\n=== VALIDATION SLICE ONLY (2026-10-08 -> 2026-11-07) ===")
rows = []
for name, cfg in CANDIDATES.items():
    tr, skip_cost, skip_hold = simulate(cfg, df1m, bars1h, bars4h, *VAL)
    s = stats(tr)
    rows.append((name, s, skip_cost, skip_hold))
    print(f"{name:38s} trades={s['trades']:3d} win={s['netWin']:5.1f}% R={s['netR']:+7.2f} "
          f"PF={str(s['pf']):>5} exp={s['exp']:+.3f} DD={s['dd']:7.2f} skip_cost={skip_cost}")
