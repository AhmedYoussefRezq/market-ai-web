/* Rule-based strategy, backtest and quality gate — single source of truth for
   app.js and pro.js. */
(function (root) {
  var STRAT = { fast: 20, slow: 50, rsi: 14, atr: 14, sl: 2, tp: 4, cost: 0.00005, minTrades: 20, minPF: 1.2 };

  /* Two studied versions of the same rule. `swing` is the shipped default and is the
     profile every number in scripts/verify_strategy.js was pinned with, so it must not
     move. `fast` was chosen from the saved history, not from taste: on H4 it is the most
     stable variant (PF 1.42, quarters 1.32/1.50/1.56/1.33, every year above 1.0) and it
     holds ~5.5 H4 bars (~22h) instead of ~5 days, which is the short-term trade the app
     previously could not offer. A profile is a complete rule, so a trade level is always
     quotable: the entry, stop and target belong to the same backtest that judged them. */
  var PROFILES = {
    swing: { key: 'swing', label: 'سوينج', fast: 20, slow: 50, rsi: 14, atr: 14, sl: 2, tp: 4 },
    fast: { key: 'fast', label: 'قصير المدى', fast: 13, slow: 34, rsi: 14, atr: 14, sl: 2.5, tp: 3.75 }
  };
  function profileOf(p) {
    if (!p) return STRAT;
    return typeof p === 'string' ? (PROFILES[p] || STRAT) : p;
  }

  function stratSeries(cs, profile) {
    const P = profileOf(profile);
    const n = cs.length;
    const emaF = new Array(n).fill(null), emaS = new Array(n).fill(null),
      rsiA = new Array(n).fill(null), atrA = new Array(n).fill(null);
    if (!n) return { emaF, emaS, rsiA, atrA };
    let ef = cs[0].c, es = cs[0].c;
    const kf = 2 / (P.fast + 1), ks = 2 / (P.slow + 1);
    for (let i = 0; i < n; i++) {
      if (i) { ef = cs[i].c * kf + ef * (1 - kf); es = cs[i].c * ks + es * (1 - ks); }
      emaF[i] = ef; emaS[i] = es;
    }
    const p = P.rsi;
    if (n > p) {
      let g = 0, l = 0;
      for (let i = 1; i <= p; i++) { const d = cs[i].c - cs[i - 1].c; g += Math.max(d, 0); l += Math.max(-d, 0); }
      g /= p; l /= p; rsiA[p] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
      for (let i = p + 1; i < n; i++) {
        const d = cs[i].c - cs[i - 1].c;
        g = (g * (p - 1) + Math.max(d, 0)) / p; l = (l * (p - 1) + Math.max(-d, 0)) / p;
        rsiA[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
      }
    }
    const ap = P.atr;
    if (n > ap) {
      const tr = i => Math.max(cs[i].h - cs[i].l, Math.abs(cs[i].h - cs[i - 1].c), Math.abs(cs[i].l - cs[i - 1].c));
      let sum = 0; for (let i = 1; i <= ap; i++) sum += tr(i);
      atrA[ap] = sum / ap;
      for (let i = ap + 1; i < n; i++) atrA[i] = (atrA[i - 1] * (ap - 1) + tr(i)) / ap;
    }
    return { emaF, emaS, rsiA, atrA };
  }

  // ATR keyed by bar open time: a session-filtered series can still size its stops
  // from the unsplit volatility, so closed-market gaps never widen them.
  function atrLookup(cs, profile) {
    const map = new Map();
    if (!cs || !cs.length) return map;
    const { atrA } = stratSeries(cs, profile);
    for (let i = 0; i < cs.length; i++) if (atrA[i]) map.set(cs[i].t, atrA[i]);
    return map;
  }

  function backtest(cs, atrMap, profile, filter) {
    const P = profileOf(profile);
    const n = cs.length, { emaF, emaS, rsiA, atrA } = stratSeries(cs, P);
    const atrAt = i => (atrMap ? atrMap.get(cs[i].t) : atrA[i]);
    const trades = []; let pos = null;
    const cost = p => p * STRAT.cost;
    function close(i, exit, reason) {
      const risk = pos.side === 'BUY' ? pos.entry - pos.sl : pos.sl - pos.entry;
      const r = pos.side === 'BUY' ? (exit - pos.entry) / risk : (pos.entry - exit) / risk;
      trades.push({ side: pos.side, entry: +pos.entry.toFixed(4), exit: +exit.toFixed(4),
        sl: +pos.sl.toFixed(4), tp: +pos.tp.toFixed(4), r: +r.toFixed(3),
        bars: i - pos.i, reason, t: cs[pos.i].t });
      pos = null;
    }
    for (let i = P.slow + 2; i < n - 1; i++) {
      if (pos && i >= pos.i) {
        const b = cs[i], long = pos.side === 'BUY';
        const hitSL = long ? b.l <= pos.sl : b.h >= pos.sl;
        const hitTP = long ? b.h >= pos.tp : b.l <= pos.tp;
        if (hitSL || hitTP) {
          let exit = hitSL ? pos.sl : pos.tp;
          if (hitSL && (long ? b.o < pos.sl : b.o > pos.sl)) exit = b.o;
          close(i, exit, hitSL ? 'SL' : 'TP');
        } else {
          const fade = long ? (rsiA[i - 1] >= 50 && rsiA[i] < 50) : (rsiA[i - 1] <= 50 && rsiA[i] > 50);
          const flip = long ? emaF[i] < emaS[i] : emaF[i] > emaS[i];
          if (fade || flip) close(i, b.c, fade ? 'RSI' : 'EMA');
        }
      }
      const atr = atrAt(i);
      if (!pos && rsiA[i - 1] !== null && rsiA[i] !== null && atr) {
        const up = rsiA[i - 1] <= 50 && rsiA[i] > 50, dn = rsiA[i - 1] >= 50 && rsiA[i] < 50;
        const next = cs[i + 1];
        if (up && emaF[i] > emaS[i] && (!filter || filter(cs, i, 'BUY'))) {
          const entry = next.o + cost(next.o);
          pos = { side: 'BUY', i: i + 1, entry, sl: entry - P.sl * atr, tp: entry + P.tp * atr };
        } else if (dn && emaF[i] < emaS[i] && (!filter || filter(cs, i, 'SELL'))) {
          const entry = next.o - cost(next.o);
          pos = { side: 'SELL', i: i + 1, entry, sl: entry + P.sl * atr, tp: entry - P.tp * atr };
        }
      }
    }
    if (pos) close(n - 1, cs[n - 1].c, 'END');
    return trades;
  }

  function stratStats(trades) {
    const n = trades.length;
    const wins = trades.filter(t => t.r > 0), losses = trades.filter(t => t.r <= 0);
    const gw = wins.reduce((a, t) => a + t.r, 0), gl = Math.abs(losses.reduce((a, t) => a + t.r, 0));
    let cum = 0, peak = 0, dd = 0; const curve = [0];
    trades.forEach(t => { cum += t.r; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum); curve.push(+cum.toFixed(3)); });
    return { trades: n, wins: wins.length, losses: losses.length,
      win_rate: n ? +(wins.length / n * 100).toFixed(1) : 0,
      total_r: +cum.toFixed(2), avg_r: n ? +(cum / n).toFixed(2) : 0,
      profit_factor: gl ? +(gw / gl).toFixed(2) : (gw ? 99 : 0),
      max_dd: +dd.toFixed(2),
      best: n ? +Math.max(...trades.map(t => t.r)).toFixed(2) : 0,
      worst: n ? +Math.min(...trades.map(t => t.r)).toFixed(2) : 0,
      avg_bars: n ? +(trades.reduce((a, t) => a + t.bars, 0) / n).toFixed(1) : 0,
      curve };
  }

  // Reads the newest bar of an already-computed series, so callers that also need
  // the plan never run stratSeries twice on the same candles.
  function signalAt(cs, s, atr) {
    const i = cs.length - 1, A = atr === undefined ? s.atrA[i] : atr;
    if (i < 1 || s.rsiA[i - 1] === null || s.rsiA[i] === null || !A) return null;
    const up = s.rsiA[i - 1] <= 50 && s.rsiA[i] > 50, dn = s.rsiA[i - 1] >= 50 && s.rsiA[i] < 50;
    const base = { atr: A, t: cs[i].t, close: cs[i].c, rsi: +s.rsiA[i].toFixed(1) };
    if (up && s.emaF[i] > s.emaS[i]) return Object.assign({ bias: 'BUY' }, base);
    if (dn && s.emaF[i] < s.emaS[i]) return Object.assign({ bias: 'SELL' }, base);
    return null;
  }

  // The setup the strategy would have taken on the newest closed bar.
  function strategySignal(cs, atrMap, profile) {
    const P = profileOf(profile);
    if (!cs || cs.length < P.slow + 3) return null;
    const i = cs.length - 1;
    return signalAt(cs, stratSeries(cs, P), atrMap ? atrMap.get(cs[i].t) : undefined);
  }

  // Concrete plan for the newest closed bar: the same stop/target rules the
  // backtest trades (sl×ATR stop, tp×ATR target), or WAIT when there is no fresh cross.
  function strategyPlan(cs, atrMap, profile) {
    const P = profileOf(profile);
    if (!cs || cs.length < P.slow + 3) return null;
    const s = stratSeries(cs, P), i = cs.length - 1;
    const A = atrMap ? atrMap.get(cs[i].t) : s.atrA[i];
    if (s.rsiA[i - 1] === null || s.rsiA[i] === null || !A) return null;
    const r2 = v => +Number(v).toFixed(2);
    const base = { atr: r2(A), close: r2(cs[i].c), t: cs[i].t, bar: cs[i].t,
      rsi: +s.rsiA[i].toFixed(1), fast: r2(s.emaF[i]), slow: r2(s.emaS[i]),
      slP: P.sl, tpP: P.tp, profile: P.key || null };
    const sig = signalAt(cs, s, A);
    if (!sig) return Object.assign({ bias: 'WAIT', entry: null, stop: null, targets: null, rr: null }, base);
    const dir = sig.bias === 'BUY' ? 1 : -1, entry = cs[i].c;
    return Object.assign({ bias: sig.bias, entry: r2(entry),
      stop: r2(entry - dir * P.sl * A),
      targets: [r2(entry + dir * P.tp * A)],
      rr: +(P.tp / P.sl).toFixed(1) }, base);
  }

  // The close that makes the next Wilder RSI land exactly on 50. It turns "wait for
  // a cross" into a price a pending order can sit on: RSI=50 whenever the next move
  // equals (p-1)·(avgLoss - avgGain), so only one of the two directions is reachable.
  function rsiCrossLevels(cs, profile) {
    const P = profileOf(profile);
    if (!cs || cs.length < P.slow + 3) return null;
    const p = P.rsi, n = cs.length;
    let g = 0, l = 0;
    for (let i = 1; i <= p; i++) { const d = cs[i].c - cs[i - 1].c; g += Math.max(d, 0); l += Math.max(-d, 0); }
    g /= p; l /= p;
    for (let i = p + 1; i < n; i++) {
      const d = cs[i].c - cs[i - 1].c;
      g = (g * (p - 1) + Math.max(d, 0)) / p; l = (l * (p - 1) + Math.max(-d, 0)) / p;
    }
    const last = cs[n - 1].c, step = (p - 1) * (l - g);
    const r2 = v => +Number(v).toFixed(2);
    return { last: r2(last), step: r2(step), rsi: +(l === 0 ? 100 : 100 - 100 / (1 + g / l)).toFixed(1),
      up: step > 0 ? r2(last + step) : null, down: step < 0 ? r2(last + step) : null };
  }

  function gateMinTrades(tf){
    return ({M15:80,M30:60,H1:60,H4:40,D1:30})[tf] || STRAT.minTrades;
  }
  function gateVerdict(cs, atrMap, profile, opts) {
    opts = opts || {};
    const trades = backtest(cs, atrMap, profile);
    const stats = stratStats(trades);
    const minTrades = opts.minTrades || gateMinTrades(opts.tf);
    const maxDD = opts.maxDD == null ? 12 : opts.maxDD;
    const recentN = Math.max(20, Math.floor(trades.length * 0.3));
    const recent = stratStats(trades.slice(-recentN));
    const recentOk = recent.trades >= 15 && recent.profit_factor >= 1.05;
    const pass = stats.trades >= minTrades && stats.profit_factor >= STRAT.minPF && stats.max_dd <= maxDD && recentOk;
    return { pass, trades: stats.trades, pf: stats.profit_factor, bars: cs.length,
      minPF: STRAT.minPF, minTrades, maxDD, dd: stats.max_dd,
      recent: { trades: recent.trades, pf: recent.profit_factor, dd: recent.max_dd, ok: recentOk } };
  }

  var api = { STRAT, PROFILES, profileOf, stratSeries, atrLookup, backtest, stratStats, strategySignal,
    strategyPlan, rsiCrossLevels, gateVerdict };
  if (typeof module === 'object' && module.exports) module.exports = api;
  Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : self);
