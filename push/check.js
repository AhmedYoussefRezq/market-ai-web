#!/usr/bin/env node
/* Phone alert runner (runs in GitHub Actions every few minutes).
   Sends an ntfy push only when: the gold market is open, the saved history +
   live Binance candles still pass the backtest gate, and the newest closed bar
   carries a fresh BUY/SELL setup. Rules come from session.js and strategy.js. */
const fs = require('fs'), path = require('path');
const { sessionStateAt, marketBars } = require('../session.js');
const { strategySignal, strategyPlan, rsiCrossLevels, gateVerdict, atrLookup, STRAT } = require('../strategy.js');
const { candles: historyBars } = require('../history.js');

const ROOT = path.join(__dirname, '..');
const TF = (process.env.ALERT_TF || 'D1').toUpperCase();
// The pending order lives on H4 (the frame the plan card freezes); the signal alert
// keeps its own timeframe.
const ORDER_TF = (process.env.ORDER_TF || 'H4').toUpperCase();
const STEPS = { M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400 };
const INTERVALS = { M15: '15m', M30: '30m', H1: '1h', H4: '4h', D1: '1d' };
const STEP = STEPS[TF] || 86400;
const INTERVAL = INTERVALS[TF] || '1d';
const STATE = path.join(__dirname, '.state.json');
const round = (n, d = 2) => Number(n).toFixed(d);

/* Binance answers HTTP 451 to GitHub's runners (US-hosted), which silently killed
   every alert. The same PAXG candles are served by Binance's public data mirror and
   by OKX, so the runner tries each in turn and logs which one answered. */
