"""Paper-trade logger for Market AI Pro.

PAPER MODE ONLY — never places real orders. Tracks a manually entered trade
against the live gold price (gold-api.com) and logs outcome to paper_trades.csv.

Usage:
  python paper_trade.py --side BUY --entry 3650 --stop 3630 --tp 3690 --tf H4
  python paper_trade.py --check   # evaluate open paper trades against live price

Prerequisites for REAL execution (NOT implemented here):
  - Reinstall MetaTrader 5 + demo account (was removed).
  - VPS for 24/7.
  - Journal proof: 30+ decided trades, win rate >= 45%, PF >= 1.5.
"""
import argparse, csv, json, os, sys, urllib.request
from datetime import datetime, timezone

CSV = os.path.join(os.path.dirname(__file__), "paper_trades.csv")
FIELDS = ["id","opened_at","tf","side","entry","stop","tp","rr","status","closed_at","exit_price","r","pnl_r"]

def live_price():
    try:
        with urllib.request.urlopen("https://api.gold-api.com/price/XAU", timeout=10) as r:
            d = json.loads(r.read())
            return float(d.get("price") or d.get("bid") or 0)
    except Exception as e:
        print("price fetch failed:", e); return None

def load():
    if not os.path.exists(CSV): return []
    with open(CSV, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))

def save(rows):
    with open(CSV, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)

def add_trade(side, entry, stop, tp, tf):
    side = side.upper()
    assert side in ("BUY","SELL")
    entry, stop, tp = float(entry), float(stop), float(tp)
    risk = abs(entry - stop)
    reward = abs(tp - entry)
    rr = round(reward / risk, 2) if risk else 0
    rows = load()
    tid = "P" + datetime.now(timezone.utc).strftime("%Y%m%d%H%M%S")
    rows.append({"id":tid,"opened_at":datetime.now(timezone.utc).isoformat(),"tf":tf,"side":side,
        "entry":entry,"stop":stop,"tp":tp,"rr":rr,"status":"open","closed_at":"","exit_price":"","r":"","pnl_r":""})
    save(rows)
    print("PAPER TRADE LOGGED (no real order):", tid, side, entry, stop, tp, "RR", rr)

def check():
    rows = load()
    px = live_price()
    if px is None: return
    print("Live gold price:", px)
    changed = False
    for r in rows:
        if r["status"] != "open": continue
        entry, stop, tp = float(r["entry"]), float(r["stop"]), float(r["tp"])
        side = r["side"]
        hit_stop = (px <= stop) if side == "BUY" else (px >= stop)
        hit_tp   = (px >= tp)   if side == "BUY" else (px <= tp)
        if hit_stop:
            r["status"]="loss"; r["exit_price"]=px; r["r"]=-1; r["closed_at"]=datetime.now(timezone.utc).isoformat(); changed=True
            print(r["id"], "→ LOSS (stop hit)")
        elif hit_tp:
            r["status"]="win"; r["exit_price"]=px; r["r"]=r["rr"]; r["closed_at"]=datetime.now(timezone.utc).isoformat(); changed=True
            print(r["id"], "→ WIN (target hit)")
        else:
            print(r["id"], "open | entry", entry, "stop", stop, "tp", tp, "| price", px)
    if changed: save(rows)
    # summary
    done = [r for r in rows if r["status"] in ("win","loss")]
    if done:
        wins = sum(1 for r in done if r["status"]=="win")
        net = sum(float(r["r"]) for r in done)
        print(f"Summary: {len(done)} closed, {wins} wins, win rate {wins/len(done)*100:.1f}%, net {net:+.2f}R")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--side")
    ap.add_argument("--entry", type=float)
    ap.add_argument("--stop", type=float)
    ap.add_argument("--tp", type=float)
    ap.add_argument("--tf", default="H4")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    if args.check:
        check(); return
    if not (args.side and args.entry and args.stop and args.tp):
        ap.error("need --side --entry --stop --tp (or --check)")
    print("PAPER MODE — no real orders will be placed.")
    add_trade(args.side, args.entry, args.stop, args.tp, args.tf)

if __name__ == "__main__":
    main()
