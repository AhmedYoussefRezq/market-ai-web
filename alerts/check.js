#!/usr/bin/env node
/* Telegram alert runner — cloud-only, gold only, analysis only.
   Runs from GitHub Actions every 5 minutes. It sends a message only when:
   - the gold market is open;
   - the newest closed bar is a real market bar (no weekend carry-over);
   - that bar closed recently;
   - the frame's studied profile passes the backtest gate;
   - the rule gives a fresh BUY/SELL on that bar.
   Levels come from the same closed bars the app trades; when a live dealer quote
   is available they are shifted onto the broker basis (Swissquote XAU/USD).
   Dedupe state stops the same bar alerting twice. No orders, ever. */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { candles: historyCandles } = require(path.join(ROOT, 'history.js'));
const { marketBars, sessionStateAt } = require(path.join(ROOT, 'session.js'));
const S = require(path.join(ROOT, 'strategy.js'));
const SMC = require(path.join(ROOT, 'smc.js'));

const STATE_FILE = path.join(__dirname, '.state.json');
const HISTORY_FILE = path.join(ROOT, 'data/history/XAUUSD.json');
const APP_URL = 'https://ahmedyoussefrezq.github.io/market-ai-web/pro.html';
const MAX_BASIS_PCT = 2;
const FRAMES = [
  { tf: 'H4', iv: '4h', kraken: '240', step: 14400, profile: 'fast', maxAge: 90 },
  { tf: 'D1', iv: '1d', kraken: '1440', step: 86400, profile: 'swing', maxAge: 240 }
];

function log(...a) { console.log(new Date().toISOString(), ...a); }
function iso(sec) { return new Date(sec * 1000).toISOString(); }

/* ---------- candle plumbing (same rules as pro.js) ---------- */
function closedOnly(cs, step, nowSec) {
  if (!step || !cs || cs.length < 2) return cs || [];
  const cut = Math.floor(nowSec / step) * step;
  const out = cs.filter(c => c.t < cut);
  return out.length >= 2 ? out : cs.slice(0, -1);
}
function snapTime(cs, step) {
  if (!step || !cs) return cs || [];
  return cs.map(c => { const t = Math.floor(c.t / step) * step; return t === c.t ? c : { ...c, t }; });
}
function mergeSeries(hist, live) {
  if (!hist || !hist.length) return live || [];
  if (!live || !live.length) return hist;
  const byT = new Map(hist.map(c => [c.t, c.c]));
  const ratios = [];
  live.forEach(c => { const h = byT.get(c.t); if (h && c.c) ratios.push(h / c.c); });
  let factor = 1;
  if (ratios.length >= 5) { ratios.sort((a, b) => a - b); factor = ratios[Math.floor(ratios.length / 2)]; }
  factor = +factor.toFixed(4);
  const scaled = factor === 1 ? live : live.map(c => ({ ...c, o: c.o * factor, h: c.h * factor, l: c.l * factor, c: c.c * factor }));
  const map = new Map();
  hist.forEach(c => map.set(c.t, c));
  scaled.forEach(c => map.set(c.t, c));
  return [...map.values()].sort((a, b) => a.t - b.t);
}
function evaluateFrame(frame, hist, live, nowSec) {
  const h = closedOnly(snapTime(hist || [], frame.step), frame.step, nowSec);
  const l = closedOnly(snapTime(live || [], frame.step), frame.step, nowSec);
  return evaluateSeries(frame, mergeSeries(h, l), nowSec);
}
function smcAligned(side, a) {
  if (!a || !side) return false;
  const trendOk = (side === 'BUY' && a.trend === 'up') || (side === 'SELL' && a.trend === 'down');
  if (!trendOk) return false;
  const ob = (a.orderBlocks || []).some(o => (side === 'BUY' ? o.type === 'bull' : o.type === 'bear') && !o.mitigated);
  const fvg = (a.fvg || []).some(g => (side === 'BUY' ? g.type === 'bull' : g.type === 'bear') && !g.filled);
  const sweep = ((a.liquidity && a.liquidity.sweeps) || []).some(s => (side === 'BUY' ? s.type === 'low_sweep' : s.type === 'high_sweep'));
  return ob || fvg || sweep;
}
function evaluateSeries(frame, cs, nowSec) {
  if (!cs || cs.length < 120) return { error: 'شموع قليلة (' + (cs ? cs.length : 0) + ')' };
  const bars = marketBars(cs);
  if (bars.length < 100) return { error: 'شموع سوق قليلة (' + bars.length + ')' };
  const last = bars[bars.length - 1], rawLast = cs[cs.length - 1];
  const atrMap = S.atrLookup(cs, frame.profile);
  const gate = S.gateVerdict(bars, atrMap, frame.profile);
  const plan = S.strategyPlan(bars, atrMap, frame.profile);
  // A bar is only fresh after it CLOSES: last.t is its open time, so measure from
  // last.t + step. Otherwise every H4 bar would look 4 hours old the moment it closes.
  const ageMin = Math.round((nowSec - (last.t + frame.step)) / 60);
  let smc = null;
  try { const a = SMC.analyze(cs); smc = { trend: a.trend, aligned: smcAligned(plan && plan.bias, a) }; } catch (e) {}
  const reasons = [];
  if (last.t !== rawLast.t) reasons.push('آخر شمعة مقفولة مش شمعة سوق');
  if (ageMin > frame.maxAge) reasons.push('الشمعة قديمة (' + ageMin + ' د)');
  if (!gate.pass) reasons.push('البوابة مرفوضة (PF ' + gate.pf + ' · ' + gate.trades + ' صفقة)');
  if (!plan) reasons.push('مفيش خطة');
  else if (plan.bias !== 'BUY' && plan.bias !== 'SELL') reasons.push('مفيش كروس جديد');
  return { cs, bars, last, rawLast, gate, plan, ageMin, smc, ok: reasons.length === 0, reasons };
}

