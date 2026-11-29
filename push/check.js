#!/usr/bin/env node
/* Phone alert runner (runs in GitHub Actions every few minutes).
   Sends an ntfy push only when: the gold market is open, the saved history +
   live Binance candles still pass the backtest gate, and the newest closed bar
   carries a fresh BUY/SELL setup. Rules come from session.js and strategy.js. */
const fs = require('fs'), path = require('path');
const { sessionStateAt, marketBars } = require('../session.js');
const { strategySignal, gateVerdict, atrLookup, STRAT } = require('../strategy.js');

const ROOT = path.join(__dirname, '..');
const TF = (process.env.ALERT_TF || 'D1').toUpperCase();
const STEP = { H1: 3600, H4: 14400, D1: 86400 }[TF] || 86400;
const INTERVAL = { H1: '1h', H4: '4h', D1: '1d' }[TF] || '1d';
const STATE = path.join(__dirname, '.state.json');
const round = (n, d = 2) => Number(n).toFixed(d);

async function liveCandles() {
  const url = `https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=${INTERVAL}&limit=1000`;
  const r = await fetch(url, { headers: { 'User-Agent': 'market-ai-alert' } });
  if (!r.ok) throw new Error('binance HTTP ' + r.status);
  const rows = await r.json();
  if (!Array.isArray(rows)) throw new Error('binance: unexpected payload');
  return rows.map(k => ({ t: Math.floor(Number(k[0]) / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] }));
}

function historyCandles() {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/history/XAUUSD.json'), 'utf8'));
  return (d[TF] || []).map(a => ({ t: a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4] }));
}

// Saved history and live candles share the Binance grid and the same PAXG basis,
// so this is a plain merge of closed bars (the forming bar is excluded).
function mergeClosed(hist, live, nowMs) {
  const cut = Math.floor(nowMs / 1000 / STEP) * STEP;
  const byT = new Map();
  hist.forEach(c => { if (c.t < cut) byT.set(c.t, c); });
  live.forEach(c => {
    if (!isFinite(c.c)) return;
    const t = Math.floor(c.t / STEP) * STEP;
    if (t < cut) byT.set(t, { t, o: c.o, h: c.h, l: c.l, c: c.c });
  });
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

// Bars that opened while the gold market was shut never trade; ATR stays on the full
// series so the push carries the same stops and targets the app shows.
function evaluate(candles) {
  const bars = marketBars(candles), atr = atrLookup(candles);
  const gate = gateVerdict(bars, atr);
  const signal = gate.pass ? strategySignal(bars, atr) : null;
  return { gate, signal, bars: bars.length, fingerprint: signal ? `${TF}|${signal.bias}|${signal.t}` : null };
}

function buildMessage(signal, gate) {
  const long = signal.bias === 'BUY';
  const sl = long ? signal.close - STRAT.sl * signal.atr : signal.close + STRAT.sl * signal.atr;
  const tp = long ? signal.close + STRAT.tp * signal.atr : signal.close - STRAT.tp * signal.atr;
  return {
    title: `Market AI Pro — فرصة ${signal.bias} على الذهب`,
    message: `${TF} · ${long ? 'شراء' : 'بيع'} · مرجع ${round(signal.close)} · وقف ${round(sl)} · هدف ${round(tp)}\n` +
      `البوابة: PF ${gate.pf} · ${gate.trades} صفقة · ${gate.pass ? 'مقبولة ✅' : 'غير مقبولة ⛔'}\nRSI ${signal.rsi} · افتح التطبيق للتأكيد`,
    tags: [long ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'],
    priority: 4,
    click: process.env.APP_URL || 'https://ahmedyoussefrezq.github.io/market-ai-web/pro.html',
  };
}

async function publish(topic, signal, gate) {
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
  const r = await fetch(server + '/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ topic }, buildMessage(signal, gate))),
  });
  const txt = await r.text().catch(() => '');
  if (!r.ok) throw new Error(`ntfy HTTP ${r.status} ${txt.slice(0, 200)}`);
  return r.status;
}

function readState() { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return {}; } }
function writeState(s) { try { fs.writeFileSync(STATE, JSON.stringify(s, null, 2)); } catch (e) {} }

async function run() {
  const nowMs = process.env.FORCE_NOW ? Date.parse(process.env.FORCE_NOW) : Date.now();
  if (!sessionStateAt(nowMs)) {
    console.log(`closed: ${new Date(nowMs).toISOString()} — no alert while the market is shut`);
    return;
  }
  const candles = mergeClosed(historyCandles(), await liveCandles(), nowMs);
  if (candles.length < 100) { console.log(`not enough closed candles: ${candles.length}`); return; }

  const { gate, signal, fingerprint, bars } = evaluate(candles);
  console.log(`${TF}: ${bars}/${candles.length} session bars · gate PF ${gate.pf} / ${gate.trades} trades -> ${gate.pass ? 'pass' : 'fail'}`);
  if (!gate.pass) { console.log('gate failed — no alert'); return; }
  if (!signal) { console.log('no fresh setup on the newest closed bar — no alert'); return; }
  console.log(`setup ${fingerprint} · close ${round(signal.close)} · RSI ${signal.rsi}`);

  const state = readState();
  if (state.last === fingerprint) { console.log('already alerted for this bar — skipping'); return; }
  if (process.argv.includes('--dry') || !process.env.NTFY_TOPIC) {
    console.log('dry run / no NTFY_TOPIC — not sending');
    writeState({ ...state, last: fingerprint, at: new Date(nowMs).toISOString(), dry: true });
    return;
  }
  const status = await publish(process.env.NTFY_TOPIC.trim(), signal, gate);
  writeState({ last: fingerprint, at: new Date(nowMs).toISOString() });
  console.log(`sent via ntfy (HTTP ${status})`);
}

module.exports = { mergeClosed, evaluate, buildMessage, publish, historyCandles, liveCandles, run, TF, STEP };

if (require.main === module) {
  run().catch(e => { console.error('alert failed:', e && e.message); process.exit(1); });
}
