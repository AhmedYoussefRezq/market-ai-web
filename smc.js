/* Smart Money Concepts / ICT helpers — pure detection on a candle array.
   Exposes window.SMC (and module.exports). No dependencies. */
(function (root) {
  'use strict';
  function swings(cs, n) {
    n = n || 5;
    const highs = [], lows = [];
    for (let i = n; i < cs.length - n; i++) {
      let isH = true, isL = true;
      for (let j = i - n; j <= i + n; j++) {
        if (j === i) continue;
        if (cs[j].h >= cs[i].h) isH = false;
        if (cs[j].l <= cs[i].l) isL = false;
      }
      if (isH) highs.push({ i, t: cs[i].t, price: cs[i].h });
      if (isL) lows.push({ i, t: cs[i].t, price: cs[i].l });
    }
    return { highs, lows };
  }

  function marketStructure(cs) {
    const { highs, lows } = swings(cs, 5);
    const events = []; // {type:'BOS'|'CHoCH', side:'bull'|'bear', t, price, index}
    let trend = 'range'; // 'up' | 'down' | 'range'
    let lastHH = null, lastHL = null, lastLH = null, lastLL = null;
    // walk swings in time order
    const all = [];
    highs.forEach(h => all.push({ kind: 'H', ...h }));
    lows.forEach(l => all.push({ kind: 'L', ...l }));
    all.sort((a, b) => a.i - b.i);
    for (const s of all) {
      if (s.kind === 'H') {
        if (lastHH === null || s.price > lastHH.price) { lastHH = s; }
        else { lastLH = s; }
      } else {
        if (lastLL === null || s.price < lastLL.price) { lastLL = s; }
        else { lastHL = s; }
      }
      // trend classification
      if (lastHH && lastHL && lastHH.price > (lastLH ? lastLH.price : -Infinity) && lastHL.price > (lastLL ? lastLL.price : -Infinity)) trend = 'up';
      else if (lastLH && lastLL && lastLH.price < (lastHH ? lastHH.price : Infinity) && lastLL.price < (lastHL ? lastHL.price : Infinity)) trend = 'down';
    }
    // BOS / CHoCH from the last few closes
    const lastSwingHigh = highs.length ? highs[highs.length - 1] : null;
    const lastSwingLow = lows.length ? lows[lows.length - 1] : null;
    const lastClose = cs[cs.length - 1].c;
    if (lastSwingHigh && lastClose > lastSwingHigh.price) {
      events.push({ type: trend === 'down' ? 'CHoCH' : 'BOS', side: 'bull', t: cs[cs.length-1].t, price: lastSwingHigh.price, index: cs.length - 1 });
    }
    if (lastSwingLow && lastClose < lastSwingLow.price) {
      events.push({ type: trend === 'up' ? 'CHoCH' : 'BOS', side: 'bear', t: cs[cs.length-1].t, price: lastSwingLow.price, index: cs.length - 1 });
    }
    return { trend, lastSwingHigh, lastSwingLow, lastHH, lastHL, lastLH, lastLL, events };
  }

  function orderBlocks(cs) {
    const obs = [];
    // a strong impulse = a candle whose body is > 1.5x avg body
    const bodies = cs.map(c => Math.abs(c.c - c.o));
    const avgBody = bodies.reduce((a, b) => a + b, 0) / bodies.length;
    for (let i = 2; i < cs.length - 1; i++) {
      const impulse = Math.abs(cs[i].c - cs[i].o);
      if (impulse < 1.5 * avgBody) continue;
      const bull = cs[i].c > cs[i].o;
      // last opposite candle before impulse
      let j = i - 1;
      while (j >= 0 && ((bull && cs[j].c > cs[j].o) || (!bull && cs[j].c < cs[j].o))) j--;
      if (j < 0) continue;
      const ob = bull
        ? { type: 'bull', top: cs[j].h, bottom: cs[j].l, t: cs[j].t, index: j, mitigated: cs[cs.length-1].l < cs[j].l }
        : { type: 'bear', top: cs[j].h, bottom: cs[j].l, t: cs[j].t, index: j, mitigated: cs[cs.length-1].h > cs[j].h };
      // keep only recent (last 5)
      obs.push(ob);
    }
    // dedupe by (type,t,top,bottom)
    const seen=new Set();
    const uniq=[];
    for(const o of obs){const k=o.type+'|'+o.t+'|'+o.top+'|'+o.bottom;if(seen.has(k))continue;seen.add(k);uniq.push(o);}
    return uniq.slice(-6);
  }

  function fairValueGaps(cs) {
    const gaps = [];
    for (let i = 2; i < cs.length; i++) {
      // bullish FVG: cs[i-2].h < cs[i].l
      if (cs[i - 2].h < cs[i].l) {
        gaps.push({ type: 'bull', top: cs[i].l, bottom: cs[i - 2].h, t: cs[i].t, index: i,
          filled: cs[cs.length - 1].l <= cs[i - 2].h });
      }
      // bearish FVG: cs[i-2].l > cs[i].h
      if (cs[i - 2].l > cs[i].h) {
        gaps.push({ type: 'bear', top: cs[i - 2].l, bottom: cs[i].h, t: cs[i].t, index: i,
          filled: cs[cs.length - 1].h >= cs[i - 2].l });
      }
    }
    return gaps.slice(-8);
  }

  function liquidity(cs, tol) {
    tol = tol || 0.001;
    const eqH = [], eqL = [], sweeps = [];
    const highs = [], lows = [];
    for (let i = 2; i < cs.length - 2; i++) {
      if (cs[i].h >= cs[i-1].h && cs[i].h >= cs[i-2].h && cs[i].h >= cs[i+1].h && cs[i].h >= cs[i+2].h) highs.push({ i, price: cs[i].h, t: cs[i].t });
      if (cs[i].l <= cs[i-1].l && cs[i].l <= cs[i-2].l && cs[i].l <= cs[i+1].l && cs[i].l <= cs[i+2].l) lows.push({ i, price: cs[i].l, t: cs[i].t });
    }
    // equal highs
    for (let a = 0; a < highs.length; a++)
      for (let b = a + 1; b < highs.length; b++)
        if (Math.abs(highs[a].price - highs[b].price) / highs[a].price < tol)
          eqH.push({ level: (highs[a].price + highs[b].price) / 2, indices: [highs[a].i, highs[b].i] });
    for (let a = 0; a < lows.length; a++)
      for (let b = a + 1; b < lows.length; b++)
        if (Math.abs(lows[a].price - lows[b].price) / lows[a].price < tol)
          eqL.push({ level: (lows[a].price + lows[b].price) / 2, indices: [lows[a].i, lows[b].i] });
    // sweeps: last candle wicks beyond an equal level then closes back
    const last = cs[cs.length - 1];
    eqH.forEach(eh => { if (last.h > eh.level && last.c < eh.level) sweeps.push({ type: 'high_sweep', level: eh.level }); });
    eqL.forEach(el => { if (last.l < el.level && last.c > el.level) sweeps.push({ type: 'low_sweep', level: el.level }); });
    return { equalHighs: eqH.slice(-5), equalLows: eqL.slice(-5), sweeps };
  }

  function premiumDiscount(cs) {
    const { highs, lows } = swings(cs, 5);
    if (!highs.length || !lows.length) return null;
    const lastHigh = highs[highs.length - 1].price;
    const lastLow = lows[lows.length - 1].price;
    const range = lastHigh - lastLow;
    const eq = lastLow + range * 0.5;
    const price = cs[cs.length - 1].c;
    const zone = price > eq + range * 0.25 ? 'premium' : price < eq - range * 0.25 ? 'discount' : 'equilibrium';
    return { lastHigh, lastLow, range, equilibrium: eq, currentZone: zone, price };
  }

  function killZone() {
    const h = new Date().getUTCHours();
    if (h >= 7 && h < 10) return 'London';
    if (h >= 12 && h < 15) return 'New York';
    if (h >= 0 && h < 3) return 'Asia';
    return 'Off-hours';
  }

  function analyze(cs) {
    if (!cs || cs.length < 30) return null;
    const ms = marketStructure(cs);
    const obs = orderBlocks(cs);
    const gaps = fairValueGaps(cs);
    const liq = liquidity(cs);
    const pd = premiumDiscount(cs);
    return {
      trend: ms.trend,
      lastSwingHigh: ms.lastSwingHigh ? ms.lastSwingHigh.price : null,
      lastSwingLow: ms.lastSwingLow ? ms.lastSwingLow.price : null,
      bos: ms.events,
      orderBlocks: obs.map(o => ({ type: o.type, top: +o.top.toFixed(2), bottom: +o.bottom.toFixed(2), t: o.t, mitigated: o.mitigated })),
      fvg: gaps.map(g => ({ type: g.type, top: +g.top.toFixed(2), bottom: +g.bottom.toFixed(2), filled: g.filled })),
      liquidity: { equalHighs: liq.equalHighs.map(e => +e.level.toFixed(2)), equalLows: liq.equalLows.map(e => +e.level.toFixed(2)), sweeps: liq.sweeps },
      premiumDiscount: pd,
      killZone: killZone(),
      price: cs[cs.length - 1].c
    };
  }

  const api = { swings, marketStructure, orderBlocks, fairValueGaps, liquidity, premiumDiscount, killZone, analyze };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SMC = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