/* ---------- data sources ---------- */
async function fetchJSON(url, opts, ms) {
  const o = Object.assign({}, opts || {});
  o.signal = AbortSignal.timeout(ms || 15000);
  o.headers = Object.assign({ 'User-Agent': 'market-ai-web-alerts' }, o.headers || {});
  const r = await fetch(url, o);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function binanceKlines(base, iv) {
  const rows = await fetchJSON(base + '/api/v3/klines?symbol=PAXGUSDT&interval=' + iv + '&limit=500');
  if (!Array.isArray(rows) || !rows.length) throw new Error('empty klines');
  return rows.map(r => ({ t: Math.floor(Number(r[0]) / 1000), o: +r[1], h: +r[2], l: +r[3], c: +r[4] }))
    .filter(c => isFinite(c.c) && isFinite(c.o) && isFinite(c.h) && isFinite(c.l) && c.h >= c.l);
}
async function krakenKlines(iv) {
  const d = await fetchJSON('https://api.kraken.com/0/public/OHLC?pair=PAXGUSD&interval=' + iv);
  if (!d || (d.error && d.error.length)) throw new Error('kraken ' + ((d.error || []).join(',')));
  const key = Object.keys(d.result || {}).find(k => k !== 'last');
  const rows = (d.result && d.result[key]) || [];
  if (!rows.length) throw new Error('empty kraken');
  return rows.map(r => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4] }))
    .filter(c => isFinite(c.c) && isFinite(c.o) && isFinite(c.h) && isFinite(c.l) && c.h >= c.l);
}
async function fetchLive(frame) {
  const tries = [
    ['binance-vision', () => binanceKlines('https://data-api.binance.vision', frame.iv)],
    ['binance', () => binanceKlines('https://api.binance.com', frame.iv)],
    ['kraken', () => krakenKlines(frame.kraken)]
  ];
  const errs = [];
  for (const [name, fn] of tries) {
    try {
      const cs = await fn();
      if (cs.length >= 100) return { candles: cs, source: name };
      errs.push(name + ': short');
    } catch (e) { errs.push(name + ': ' + e.message); }
  }
  throw new Error(errs.join(' | '));
}
// A real dealer quote, not an index. Swissquote's public feed is live bid/ask and
// reachable from CI; gold-api is only a last-resort fallback (it can drift).
async function fetchSpot() {
  try {
    const d = await fetchJSON('https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD',
      { headers: { Accept: 'application/json' } }, 12000);
    const row = Array.isArray(d) ? d[0] : null;
    const sp = row && row.spreadProfilePrices && row.spreadProfilePrices[0];
    if (sp) {
      const bid = +sp.bid, ask = +sp.ask;
      if (isFinite(bid) && isFinite(ask) && bid > 0 && ask > bid)
        return { price: +((bid + ask) / 2).toFixed(2), bid: +bid.toFixed(2), ask: +ask.toFixed(2), source: 'Swissquote' };
    }
  } catch (e) { log('swissquote failed:', e.message); }
  try {
    const d = await fetchJSON('https://api.gold-api.com/price/XAU', null, 10000);
    const p = +d.price;
    if (isFinite(p) && p > 0) return { price: +p.toFixed(2), source: 'gold-api' };
  } catch (e) { log('gold-api failed:', e.message); }
  return null;
}

