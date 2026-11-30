#!/usr/bin/env node
/* Phone alert runner (runs in GitHub Actions every few minutes).
   Sends an ntfy push only when: the gold market is open, the saved history +
   live Binance candles still pass the backtest gate, and the newest closed bar
   carries a fresh BUY/SELL setup. Rules come from session.js and strategy.js. */
const fs = require('fs'), path = require('path');
const { sessionStateAt, marketBars } = require('../session.js');
const { strategySignal, gateVerdict, atrLookup, STRAT } = require('../strategy.js');
const { candles: historyBars } = require('../history.js');

const ROOT = path.join(__dirname, '..');
const TF = (process.env.ALERT_TF || 'D1').toUpperCase();
const STEP = { M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400 }[TF] || 86400;
const INTERVAL = { M15: '15m', M30: '30m', H1: '1h', H4: '4h', D1: '1d' }[TF] || '1d';
const STATE = path.join(__dirname, '.state.json');
const round = (n, d = 2) => Number(n).toFixed(d);

/* Binance answers HTTP 451 to GitHub's runners (US-hosted), which silently killed
   every alert. The same PAXG candles are served by Binance's public data mirror and
   by OKX, so the runner tries each in turn and logs which one answered. */
const OKX_BAR = { M15: '15m', M30: '30m', H1: '1H', H4: '4H', D1: '1D' };
const SOURCES = [
  {
    name: 'binance',
    url: () => `https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=${INTERVAL}&limit=1000`,
    parse: rows => Array.isArray(rows) ? rows.map(k => ({ t: Math.floor(Number(k[0]) / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] })) : null,
  },
  {
    name: 'binance-vision',
    url: () => `https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=${INTERVAL}&limit=1000`,
    parse: rows => Array.isArray(rows) ? rows.map(k => ({ t: Math.floor(Number(k[0]) / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] })) : null,
  },
  {
    name: 'okx',
    url: () => `https://www.okx.com/api/v5/market/candles?instId=PAXG-USDT&bar=${OKX_BAR[TF] || '1D'}&limit=300`,
    // OKX returns newest first: [ts, open, high, low, close, ...]
    parse: d => Array.isArray(d && d.data) ? d.data.slice().reverse().map(k => ({ t: Math.floor(Number(k[0]) / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] })) : null,
  },
];
async function liveCandles() {
  const failures = [];
  for (const src of SOURCES) {
    try {
      const r = await fetch(src.url(), { headers: { 'User-Agent': 'market-ai-alert' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const bars = src.parse(await r.json());
      if (!bars || bars.length < 60) throw new Error('thin payload');
      if (!bars.every(b => isFinite(b.c) && b.c > 0)) throw new Error('bad rows');
      console.log(`candles: ${src.name} (${bars.length} bars)`);
      return bars;
    } catch (e) {
      failures.push(`${src.name}: ${e && e.message}`);
    }
  }
  throw new Error('no candle source worked — ' + failures.join(' | '));
}

function historyCandles() {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/history/XAUUSD.json'), 'utf8'));
  return historyBars(d, TF);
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

/* The AI line that rides with the alert. It runs in the cloud (this workflow), so the
   verdict reaches the phone even when no page and no computer is open. A missing key,
   a timeout or a bad payload must never stop the alert itself. */
const AI_MODEL = process.env.AI_MODEL || 'llama-3.3-70b-versatile';
async function aiVerdict(signal, gate, candles) {
  const key = (process.env.GROQ_API_KEY || '').trim();
  if (!key) return null;
  const long = signal.bias === 'BUY';
  const last = candles.slice(-7).map(c => `${new Date(c.t * 1000).toISOString().slice(0, 10)} ${round(c.c)}`).join(' · ');
  const facts = {
    instrument: 'XAUUSD', timeframe: TF, setup: 'RSI cross 50 with EMA20/EMA50',
    side: signal.bias, entry: round(signal.close), rsi: signal.rsi,
    atr: round(signal.atr), stop_distance: round(STRAT.sl * signal.atr), target_distance: round(STRAT.tp * signal.atr),
    backtest: { pf: gate.pf, trades: gate.trades, bars: gate.bars },
    last_closes: last,
  };
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 20000) : null;
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: AI_MODEL, temperature: 0.2, max_tokens: 200,
        messages: [
          { role: 'system', content: 'أنت مساعد تحليل فني. جاوب بالعربي في سطرين كحد أقصى: رأيك في الصفقة (مع/ضد) وسبب واحد رقمي. ممنوع وعود ربح أو نصائح مالية عامة.' },
          { role: 'user', content: JSON.stringify(facts) },
        ],
      }),
      signal: ac ? ac.signal : undefined,
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    const text = ((d.choices || [])[0] || {}).message?.content || '';
    return text.trim().slice(0, 400) || null;
  } catch (e) {
    console.log('ai skipped: ' + (e && e.message));
    return null;
  } finally { if (timer) clearTimeout(timer); }
}

function buildMessage(signal, gate, aiText) {
  const long = signal.bias === 'BUY';
  const sl = long ? signal.close - STRAT.sl * signal.atr : signal.close + STRAT.sl * signal.atr;
  const tp = long ? signal.close + STRAT.tp * signal.atr : signal.close - STRAT.tp * signal.atr;
  return {
    title: `Market AI Pro — فرصة ${signal.bias} على الذهب`,
    message: `${TF} · ${long ? 'شراء' : 'بيع'} · مرجع ${round(signal.close)} · وقف ${round(sl)} · هدف ${round(tp)}\n` +
      `البوابة: PF ${gate.pf} · ${gate.trades} صفقة · ${gate.pass ? 'مقبولة ✅' : 'غير مقبولة ⛔'}\nRSI ${signal.rsi} · افتح التطبيق للتأكيد` +
      (aiText ? `\n🤖 ${aiText}` : ''),
    tags: [long ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend'],
    priority: 4,
    click: process.env.APP_URL || 'https://ahmedyoussefrezq.github.io/market-ai-web/pro.html',
  };
}

async function publish(topic, signal, gate, aiText) {
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
  const r = await fetch(server + '/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ topic }, buildMessage(signal, gate, aiText))),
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
  // The model reads the same facts the alert carries; if it is unavailable the plain
  // alert still goes out.
  const ai = await aiVerdict(signal, gate, candles);
  if (ai) console.log('ai verdict attached');
  const status = await publish(process.env.NTFY_TOPIC.trim(), signal, gate, ai);
  writeState({ last: fingerprint, at: new Date(nowMs).toISOString() });
  console.log(`sent via ntfy (HTTP ${status})`);
}

module.exports = { mergeClosed, evaluate, buildMessage, publish, aiVerdict, historyCandles, liveCandles, run, TF, STEP };

if (require.main === module) {
  run().catch(e => { console.error('alert failed:', e && e.message); process.exit(1); });
}
