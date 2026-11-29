"""Rebuild the M15/M30 gold history from Binance (PAXGUSDT).

The saved XAUUSD.json only carries H1/H4/D1, so switching the app to M15 or M30
could only see the 500 live bars Binance returns (~5 days for M15) — far too
little for the backtest gate, and the plan card had nothing solid to stand on.
This script stores both intraday series on the same Binance grid, in the same
compact v2 layout, in a separate file so the H1/H4/D1 numbers never move:

    python scripts/fetch_intraday_history.py              # M15 90d + M30 180d
    python scripts/fetch_intraday_history.py --days 120   # custom M15 window

Only closed candles are stored (the forming bar is dropped), exactly like the
other history file.
"""
import argparse
import datetime
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from fetch_gold_history import compact, encode_series, get  # noqa: E402

ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "data", "history", "XAUUSD_intraday.json")
PAIR = "PAXGUSDT"
LIMIT = 1000
SLEEP = 0.12
# timeframe -> (Binance interval, step seconds, days of history)
PLAN = {"M15": ("15m", 900, 90), "M30": ("30m", 1800, 180)}


def fetch_window(interval, start_ms, end_ms):
    rows, guard = {}, 0
    end = end_ms
    while end > start_ms and guard < 40:
        guard += 1
        url = (f"https://api.binance.com/api/v3/klines?symbol={PAIR}"
               f"&interval={interval}&limit={LIMIT}&endTime={end}")
        batch = get(url)
        if not batch:
            break
        for r in batch:
            rows[int(r[0])] = r
        first = int(batch[0][0])
        if first <= start_ms:
            break
        end = first - 1
        time.sleep(SLEEP)
    return [rows[k] for k in sorted(rows) if k >= start_ms]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=0, help="override the window for every timeframe")
    args = ap.parse_args()

    now = int(time.time() * 1000)
    entry = {
        "v": 2,
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "symbol": "XAUUSD",
        "source": "Binance PAXGUSDT klines (Binance grid, intraday)",
        "series": {},
    }
    for tf, (interval, step, days) in PLAN.items():
        window = (args.days or days) * 86400 * 1000
        bars = compact(fetch_window(interval, now - window, now), now)
        if not bars:
            print(f"{tf}: no bars returned — left out")
            continue
        entry["series"][tf] = encode_series(bars, step)
        first = datetime.datetime.utcfromtimestamp(bars[0][0]).strftime("%Y-%m-%d %H:%M")
        print(f"{tf}: {len(bars)} bars | {first} -> {bars[-1][0]}")

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(entry, f, separators=(",", ":"), ensure_ascii=False)
    size = os.path.getsize(OUT) / 1024
    print(f"wrote {OUT} ({size:.0f} KB)")


if __name__ == "__main__":
    main()