const OKX_BAR = { M15: '15m', M30: '30m', H1: '1H', H4: '4H', D1: '1D' };
const barFor = tf => OKX_BAR[tf] || '1D';
const SOURCES = [
  {
    name: 'binance',
    url: tf => `https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=${INTERVALS[tf] || '1d'}&limit=1000`,
    parse: rows => Array.isArray(rows) ? rows.map(k => ({ t: Math.floor(Number(k[0]) / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] })) : null,
  },
  {
    name: 'binance-vision',
    url: tf => `https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=${INTERVALS[tf] || '1d'}&limit=1000`,
    parse: rows => Array.isArray(rows) ? rows.map(k => ({ t: Math.floor(Number(k[0]) / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] })) : null,
  },
  {
    name: 'okx',
    url: tf => `https://www.okx.com/api/v5/market/candles?instId=PAXG-USDT&bar=${barFor(tf)}&limit=300`,
    // OKX returns newest first: [ts, open, high, low, close, ...]
    parse: d => Array.isArray(d && d.data) ? d.data.slice().reverse().map(k => ({ t: Math.floor(Number(k[0]) / 1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] })) : null,
  },
];
async function liveCandles(tf = TF) {
  const failures = [];
  for (const src of SOURCES) {
    try {
      const r = await fetch(src.url(tf), { headers: { 'User-Agent': 'market-ai-alert' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const bars = src.parse(await r.json());
      if (!bars || bars.length < 60) throw new Error('thin payload');
      if (!bars.every(b => isFinite(b.c) && b.c > 0)) throw new Error('bad rows');
      console.log(`candles ${tf}: ${src.name} (${bars.length} bars)`);
      return bars;
    } catch (e) {
      failures.push(`${src.name}: ${e && e.message}`);
    }
  }
  throw new Error('no candle source worked — ' + failures.join(' | '));
}

function historyCandles(tf = TF) {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/history/XAUUSD.json'), 'utf8'));
  return historyBars(d, tf);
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
async function aiVerdict(signal, gate, candles, kind) {
  const key = (process.env.GROQ_API_KEY || '').trim();
  if (!key) return null;
  const long = signal.bias === 'BUY';
  const last = candles.slice(-7).map(c => `${new Date(c.t * 1000).toISOString().slice(0, 10)} ${round(c.c)}`).join(' · ');
  const facts = {
    instrument: 'XAUUSD', timeframe: TF, setup: 'RSI cross 50 with EMA20/EMA50',
    kind: kind || 'closed-bar signal',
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

/* ---------- pending order (the level the plan card freezes) ---------- */
// Same maths the page uses: the close that puts Wilder RSI on 50, on the trend's side,
// measured on the newest closed bar of the order timeframe.
function pendingOrder(candles, tf) {
  const bars = marketBars(candles), atrMap = atrLookup(candles);
  const plan = strategyPlan(bars, atrMap);
  if (!plan || plan.bias === 'BUY' || plan.bias === 'SELL') return null; // a real signal, not a pending order
  const cross = rsiCrossLevels(bars);
  if (!cross) return null;
  const long = plan.fast > plan.slow;
  const trigger = long ? cross.up : cross.down;
  if (trigger == null) return null;
  const A = plan.atr, dir = long ? 1 : -1;
  return { tf, side: long ? 'BUY' : 'SELL', long: !!long, atr: A, rsi: plan.rsi, bar: plan.t,
    raw: +trigger.toFixed(2), entry: +trigger.toFixed(2),
    stop: +(trigger - dir * STRAT.sl * A).toFixed(2),
    tp: +(trigger + dir * STRAT.tp * A).toFixed(2) };
}

// Dealer quote = the broker price the page shows. Used for the live price and for the
// PAXG→broker basis, so the alert level matches the number in the plan card.
const SPOT_FEEDS = ['FX_IDC:XAUUSD', 'OANDA:XAUUSD', 'FOREXCOM:XAUUSD', 'TVC:GOLD'];
async function dealerQuote() {
  if (process.env.PRICE_OVERRIDE) return { price: +process.env.PRICE_OVERRIDE, source: 'override' };
  try {
    const r = await fetch('https://scanner.tradingview.com/global/scan', {
      method: 'POST', headers: { 'Content-Type': 'text/plain', 'User-Agent': 'market-ai-alert' },
      body: JSON.stringify({ symbols: { tickers: SPOT_FEEDS, query: { types: [] } }, columns: ['close', 'bid', 'ask'] }),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json(), rows = {};
    (d.data || []).forEach(row => { rows[row.s] = row.d; });
    for (const tid of SPOT_FEEDS) {
      const row = rows[tid];
      if (!row) continue;
      const close = +row[0], bid = +row[1], ask = +row[2];
      const p = bid > 0 && ask > bid ? (bid + ask) / 2 : close;
      if (isFinite(p) && p > 0) return { price: p, source: tid };
    }
  } catch (e) { console.log('dealer quote failed: ' + (e && e.message)); }
  return null;
}

function buildOrderMessage(order, price, basisPct, aiText) {
  const side = order.side === 'BUY' ? 'شراء' : 'بيع';
  const parts = [
    `${order.tf} · ${side} عند ${round(order.entry)} · وقف ${round(order.stop)} · هدف ${round(order.tp)}`,
    `السعر الحالي ${round(price)}` + (basisPct ? ` · معايرة ${basisPct}%` : ''),
    'الرقم ده هو مستوى كارت خطة الصفقة (كروس RSI 50) — افتح التطبيق للتأكيد',
  ];
  if (aiText) parts.push('🤖 ' + aiText);
  return {
    title: `Market AI Pro — الأمر المعلّق اتلمس (${order.tf} ${side})`,
    message: parts.join(String.fromCharCode(10)),
    tags: ['alarm_clock'], priority: 4,
    click: process.env.APP_URL || 'https://ahmedyoussefrezq.github.io/market-ai-web/pro.html',
  };
}
async function publishRaw(topic, payload) {
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
  const r = await fetch(server + '/', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ topic }, payload)) });
  if (!r.ok) throw new Error(`ntfy HTTP ${r.status}`);
  return r.status;
}

// Fires once per frozen level: the same order never pings twice.
async function orderPath(nowMs) {
  const state = readState();
  const live = await liveCandles(ORDER_TF);
  const merged = mergeClosed(historyCandles(ORDER_TF), live, nowMs);
  if (merged.length < 100) { console.log(`order ${ORDER_TF}: not enough candles (${merged.length})`); return; }
  const order = pendingOrder(merged, ORDER_TF);
  if (!order) { console.log(`order ${ORDER_TF}: no pending order right now`); return; }

  const lastRaw = merged[merged.length - 1].c;
  const quote = await dealerQuote();
  const price = quote ? quote.price : lastRaw;
  // The level must not move between runs: like the card, it is frozen once per closed
  // bar and reused until that bar is replaced.
  const levelKey = `${ORDER_TF}|${order.bar}|${order.side}`;
  let frozen = state.orderLevel && state.orderLevel.key === levelKey ? state.orderLevel : null;
  if (!frozen) {
    // PRICE_OVERRIDE is a test hook, so it must not leak into the basis either.
    const bf = quote && !process.env.PRICE_OVERRIDE && lastRaw > 0 ? quote.price / lastRaw : 1;
    frozen = {
      key: levelKey,
      entry: +(order.raw * bf).toFixed(2),
      stop: +(order.stop * bf).toFixed(2),
      tp: +(order.tp * bf).toFixed(2),
      basisPct: bf === 1 ? null : +((bf - 1) * 100).toFixed(2),
      at: new Date(nowMs).toISOString(),
    };
    writeState(Object.assign({}, state, { orderLevel: frozen }));
    console.log(`order ${ORDER_TF}: level frozen at ${round(frozen.entry)}`);
  }
  order.entry = frozen.entry; order.stop = frozen.stop; order.tp = frozen.tp;
  const basisPct = frozen.basisPct;
  // A touch counts on the live quote or on the newest candle's wick, both on the
  // same basis as the frozen levels.
  const wb = frozen.basisPct ? 1 + frozen.basisPct / 100 : 1;
  const bar = merged[merged.length - 1];
  const wick = (order.long ? bar.h : bar.l) * wb;
  const touched = order.long ? Math.max(price, wick) >= order.entry : Math.min(price, wick) <= order.entry;
  const fp = `${ORDER_TF}|${order.side}|${order.entry}`;
  console.log(`order ${ORDER_TF}: ${order.side} @ ${round(order.entry)} · stop ${round(order.stop)} · tp ${round(order.tp)} · price ${round(price)} · touched ${touched}${basisPct ? ` · basis ${basisPct}%` : ''}`);
  if (!touched) return;
  if (state.order === fp) { console.log('order already alerted for this level — skipping'); return; }
  if (process.argv.includes('--dry') || !process.env.NTFY_TOPIC) {
    console.log('order touched — dry run / no NTFY_TOPIC, not sending');
    return;
  }
  const ai = await aiVerdict({ bias: order.side, close: order.entry, rsi: order.rsi, atr: order.atr, t: order.bar },
    { pf: null, trades: null, bars: merged.length, pass: null }, merged, 'pending-order touch');
  if (ai) console.log('ai verdict attached (order)');
  const status = await publishRaw(process.env.NTFY_TOPIC.trim(), buildOrderMessage(order, price, basisPct, ai));
  writeState(Object.assign({}, state, { order: fp, order_at: new Date(nowMs).toISOString() }));
  console.log(`order alert sent via ntfy (HTTP ${status})`);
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

  // 1) A fresh closed-bar setup on the alert timeframe.
  try {
    const candles = mergeClosed(historyCandles(), await liveCandles(), nowMs);
    if (candles.length < 100) {
      console.log(`not enough closed candles: ${candles.length}`);
    } else {
      const { gate, signal, fingerprint, bars } = evaluate(candles);
      console.log(`${TF}: ${bars}/${candles.length} session bars · gate PF ${gate.pf} / ${gate.trades} trades -> ${gate.pass ? 'pass' : 'fail'}`);
      const state = readState();
      if (!gate.pass) console.log('gate failed — no signal alert');
      else if (!signal) console.log('no fresh setup on the newest closed bar — no signal alert');
      else if (state.last === fingerprint) console.log('already alerted for this bar — skipping');
      else {
        console.log(`setup ${fingerprint} · close ${round(signal.close)} · RSI ${signal.rsi}`);
        if (process.argv.includes('--dry') || !process.env.NTFY_TOPIC) {
          console.log('dry run / no NTFY_TOPIC — not sending');
          writeState({ ...state, last: fingerprint, at: new Date(nowMs).toISOString(), dry: true });
        } else {
          const ai = await aiVerdict(signal, gate, candles);
          if (ai) console.log('ai verdict attached');
          const status = await publish(process.env.NTFY_TOPIC.trim(), signal, gate, ai);
          writeState({ ...state, last: fingerprint, at: new Date(nowMs).toISOString() });
          console.log(`sent via ntfy (HTTP ${status})`);
        }
      }
    }
  } catch (e) {
    console.log('signal path failed: ' + (e && e.message));
  }

  // 2) The frozen pending order of the plan card: ping when price touches its level.
  try {
    await orderPath(nowMs);
  } catch (e) {
    console.log('order path failed: ' + (e && e.message));
  }
}
module.exports = { mergeClosed, evaluate, buildMessage, publish, aiVerdict, pendingOrder, dealerQuote,
  buildOrderMessage, orderPath, historyCandles, liveCandles, run, TF, ORDER_TF, STEP };

if (require.main === module) {
  run().catch(e => { console.error('alert failed:', e && e.message); process.exit(1); });
}
