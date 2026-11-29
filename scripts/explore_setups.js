#!/usr/bin/env node
/* Research only: test candidate setups on the saved gold history with the same
   costs, session filter and stop/target rules the app already uses, so a second
   setup is only added if the data supports it.

   node scripts/explore_setups.js                                  */
const path = require('path');
const fs = require('fs');
const { candles } = require('../history.js');
const { stratSeries, atrLookup, STRAT } = require('../strategy.js');
const { marketBars } = require('../session.js');

const file = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/history/XAUUSD.json'), 'utf8'));
const SL = STRAT.sl, TP = STRAT.tp, cost = p => p * STRAT.cost;

/* each setup returns +1 (long) / -1 (short) / 0 for bar i, reading i-1 and earlier */
const SETUPS = {
  // the shipped one: RSI crosses 50 in the trend's direction
  rsi50: (cs, s, i) => {
    const up = s.rsiA[i - 1] <= 50 && s.rsiA[i] > 50, dn = s.rsiA[i - 1] >= 50 && s.rsiA[i] < 50;
    if (up && s.emaF[i] > s.emaS[i]) return 1;
    if (dn && s.emaF[i] < s.emaS[i]) return -1;
    return 0;
  },
  // pullback: RSI dips under 45 inside an uptrend and turns back up
  pull45: (cs, s, i) => {
    if (s.emaF[i] > s.emaS[i] && s.rsiA[i - 1] <= 50 && s.rsiA[i] > 45 && s.rsiA[i] < 55) return 1;
    if (s.emaF[i] < s.emaS[i] && s.rsiA[i - 1] >= 50 && s.rsiA[i] < 55 && s.rsiA[i] > 45) return -1;
    return 0;
  },
  // EMA 20/50 cross with the trend filter implicit in the cross itself
  emacross: (cs, s, i) => {
    if (s.emaF[i - 1] <= s.emaS[i - 1] && s.emaF[i] > s.emaS[i]) return 1;
    if (s.emaF[i - 1] >= s.emaS[i - 1] && s.emaF[i] < s.emaS[i]) return -1;
    return 0;
  },
  // breakout of the prior 20-bar extreme, only with the EMA stack
  breakout20: (cs, s, i) => {
    if (i < 21) return 0;
    let hi = -Infinity, lo = Infinity;
    for (let k = i - 20; k < i; k++) { hi = Math.max(hi, cs[k].h); lo = Math.min(lo, cs[k].l); }
    if (cs[i].c > hi && s.emaF[i] > s.emaS[i]) return 1;
    if (cs[i].c < lo && s.emaF[i] < s.emaS[i]) return -1;
    return 0;
  },
  // trend continuation: three closes in a row in the trend's direction
  streak3: (cs, s, i) => {
    if (i < 4) return 0;
    const up = cs[i].c > cs[i - 1].c && cs[i - 1].c > cs[i - 2].c && cs[i - 2].c > cs[i - 3].c;
    const dn = cs[i].c < cs[i - 1].c && cs[i - 1].c < cs[i - 2].c && cs[i - 2].c < cs[i - 3].c;
    if (up && s.emaF[i] > s.emaS[i]) return 1;
    if (dn && s.emaF[i] < s.emaS[i]) return -1;
    return 0;
  },
};

function run(cs, atrMap, pick) {
  const s = stratSeries(cs), n = cs.length, trades = [];
  let pos = null;
  const atrAt = i => (atrMap && atrMap.get(cs[i].t)) || s.atrA[i];
  for (let i = STRAT.slow + 2; i < n - 1; i++) {
    if (pos) {
      const b = cs[i], long = pos.side === 'BUY';
      const hitSL = long ? b.l <= pos.sl : b.h >= pos.sl;
      const hitTP = long ? b.h >= pos.tp : b.l <= pos.tp;
      if (hitSL || hitTP) {
        let exit = hitSL ? pos.sl : pos.tp;
        if (hitSL && (long ? b.o < pos.sl : b.o > pos.sl)) exit = b.o;
        const risk = Math.abs(pos.entry - pos.sl);
        const r = long ? (exit - pos.entry) / risk : (pos.entry - exit) / risk;
        trades.push({ r, bars: i - pos.i });
        pos = null;
      }
    }
    const atr = atrAt(i);
    if (pos || !atr || s.rsiA[i] === null || s.rsiA[i - 1] === null) continue;
    const dir = pick(cs, s, i);
    if (!dir) continue;
    const next = cs[i + 1];
    if (!next) break;
    const entry = dir === 1 ? next.o + cost(next.o) : next.o - cost(next.o);
    pos = dir === 1
      ? { side: 'BUY', i: i + 1, entry, sl: entry - SL * atr, tp: entry + TP * atr }
      : { side: 'SELL', i: i + 1, entry, sl: entry + SL * atr, tp: entry - TP * atr };
  }
  const wins = trades.filter(t => t.r > 0), losses = trades.filter(t => t.r <= 0);
  const gw = wins.reduce((a, t) => a + t.r, 0), gl = Math.abs(losses.reduce((a, t) => a + t.r, 0));
  let cum = 0, peak = 0, dd = 0;
  trades.forEach(t => { cum += t.r; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); });
  return { trades: trades.length, pf: gl ? +(gw / gl).toFixed(2) : (gw ? 99 : 0),
    win: trades.length ? +(wins.length / trades.length * 100).toFixed(1) : 0,
    total_r: +cum.toFixed(1), dd: +dd.toFixed(1), avg_bars: trades.length ? +(trades.reduce((a, t) => a + t.bars, 0) / trades.length).toFixed(1) : 0 };
}

for (const tf of ['H4', 'D1']) {
  const raw = candles(file, tf);
  const cs = marketBars(raw), atrMap = atrLookup(raw);
  console.log(`\n=== ${tf} · ${cs.length} session bars ===`);
  for (const [name, pick] of Object.entries(SETUPS)) {
    const r = run(cs, atrMap, pick);
    const ok = r.trades >= STRAT.minTrades && r.pf >= STRAT.minPF && r.dd <= 12;
    console.log(`${ok ? 'PASS' : '    '} ${name.padEnd(11)} trades ${String(r.trades).padStart(4)} · PF ${String(r.pf).padStart(5)} · win ${String(r.win).padStart(5)}% · R ${String(r.total_r).padStart(6)} · DD ${String(r.dd).padStart(5)}R · ${r.avg_bars} bars`);
  }
  // What each setup says about the newest closed bar right now.
  const s = stratSeries(cs), i = cs.length - 1;
  const A = atrMap.get(cs[i].t) || s.atrA[i];
  const now = Object.entries(SETUPS).map(([name, pick]) => {
    const dir = pick(cs, s, i);
    if (!dir) return `${name}=wait`;
    const entry = cs[i].c, sl = entry - dir * SL * A, tp = entry + dir * TP * A;
    return `${name}=${dir > 0 ? 'BUY' : 'SELL'} entry ${entry.toFixed(2)} sl ${sl.toFixed(2)} tp ${tp.toFixed(2)}`;
  });
  console.log(`  now: ${new Date(cs[i].t * 1000).toISOString().slice(0, 16)} · ATR ${A.toFixed(2)}`);
  now.forEach(line => console.log('    ' + line));
}
