#!/usr/bin/env node
/* Cheap verification of the gold rules against the saved history.
   Run: node scripts/verify_strategy.js   (exits non-zero on a broken rule)

   It checks the two things that silently rotted before:
   - only bars that opened while the gold market was open reach the backtest
     (no Saturday / Sunday-before-open / Friday-after-close / 21:00 break bars),
   - every trade keeps its geometry: a SELL stops above and targets below entry
     (BUY mirrored), with the target 2:1 against the stop. */
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const { marketBars, sessionStateAt } = require(path.join(ROOT, 'session.js'));
const { STRAT, backtest, stratStats, atrLookup, strategyPlan, strategySignal } =
  require(path.join(ROOT, 'strategy.js'));
const { candles: historyBars } = require(path.join(ROOT, 'history.js'));

const HIST = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/history/XAUUSD.json'), 'utf8'));
const TFS = ['D1', 'H4', 'H1'];
const RR = STRAT.tp / STRAT.sl;
// Pinned against the saved gold file. A number moving here means the history or the
// rules changed, which must be a deliberate, reviewed edit — not a silent drift.
const EXPECT = {
  D1: { full: 2283, bars: 1631, trades: 79, pf: 2.18 },
  H4: { full: 13699, bars: 9783, trades: 450, pf: 1.37 },
  H1: { full: 54776, bars: 37483, trades: 2118, pf: 0.82 },
};


let failed = 0, passed = 0;
function check(ok, msg) {
  if (ok) { passed++; return true; }
  failed++;
  console.log('  x ' + msg);
  return false;
}

// The file layout itself: a decoder that silently returns nothing would make every
// number below look fine (0 bars, 0 trades) while the gate judged nothing.
check(HIST && HIST.v === 2, 'history file is not in the v2 layout');
for (const tf of TFS) {
  const s = HIST.series && HIST.series[tf];
  check(!!s && s.n > 0 && Array.isArray(s.px) && s.px.length === s.n * 4 && s.t0 > 0,
    `${tf}: v2 series is missing or malformed`);
}
check(historyBars({}, 'D1').length === 0, 'decoder invented candles for an empty file');
check(historyBars({ series: {} }, 'D1').length === 0, 'decoder invented candles for an unknown timeframe');

for (const tf of TFS) {
  const full = historyBars(HIST, tf).filter(c => [c.o, c.h, c.l, c.c].every(isFinite));
  console.log(`\n${tf}: ${full.length} saved bars`);
  if (!full.length) { check(false, `${tf}: no saved candles`); continue; }

  const bars = marketBars(full);
  const utc = t => new Date(t * 1000);

  check(bars.length > 0 && bars.length < full.length, `${tf}: session filter kept ${bars.length}/${full.length} bars`);
  check(bars.every(c => sessionStateAt(c.t * 1000)), `${tf}: a kept bar opened while the market was shut`);
  check(!bars.some(c => utc(c.t).getUTCDay() === 6), `${tf}: Saturday bars leaked into the session series`);
  check(!bars.some(c => utc(c.t).getUTCDay() === 0 && utc(c.t).getUTCHours() < 22), `${tf}: Sunday bar before 22:00 UTC`);
  check(!bars.some(c => utc(c.t).getUTCDay() === 5 && utc(c.t).getUTCHours() >= 21), `${tf}: Friday bar after 21:00 UTC`);
  check(!bars.some(c => utc(c.t).getUTCHours() === 21), `${tf}: daily-break bar (21:00 UTC)`);

  const atr = atrLookup(full);
  const trades = backtest(bars, atr);
  check(trades.length >= STRAT.minTrades, `${tf}: only ${trades.length} trades (< ${STRAT.minTrades})`);

  let badDir = 0, badRR = 0, badR = 0, buys = 0, sells = 0;
  for (const t of trades) {
    const risk = Math.abs(t.entry - t.sl), reward = Math.abs(t.tp - t.entry);
    const dirOK = t.side === 'SELL'
      ? (t.sl > t.entry && t.tp < t.entry)
      : (t.sl < t.entry && t.tp > t.entry);
    if (!dirOK) {
      badDir++;
      if (badDir <= 3) console.log(`    ${t.side} @${t.t} entry ${t.entry} stop ${t.sl} target ${t.tp}`);
    }
    if (risk <= 0 || Math.abs(reward / risk - RR) > 0.02) badRR++;
    if (!isFinite(t.r)) badR++;
    if (t.side === 'SELL') sells++; else buys++;
  }
  check(badDir === 0, `${tf}: ${badDir} trades with the stop/target on the wrong side`);
  check(badRR === 0, `${tf}: ${badRR} trades whose target is not ${RR}:1 against the stop`);
  check(badR === 0, `${tf}: ${badR} trades with a non-numeric R`);
  check(buys > 0 && sells > 0, `${tf}: both sides traded (${buys} BUY / ${sells} SELL)`);

  const barsForPlan = bars, plan = strategyPlan(barsForPlan, atr);
  if (!check(!!plan, `${tf}: no plan on the newest session bar`)) continue;
  const lastT = barsForPlan[barsForPlan.length - 1].t;
  check(Math.abs(plan.atr - atr.get(lastT)) < 0.011, `${tf}: plan ATR ${plan.atr} is not the full-series ATR ${+(atr.get(lastT) || 0).toFixed(2)}`);
  check((strategySignal(barsForPlan, atr) || { bias: 'WAIT' }).bias === plan.bias, `${tf}: signal and plan disagree`);
  if (plan.bias === 'WAIT') {
    check(plan.entry === null && plan.stop === null && plan.targets === null, `${tf}: WAIT plan still carries levels`);
  } else {
    const dirOK = plan.bias === 'SELL'
      ? (plan.stop > plan.entry && plan.targets[0] < plan.entry)
      : (plan.stop < plan.entry && plan.targets[0] > plan.entry);
    check(dirOK, `${tf}: plan ${plan.bias} has the stop/target on the wrong side`);
  }

  const stats = stratStats(trades);
  const want = EXPECT[tf];
  check(full.length === want.full, `${tf}: saved bars ${full.length}, expected ${want.full}`);
  check(bars.length === want.bars, `${tf}: session bars ${bars.length}, expected ${want.bars}`);
  check(stats.trades === want.trades, `${tf}: ${stats.trades} trades, expected ${want.trades}`);
  check(stats.profit_factor === want.pf, `${tf}: PF ${stats.profit_factor}, expected ${want.pf}`);
  // The plan's ATR must be the full-series one: if it equals the filtered series' ATR,
  // somebody started computing ATR after the session filter and weekend gaps leak in.
  const filteredAtr = atrLookup(bars).get(lastT);
  check(filteredAtr !== undefined && Math.abs(filteredAtr - plan.atr) > 0.001,
    `${tf}: plan ATR ${plan.atr} equals the session-filtered ATR ${filteredAtr && +filteredAtr.toFixed(2)} — ATR must come from the full series`);
  console.log(`  session bars ${bars.length}/${full.length} (dropped ${full.length - bars.length})` +
    ` | trades ${stats.trades} (${buys} BUY / ${sells} SELL) | PF ${stats.profit_factor}` +
    ` | gate ${stats.trades >= STRAT.minTrades && stats.profit_factor >= STRAT.minPF ? 'pass' : 'fail'}` +
    ` | plan ${plan.bias}`);
}

console.log(`\n${failed ? 'FAILED: ' + failed + ' check(s), ' + passed + ' passed' : 'OK: all ' + passed + ' checks passed'}`);
process.exit(failed ? 1 : 0);
