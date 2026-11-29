# -*- coding: utf-8 -*-
"""Build data/history/<SYMBOL>.json: compact historical candles for the rule-based backtest.

Run locally (or manually from Actions later):
    python scripts/fetch_history.py
"""
import datetime
import json
import os
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT_DIR = os.path.join(ROOT, "data", "history")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/124.0 Safari/537.36")

SYMBOLS = {
    "XAUUSD": "GC=F", "XAGUSD": "SI=F", "EURUSD": "EURUSD=X", "GBPUSD": "GBPUSD=X",
    "USDJPY": "USDJPY=X", "BTCUSD": "BTC-USD", "ETHUSD": "ETH-USD",
    "US500": "^GSPC", "US30": "^DJI", "NAS100": "^IXIC", "VIX": "^VIX",
    "DXY": "DX-Y.NYB", "US10Y": "^TNX", "WTI": "CL=F",
}
H1_SYMBOLS = {"XAUUSD", "EURUSD", "BTCUSD", "US500"}
STEPS = {"D1": 86400, "H1": 3600}


def precision_of(bars):
    """Fewest decimals that reproduce every quote exactly (Yahoo carries 4)."""
    for p in range(0, 5):
        s = 10 ** p
        if all(round(float(v) * s) / s == float(v) for row in bars for v in row[1:5]):
            return p
    return 4


def encode_series(bars, step):
    """v2 layout, same rules as scripts/compact_history.js and history.js: integer
    units in one delta stream + timestamps rebuilt from the step grid and `skip`."""
    p = precision_of(bars)
    scale = 10 ** p
    px, skip, prev, prev_t = [], [], 0, 0
    for i, row in enumerate(bars):
        t = int(row[0])
        if i:
            dt = t - prev_t
            if dt != step:
                skip.append([i, dt])
        prev_t = t
        for v in row[1:5]:
            unit = int(round(float(v) * scale))
            px.append(unit - prev)
            prev = unit
    return {"t0": int(bars[0][0]) if bars else 0, "n": len(bars),
            "step": step, "p": p, "skip": skip, "px": px}


def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def fetch(yahoo, interval, rng):
    q = urllib.parse.quote(yahoo, safe="")
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{q}"
           f"?range={rng}&interval={interval}&includePrePost=false")
    data = json.loads(get(url))
    res = ((data.get("chart") or {}).get("result") or [None])[0]
    if not res:
        return []
    quote = ((res.get("indicators") or {}).get("quote") or [{}])[0]
    out = []
    for i, ts in enumerate(res.get("timestamp") or []):
        try:
            c = float(quote["close"][i])
            o = float(quote["open"][i] if quote["open"][i] is not None else c)
            h = float(quote["high"][i] if quote["high"][i] is not None else max(o, c))
            l = float(quote["low"][i] if quote["low"][i] is not None else min(o, c))
        except (TypeError, ValueError, IndexError, KeyError):
            continue
        out.append([int(ts), round(o, 4), round(h, 4), round(l, 4), round(c, 4)])
    return out


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    generated = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    total = 0
    for sym, yahoo in SYMBOLS.items():
        entry = {"v": 2, "generated_at": generated, "symbol": sym,
                 "source": "Yahoo Finance historical snapshot", "series": {}}
        try:
            daily = fetch(yahoo, "1d", "5y")
        except Exception as exc:
            print(f"{sym} D1 failed: {exc}")
            daily = []
        entry["series"]["D1"] = encode_series(daily, STEPS["D1"])
        hourly = []
        if sym in H1_SYMBOLS:
            try:
                hourly = fetch(yahoo, "60m", "6mo")
            except Exception as exc:
                print(f"{sym} H1 failed: {exc}")
            entry["series"]["H1"] = encode_series(hourly, STEPS["H1"])
        path = os.path.join(OUT_DIR, sym + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(entry, f, ensure_ascii=False, separators=(",", ":"))
        size = os.path.getsize(path) / 1024
        total += size
        print(f"{sym}: D1={len(daily)}" + (f" H1={len(hourly)}" if sym in H1_SYMBOLS else "") + f" ({size:.0f} KB)")
        time.sleep(0.4)
    print(f"Wrote {len(SYMBOLS)} files to {OUT_DIR} ({total:.0f} KB)")


if __name__ == "__main__":
    main()
