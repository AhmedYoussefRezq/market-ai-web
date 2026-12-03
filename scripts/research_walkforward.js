#!/usr/bin/env node
/* Walk-forward + SMC-confluence research for the gold rules.
   Run: node scripts/research_walkforward.js

   Questions it answers honestly:
   1) Is the H4/D1 edge stable across years, or carried by one lucky period?
   2) Does an SMC/ICT confluence filter (trend / OB / FVG / liquidity / zone)
      improve the shipped rule when applied at the entry bar with NO future data?
   3) Does a rolling walk-forward gate (only trade when the strategy's own past
      performance passes) survive out-of-sample?

   No parameters are fitted here. The rule is fixed, so "out of sample" means
   "later time", and every SMC read uses a window that ENDS on the signal bar.
   This is research only; it does not change the live app. */
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const { marketBars } = require(path.join(ROOT, 'session.js'));
const S = require(path.join(ROOT, 'strategy.js'));
const SMC = require(path.join(ROOT, 'smc.js'));
const JL = require(path.join(ROOT, 'journal_logic.js'));
const { candles: historyBars } = require(path.join(ROOT, 'history.js'));

const HIST = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/history/XAUUSD.json'), 'utf8'));
const OUT_DIR = path.join(ROOT, 'data/research');
const MIN_TRADES = S.STRAT.minTrades, MIN_PF = S.STRAT.minPF;

function load(tf) {
  const full = historyBars(HIST, tf).filter(c => [c.o, c.h, c.l, c.c].every(isFinite));
  return { full, bars: marketBars(full) };
}
function yearOf(t) { return new Date(t * 1000).getUTCFullYear(); }
function byYear(trades) {
  const m = new Map();
  for (const t of trades) { const y = yearOf(t.t); if (!m.has(y)) m.set(y, []); m.get(y).push(t); }
  return [...m.entries()].sort((a, b) => a[0] - b[0])
    .map(([y, ts]) => Object.assign({ year: y }, S.stratStats(ts)));
}
function r1(v) { return Math.round(v * 10) / 10; }

/* Seeded RNG so Monte Carlo is reproducible. */
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))));
  return sorted[i];
}
function monteCarlo(trades, iters) {
  iters = iters || 3000;
  const rs = trades.map(t => t.r);
  if (!rs.length) return null;
  const rnd = mulberry32(0xC0FFEE);
  const totals = [], pfs = [], dds = [];
  for (let k = 0; k < iters; k++) {
    let cum = 0, peak = 0, dd = 0, gw = 0, gl = 0;
    for (let j = 0; j < rs.length; j++) {
      const r = rs[Math.floor(rnd() * rs.length)];
      cum += r;
      if (r > 0) gw += r; else gl += -r;
      peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum);
    }
    totals.push(cum); dds.push(dd); pfs.push(gl ? gw / gl : (gw ? 99 : 0));
  }
  totals.sort((a, b) => a - b); dds.sort((a, b) => a - b); pfs.sort((a, b) => a - b);
  const pos = totals.filter(x => x > 0).length / totals.length;
  return {
    iters, p_profit: +(pos * 100).toFixed(1),
    median_r: +percentile(totals, 0.5).toFixed(2),
    p05_r: +percentile(totals, 0.05).toFixed(2),
    p95_r: +percentile(totals, 0.95).toFixed(2),
    median_pf: +percentile(pfs, 0.5).toFixed(2),
    p05_pf: +percentile(pfs, 0.05).toFixed(2),
    median_dd: +percentile(dds, 0.5).toFixed(2),
    p95_dd: +percentile(dds, 0.95).toFixed(2)
  };
}

