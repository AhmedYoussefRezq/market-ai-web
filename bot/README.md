# Paper Trading Scaffold (Market AI Pro)

**PAPER MODE ONLY — never places real orders.**

This scaffold logs trades manually and tracks outcomes against the live gold price.
It is a *scaffold*, not an auto-execution bot.

## Prerequisites for REAL execution (not implemented)
- Reinstall MetaTrader 5 + a DEMO account (MT5 was removed from this machine).
- A VPS for 24/7 operation.
- Journal proof: 30+ decided trades, win rate >= 45%, PF >= 1.5 (check the app's journal).

## Usage
```bash
# Log a paper trade (from the app's "توليد" output)
python paper_trade.py --side BUY --entry 3650 --stop 3630 --tp 3690 --tf H4

# Evaluate open paper trades against live gold price
python paper_trade.py --check
```

## Safety gate
This script never connects to a broker. Real execution is intentionally not
implemented. To add it later, build a separate MT5 EA/Python bridge with a
demo-only guard and the same validation gate.