/* ---------- message ---------- */
function cairo(sec) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(sec * 1000));
}
function num(v) { return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function buildMessage(frame, r, bf, basis) {
  const p = r.plan, dir = p.bias === 'BUY' ? 'شراء 🟢' : 'بيع 🔴';
  const lv = v => num(v * bf);
  return [
    '🥇 XAUUSD · ' + frame.tf + ' — ' + dir,
    'دخول: ' + lv(p.entry),
    'وقف: ' + lv(p.stop),
    'هدف: ' + num(p.targets[0] * bf),
    'R:R ' + p.rr,
    '',
    'البوابة: PF ' + r.gate.pf + ' · ' + r.gate.trades + ' صفقة',
    'SMC: ' + (r.smc && r.smc.aligned ? 'متوافق' : 'غير متوافق') + (r.smc && r.smc.trend ? ' (' + r.smc.trend + ')' : ''),
    'الشمعة: ' + cairo(p.bar) + ' القاهرة',
    basis == null
      ? 'المستويات على PAXG — سعر البروكر مش متاح، افتح التطبيق للتأكيد.'
      : 'المستويات على سعر البروكر (فرق PAXG ' + basis + '%).',
    '',
    'تحليل فقط — راجع السعر قبل التنفيذ.',
    APP_URL
  ].join('\n');
}
async function sendTelegram(token, chatId, text) {
  const base = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';
  const r = await fetch(base + '/bot' + token + '/sendMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15000)
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.ok) throw new Error('telegram HTTP ' + r.status + ' ' + (d.description || ''));
  return d.result;
}

/* ---------- dedupe state ---------- */
function loadState() {
  try { const o = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); return o && typeof o === 'object' ? o : {}; }
  catch (e) { return {}; }
}
function saveState(st) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 1));
    return true;
  } catch (e) { log('state save failed:', e.message); return false; }
}
function pruneState(st, now) {
  const cut = now - 60 * 86400000;
  Object.keys(st.sent || {}).forEach(k => { if (!(st.sent[k] > cut)) delete st.sent[k]; });
}

/* ---------- main ---------- */
async function main() {
  const now = Date.now(), nowSec = Math.floor(now / 1000);
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chat = (process.env.TELEGRAM_CHAT_ID || '').trim();
  const test = /^(1|true)$/i.test(process.env.TELEGRAM_TEST || '');
  const dry = process.env.DRY_RUN === '1';

  if (test) {
    if (!token || !chat) { log('⚠️ secrets missing — add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID first'); process.exitCode = 1; return; }
    await sendTelegram(token, chat, '✅ تجربة تنبيه الذهب — القناة شغالة.\n' +
      'الإشارات هتيجي هنا لما H4 أو D1 يعدّي البوابة.\n' + APP_URL);
    log('test message sent');
    return;
  }

  if (!dry && (!token || !chat)) { log('Telegram secrets are not set — skipping quietly.'); return; }
  if (dry) log('DRY RUN — nothing will be sent');
  if (!sessionStateAt(now)) { log('السوق مقفول — مفيش فحص.'); return; }

  let file;
  try { file = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); }
  catch (e) { log('history file unreadable:', e.message); return; }

  const spot = await fetchSpot();
  if (!spot) log('spot unavailable — levels will be quoted on PAXG only');

  const state = loadState();
  state.sent = state.sent || {};
  let sent = 0, changed = false;

  for (const frame of FRAMES) {
    let hist = [];
    try { hist = historyCandles(file, frame.tf); } catch (e) { log(frame.tf, 'history decode failed:', e.message); continue; }
    if (hist.length < 120) { log(frame.tf, 'history too short:', hist.length); continue; }
    let live = null, src = null;
    try { const got = await fetchLive(frame); live = got.candles; src = got.source; }
    catch (e) { log(frame.tf, 'live fetch failed:', e.message); continue; }

    const r = evaluateFrame(frame, hist, live, nowSec);
    if (r.error) { log(frame.tf, 'skip:', r.error); continue; }
    log(frame.tf, 'bars', r.cs.length, 'last', iso(r.last.t), src,
      'gate', r.gate.pass ? 'pass' : 'fail', 'PF', r.gate.pf,
      'plan', r.plan ? r.plan.bias : '-', 'age', r.ageMin + 'm');
    if (!r.ok) { log(frame.tf, 'no alert:', r.reasons.join(' · ')); continue; }

    const key = frame.tf + '|' + r.plan.bias + '|' + r.plan.bar;
    if (state.sent[key]) { log(frame.tf, 'already alerted for bar', iso(r.plan.bar)); continue; }

    let bf = 1, basis = null;
    if (spot && isFinite(spot.price) && r.rawLast.c > 0) {
      const f = spot.price / r.rawLast.c;
      if (isFinite(f) && f > 0.9 && f < 1.1) { bf = f; basis = +((f - 1) * 100).toFixed(3); }
    }
    if (basis != null && Math.abs(basis) > MAX_BASIS_PCT) { log(frame.tf, 'basis ' + basis + '% too far — no alert'); continue; }

    const text = buildMessage(frame, r, bf, basis);
    if (dry) { console.log('--- DRY ---\n' + text + '\n----------'); }
    else await sendTelegram(token, chat, text);
    state.sent[key] = now; changed = true; sent++;
    log(frame.tf, 'alert', r.plan.bias, 'entry', r.plan.entry, 'bf', bf, 'spot', spot ? spot.source : 'none');
  }

  pruneState(state, now);
  if (changed) {
    saveState(state);
    if (process.env.GITHUB_OUTPUT) {
      try { fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=true\n'); } catch (e) {}
    }
  }
  log('done · alerts', sent);
}

module.exports = { FRAMES, closedOnly, snapTime, mergeSeries, evaluateFrame, evaluateSeries,
  buildMessage, sendTelegram, fetchSpot, fetchLive, main };

if (require.main === module) main().catch(e => { console.error('fatal:', e && (e.stack || e.message)); process.exit(1); });