/* ---------- SMC confluence filter (no lookahead: slice ends at signal bar i) ---------- */
function smcRead(cs, i, win) {
  const start = Math.max(0, i - win + 1);
  const slice = cs.slice(start, i + 1);
  if (slice.length < 30) return null;
  try { return SMC.analyze(slice); } catch (e) { return null; }
}
function components(side, a) {
  if (!a) return { trendOk: false, ob: false, fvg: false, sweep: false, zoneOk: false, zone: null };
  const trendOk = (side === 'BUY' && a.trend === 'up') || (side === 'SELL' && a.trend === 'down');
  const ob = (a.orderBlocks || []).some(o => (side === 'BUY' ? o.type === 'bull' : o.type === 'bear') && !o.mitigated);
  const fvg = (a.fvg || []).some(g => (side === 'BUY' ? g.type === 'bull' : g.type === 'bear') && !g.filled);
  const sweep = ((a.liquidity && a.liquidity.sweeps) || []).some(s => (side === 'BUY' ? s.type === 'low_sweep' : s.type === 'high_sweep'));
  const zone = a.premiumDiscount ? a.premiumDiscount.currentZone : null;
  const zoneOk = (side === 'BUY' && zone === 'discount') || (side === 'SELL' && zone === 'premium');
  return { trendOk, ob, fvg, sweep, zoneOk, zone };
}
function makeSmcFilter(variant, win, diag) {
  return function (cs, i, side) {
    const a = smcRead(cs, i, win);
    const c = components(side, a);
    let pass = false;
    if (variant === 'smc_trend') pass = c.trendOk;
    else if (variant === 'smc_trend_obfvg') pass = c.trendOk && (c.ob || c.fvg);
    else if (variant === 'smc_trend_any') pass = c.trendOk && (c.ob || c.fvg || c.sweep);
    else if (variant === 'smc_trend_zone') pass = c.trendOk && c.zoneOk;
    else if (variant === 'smc_strict') pass = c.trendOk && c.zoneOk && (c.ob || c.fvg);
    if (diag) diag.push({ t: cs[i].t, side, trend: a ? a.trend : null, zone: c.zone, ob: c.ob, fvg: c.fvg, sweep: c.sweep, pass });
    return pass;
  };
}

/* ---------- rolling walk-forward gate (past-only, expanding window) ---------- */
function makeWfGate(extra, diag) {
  return function (cs, i, side) {
    let gateOk = false, pf = null, n = 0;
    if (i > 80) {
      const slice = cs.slice(0, i + 1);
      const past = S.backtest(slice, null, undefined); // ATR from the slice itself
      const st = S.stratStats(past);
      n = st.trades; pf = st.profit_factor;
      gateOk = st.trades >= MIN_TRADES && st.profit_factor >= MIN_PF;
    }
    let smcOk = true, c = null;
    if (extra === 'smc') {
      const a = smcRead(cs, i, 200);
      c = components(side, a);
      smcOk = c.trendOk && (c.ob || c.fvg || c.sweep);
    }
    const pass = gateOk && smcOk;
    if (diag) diag.push({ t: cs[i].t, side, gateOk, gatePf: pf, gateTrades: n, smcOk, pass });
    return pass;
  };
}

function run(tf, profile, name, filter, diag) {
  const { full, bars } = load(tf);
  const atr = S.atrLookup(full, profile);
  const trades = S.backtest(bars, atr, profile, filter || undefined);
  const stats = S.stratStats(trades);
  return { tf, profile, name, bars: bars.length, full: full.length, trades, stats, diag: diag || null };
}

