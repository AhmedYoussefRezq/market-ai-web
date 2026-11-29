# -*- coding: utf-8 -*-
"""Rebuild data/history/XAUUSD.json straight from Binance (PAXGUSDT).

Why: the old file came from Yahoo with its own daily/h4 grids (D1 at 05:00 UTC,
H4 at 01:00 UTC), so the gate had to re-align two different grids at runtime and
ended up counting duplicate bars at the seam. This script stores H1/H4/D1 on the
exact grid Binance uses for the live feed, so history and live candles line up
bar for bar and only closed candles are ever backtested.

    python scripts/fetch_gold_history.py
"""
import datetime
import json
import os
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "data", "history", "XAUUSD.json")
PAIR = "PAXGUSDT"
TF = {"H1": "1h", "H4": "4h", "D1": "1d"}
STEPS = {"H1": 3600, "H4": 14400, "D1": 86400}
LIMIT = 1000          # Binance max klines per request
SLEEP = 0.12
# PAXGUSDT started trading on 2020-09-04; stopping there avoids empty responses.
START_MS = 1599000000000


def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": "market-ai-history/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def fetch_all(interval, end_ms):
    """Walk backwards from `end_ms` until Binance runs out of candles."""
    rows, guard = {}, 0
    end = end_ms
    while guard < 400:
        guard += 1
        url = (f"https://api.binance.com/api/v3/klines?symbol={PAIR}"
               f"&interval={interval}&limit={LIMIT}&endTime={end}")
        batch = get(url)
        if not batch:
            break
        for r in batch:
            rows[int(r[0])] = r
        first = int(batch[0][0])
        if first <= START_MS:
            break
        nxt = first - 1
        if nxt >= end:
            break
        end = nxt
        time.sleep(SLEEP)
    return [rows[k] for k in sorted(rows)]


def compact(rows, now_ms):
    out = []
    for r in rows:
        try:
            t = int(r[0]) // 1000
            o, h, l, c = (float(r[1]), float(r[2]), float(r[3]), float(r[4]))
            close_ms = int(r[6])
        except (TypeError, ValueError, IndexError):
            continue
        if close_ms > now_ms:      # still forming: the backtest must never see it
            continue
        if not all(map(lambda x: x == x and x > 0, (o, h, l, c))):
            continue
        out.append([t, round(o, 2), round(h, 2), round(l, 2), round(c, 2)])
    return out


def precision_of(bars):
    """Fewest decimals that reproduce every price exactly (gold needs 2)."""
    for p in range(0, 5):
        s = 10 ** p
        if all(round(float(v) * s) / s == float(v) for row in bars for v in row[1:5]):
            return p
    return 4


def encode_series(bars, step):
    """v2 layout: integer units in one delta stream, timestamps on the step grid
    with a skip list for gaps — same rules as scripts/compact_history.js."""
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


def main():
    now = int(time.time() * 1000)
    entry = {
        "v": 2,
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "symbol": "XAUUSD",
        "source": "Binance PAXGUSDT klines (Binance grid: D1 00:00 UTC, H4 00/04/08/12/16/20 UTC)",
        "series": {},
    }
    for tf, iv in TF.items():
        bars = compact(fetch_all(iv, now), now)
        entry["series"][tf] = encode_series(bars, STEPS[tf])
        print(f"{tf}: {len(bars)} bars"
              + (f" | {datetime.datetime.utcfromtimestamp(bars[0][0])} -> "
                 f"{datetime.datetime.utcfromtimestamp(bars[-1][0])}" if bars else ""))
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(entry, f, ensure_ascii=False, separators=(",", ":"))
    print(f"wrote {OUT} ({os.path.getsize(OUT)/1024/1024:.2f} MB)")


if __name__ == "__main__":
    main()