function line(tag, stats, keep) {
  return `  ${tag.padEnd(20)} trades ${String(stats.trades).padStart(4)}` +
    ` | PF ${String(stats.profit_factor).padStart(5)} | WR ${String(stats.win_rate).padStart(5)}%` +
    ` | R ${String(stats.total_r).padStart(7)} | DD ${String(stats.max_dd).padStart(6)}` +
    (keep !== undefined ? ` | keep ${String(keep).padStart(5)}%` : '');
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const configs = [
    { tf: 'H4', profile: 'fast' },
    { tf: 'H4', profile: 'swing' },
    { tf: 'D1', profile: 'swing' }
  ];
  const report = { generated_at: new Date().toISOString(), rule: S.STRAT, configs: [] };
  const lines = [];

  for (const cfg of configs) {
    const { full, bars } = load(cfg.tf);
    lines.push(`\n=== ${cfg.tf} · ${cfg.profile} · ${bars.length}/${full.length} session bars ===`);

    const base = run(cfg.tf, cfg.profile, 'baseline');
    const b = base.stats;
    lines.push(line('baseline', b));
    const baseYears = byYear(base.trades);
    lines.push('  years: ' + baseYears.map(y => `${y.year}:${y.trades}t PF${y.profit_factor} R${y.total_r}`).join('  '));
    const mc = monteCarlo(base.trades);
    lines.push(`  MC(${mc.iters}): P(profit) ${mc.p_profit}% | median R ${mc.median_r} (5% ${mc.p05_r}, 95% ${mc.p95_r}) | median PF ${mc.median_pf} (5% ${mc.p05_pf}) | median DD ${mc.median_dd} (95% ${mc.p95_dd})`);

    // half-split (temporal out-of-sample, since the rule has no fitted parameters)
    const half = Math.floor(base.trades.length / 2);
    const h1 = S.stratStats(base.trades.slice(0, half));
    const h2 = S.stratStats(base.trades.slice(half));
    lines.push(`  holdout: first-half PF ${h1.profit_factor} (${h1.trades}t) | second-half PF ${h2.profit_factor} (${h2.trades}t)`);

    // Consecutive slices with the app's own functions, so the report and the panel cannot
    // disagree about what a slice scored.
    const wfSegs = JL.wfSplit(base.trades, 3, {}, { minTrades: 10, minPF: MIN_PF });
    const wfV = JL.wfVerdict(wfSegs, { minTrades: 10 });
    lines.push(`  slices: ${wfSegs.map(s => `${s.n}t PF${s.pf}`).join(' · ')} → ${wfV.level} (${wfV.passed}/${wfV.total})`);

    const cfgOut = { tf: cfg.tf, profile: cfg.profile, bars: bars.length, baseline: { stats: b, years: baseYears, mc,
      holdout: { first: h1, second: h2 }, walkforward: { slices: wfSegs, verdict: wfV } }, variants: [] };

    const variants = [
      ['smc_trend', d => makeSmcFilter('smc_trend', 200, d)],
      ['smc_trend_obfvg', d => makeSmcFilter('smc_trend_obfvg', 200, d)],
      ['smc_trend_any', d => makeSmcFilter('smc_trend_any', 200, d)],
      ['smc_trend_zone', d => makeSmcFilter('smc_trend_zone', 200, d)],
      ['smc_strict', d => makeSmcFilter('smc_strict', 200, d)],
      ['wf_gate', d => makeWfGate(null, d)],
      ['wf_gate_smc', d => makeWfGate('smc', d)]
    ];
    for (const [vname, mk] of variants) {
      const diag = [];
      const r = run(cfg.tf, cfg.profile, vname, mk(diag), diag);
      const st = r.stats;
      const keep = diag.length ? Math.round((diag.filter(d => d.pass).length / diag.length) * 100) : null;
      lines.push(line(vname, st, keep));
      cfgOut.variants.push({ name: vname, stats: st, signals: diag.length, keep_pct: keep,
        delta_pf: +(st.profit_factor - b.profit_factor).toFixed(2),
        delta_r: +(st.total_r - b.total_r).toFixed(2),
        delta_dd: +(st.max_dd - b.max_dd).toFixed(2),
        years: byYear(r.trades) });
    }
    report.configs.push(cfgOut);
  }

  fs.writeFileSync(path.join(OUT_DIR, 'walkforward_smc.json'), JSON.stringify(report, null, 2));
  lines.push(`\nSaved: data/research/walkforward_smc.json`);
  console.log(lines.join('\n'));
}

main();
