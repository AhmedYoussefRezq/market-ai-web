#!/usr/bin/env node
/* Local verification for the Telegram alert runner. Uses the saved real history,
   synthetic network stubs and a fake Telegram endpoint — no secrets, no network. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { candles: historyCandles } = require(path.join(ROOT, 'history.js'));
const A = require(path.join(ROOT, 'alerts/check.js'));

const FILE = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/history/XAUUSD.json'), 'utf8'));
let checks = 0;
function ok(cond, msg) { assert.ok(cond, msg); checks++; }

function snap(t, step) { return Math.floor(t / step) * step; }

/* 1) find a real historical bar where the live path would alert */
function findSignal(frame) {
  const hist = historyCandles(FILE, frame.tf);
  const n = hist.length;
  for (let k = 1; k <= 220; k++) {
    const i = n - k;
    if (i < 0) break;
    const t = snap(hist[i].t, frame.step);
    const r = A.evaluateFrame(frame, hist, [], t + frame.step + 60);
    if (r.ok) return { r, hist, t, now: t + frame.step + 60, index: i };
  }
  return null;
}

const found = {};
for (const frame of A.FRAMES) {
  const hit = findSignal(frame);
  if (!hit) {
    // Supported frame may be currently rejected by gate; that's allowed if reason is clear.
    const hist = historyCandles(FILE, frame.tf);
    const n = hist.length, step = frame.step;
    const t = Math.floor(hist[n-1].t / step) * step;
    const r = A.evaluateFrame(frame, hist, [], t + step + 60);
    ok(r && (r.error || !r.gate.pass || (r.reasons && r.reasons.length)), frame.tf + ': supported frame has no signal and no clear reason');
    console.log('note:', frame.tf, 'no recent passable signal; gate', r.gate && r.gate.pass, r.gate && r.gate.pfNet);
    continue;
  }
  found[frame.tf] = hit;
  const r = hit.r;
  ok(r.plan.bias === 'BUY' || r.plan.bias === 'SELL', frame.tf + ': plan must have a direction');
  ok(r.gate.pass === true, frame.tf + ': gate must pass');
  ok(r.last.t === r.rawLast.t, frame.tf + ': last closed bar must be a market bar');
  ok(r.ageMin <= frame.maxAge, frame.tf + ': signal bar must be fresh');
  ok(r.plan.entry > 0 && r.plan.stop > 0 && r.plan.targets[0] > 0, frame.tf + ': levels must be positive');
  const buy = r.plan.bias === 'BUY';
  ok(buy ? r.plan.stop < r.plan.entry && r.plan.targets[0] > r.plan.entry : r.plan.stop > r.plan.entry && r.plan.targets[0] < r.plan.entry,
    frame.tf + ': levels must sit on the right side of entry');
  const txt = A.buildMessage(frame, r, 1, null);
  ok(txt.includes('XAUUSD · ' + frame.tf), frame.tf + ': message header');
  ok(txt.includes('دخول:') && txt.includes('وقف:') && txt.includes('هدف:'), frame.tf + ': message levels');
  ok(txt.includes('البوابة: PF صافي ' + r.gate.pfNet), frame.tf + ': message gate');
  ok(txt.includes('تحليل فقط') && txt.includes('pro.html'), frame.tf + ': message disclaimer/link');
  ok(txt.includes('PAXG'), frame.tf + ': no-spot message must say PAXG');
}

/* 2) broker basis shifts every level, and the note changes */
{
  const frame = A.FRAMES[0], hit = found[frame.tf];
  if (hit) {
    const r = hit.r, txt = A.buildMessage(frame, r, 1.01, 1.0);
    ok(txt.includes((r.plan.entry * 1.01).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })),
      'basis message must quote the shifted entry');
    ok(txt.includes('سعر البروكر') && txt.includes('1%'), 'basis message must explain the broker basis');
  }
}

/* 3) a stale bar never alerts */
{
  const frame = A.FRAMES[0], hit = found[frame.tf];
  if (hit) {
    const hist = hit.hist.filter(c => snap(c.t, frame.step) <= hit.t);
    const late = hit.t + frame.step + (frame.maxAge + 5) * 60;
    const r = A.evaluateFrame(frame, hist, [], late);
    ok(!r.ok && r.reasons.some(x => x.includes('قديمة')), 'stale bar must be rejected');
  }
}

/* 4) weekend carry-over: a Sunday D1 bar must not alert on Monday */
{
  const frame = A.FRAMES.find(f => f.tf === 'D1');
  const hist = historyCandles(FILE, 'D1');
  let sunday = null;
  for (let i = hist.length - 1; i >= 0; i--) {
    if (new Date(snap(hist[i].t, 86400) * 1000).getUTCDay() === 0) { sunday = hist[i]; break; }
  }
  ok(!!sunday, 'history must contain a Sunday D1 bar');
  if (sunday) {
    const day = snap(sunday.t, 86400);
    const upTo = hist.filter(c => snap(c.t, 86400) <= day);
    const r = A.evaluateFrame(frame, upTo, [], day + 86400 + 300);
    ok(!r.ok, 'Monday pre-open must not alert on the weekend bar');
    ok(r.reasons.some(x => x.includes('مش شمعة سوق')), 'weekend carry-over reason');
    ok(r.last.t !== r.rawLast.t, 'last market bar must be older than the raw bar');
  }
}

/* 5) mergeSeries calibrates a different venue onto the saved history */
{
  const hist = Array.from({ length: 7 }, (_, i) => ({ t: i * 14400, o: 100, h: 101, l: 99, c: 100 }));
  const live = Array.from({ length: 9 }, (_, i) => ({ t: (i + 2) * 14400, o: 101, h: 102, l: 100, c: 101 }));
  const m = A.mergeSeries(hist, live);
  ok(m.length === 11, 'merge dedupes shared timestamps');
  const seam = m.find(c => c.t === 100800);
  ok(Math.abs(seam.c - 100) < 0.05, 'live leg must be scaled onto the history basis');
  ok(m.every((c, i) => i === 0 || c.t > m[i - 1].t), 'merged series must stay sorted');
}

/* 6) candle sources fall back in order */
(async () => {
  const savedFetch = global.fetch;
  const calls = [];
  const krakenRows = Array.from({ length: 120 }, (_, i) => [1700000000 + i * 14400, '100', '101', '99', '100.5', '0', '1', '1']);
  global.fetch = async (url) => {
    calls.push(url);
    if (url.includes('binance')) return { ok: false, status: 451, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ error: [], result: { PAXGUSD: krakenRows, last: 1700000000 } }) };
  };
  const got = await A.fetchLive(A.FRAMES[0]);
  ok(got.source === 'kraken', 'fetchLive must fall back to Kraken');
  ok(got.candles.length === 120 && got.candles[0].c === 100.5, 'Kraken candles must be normalized');
  ok(calls.filter(u => u.includes('binance')).length === 2, 'both Binance hosts must be tried first');

  /* 7) Swissquote spot, then gold-api fallback */
  let spotCalls = 0;
  global.fetch = async (url) => {
    spotCalls++;
    if (url.includes('swissquote'))
      return { ok: true, status: 200, json: async () => ([{ spreadProfilePrices: [{ bid: 3700.1, ask: 3700.9 }] }]) };
    throw new Error('unexpected ' + url);
  };
  const spot = await A.fetchSpot();
  ok(spot && spot.source === 'Swissquote' && spot.price === 3700.5, 'Swissquote mid must be used');

  global.fetch = async (url) => {
    if (url.includes('swissquote')) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ price: 3701 }) };
  };
  const spot2 = await A.fetchSpot();
  ok(spot2 && spot2.source === 'gold-api' && spot2.price === 3701, 'gold-api must be the fallback');

  /* 8) Telegram payload + error path */
  let sent = null;
  global.fetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 7 } }) };
  };
  const res = await A.sendTelegram('123:ABC', '-10055', 'hello');
  ok(res.message_id === 7, 'sendTelegram returns the Telegram result');
  ok(sent.url === 'https://api.telegram.org/bot123:ABC/sendMessage', 'Telegram endpoint');
  ok(sent.body.chat_id === '-10055' && sent.body.text === 'hello', 'Telegram payload');
  ok(sent.body.disable_web_page_preview === true, 'link preview disabled');

  global.fetch = async () => ({ ok: false, status: 400, json: async () => ({ ok: false, description: 'chat not found' }) });
  let threw = null;
  try { await A.sendTelegram('t', 'c', 'x'); } catch (e) { threw = e.message; }
  ok(threw && threw.includes('400') && threw.includes('chat not found'), 'Telegram errors must surface');

    global.fetch = savedFetch;

  /* 9) follow-up tracking: win / loss / expired / entered / stop-first */
  {
    const base = { tf: 'H4', side: 'BUY', bar: 1000, entry: 100, stop: 95, tp: 110, rr: 2, status: 'pending', entered: false, lastBarT: 1000, bf: 1 };
    const t1 = { ...base };
    ok(A.trackTrade(t1, [{ t: 4600, h: 99.5, l: 99, c: 99.2 }]) === 'updated', 'pending touchless bar updates lastBarT');
    ok(t1.status === 'pending' && t1.lastBarT === 4600, 'pending remains pending');
    const t1e = { ...base };
    ok(A.trackTrade(t1e, [{ t: 4600, h: 101, l: 99, c: 100 }]) === 'entered', 'pending entry touch marks entered');
    const t2 = { ...base };
    ok(A.trackTrade(t2, [{ t: 4600, h: 105, l: 99, c: 104 }, { t: 8200, h: 111, l: 106, c: 110 }]) === 'win', 'buy reaches target');
    ok(t2.status === 'win' && t2.r === 2, 'win records R');
    const t3 = { ...base };
    ok(A.trackTrade(t3, [{ t: 4600, h: 101, l: 99, c: 100 }, { t: 8200, h: 100, l: 94, c: 95 }]) === 'loss', 'buy hits stop');
    ok(t3.status === 'loss' && t3.r === -1, 'loss records -1R');
    const t4 = { ...base, side: 'SELL', entry: 100, stop: 105, tp: 90 };
    ok(A.trackTrade(t4, [{ t: 4600, h: 101, l: 97, c: 98 }, { t: 8200, h: 106, l: 99, c: 105 }]) === 'loss', 'sell hits stop');
    const t5 = { ...base };
    ok(A.trackTrade(t5, [{ t: 4600, h: 112, l: 94, c: 100 }]) === 'loss', 'same-bar TP+SL counts as loss (stop-first)');
    const t6 = { ...base, lastBarT: 1000 };
    const bars = Array.from({ length: 25 }, (_, i) => ({ t: 4600 + i * 14400, h: 99, l: 98, c: 98.5 }));
    ok(A.trackTrade(t6, bars) === 'expired', 'pending expires after JOURNAL_EXPIRE bars');
    ok(t6.status === 'expired' && t6.r === 0, 'expired has zero R');
  }

  /* 10) follow-up message + old-state prune compatibility */
  {
    const msg = A.buildFollowup({ tf: 'H4', side: 'BUY', entry: 100, stop: 95, tp: 110, bf: 1.01, r: 2 }, 'win');
    ok(msg.includes('✅ الهدف اتلمس'), 'win followup header');
    ok(msg.includes('101.00'), 'followup uses stored bf');
    ok(msg.includes('+2R'), 'followup shows R');
    ok(msg.includes('تحليل فقط'), 'followup disclaimer');
    const st = { sent: { old: Date.now() - 61 * 86400000, keep: Date.now(), obj: { at: Date.now() } } };
    A.pruneState(st, Date.now());
    ok(!st.sent.old && st.sent.keep && st.sent.obj, 'prune keeps new numeric/object, drops old numeric');
  }

  /* 11) config: frames/smc/quiet/followups parsing */
  {
    const c1 = A.loadConfig({ ALERT_FRAMES: 'H4', ALERT_SMC: 'aligned', ALERT_FOLLOWUPS: 'false', ALERT_QUIET_CAIRO: '23:00-07:00' });
    ok(c1.frames.join(',') === 'H4', 'config frames env override');
    ok(c1.smc === 'aligned', 'config smc aligned');
    ok(c1.followups === false, 'config followups false');
    ok(c1.quietHoursCairo && c1.quietHoursCairo.start === 1380 && c1.quietHoursCairo.end === 420, 'config quiet parsed');
    const c2 = A.loadConfig({});
    ok(c2.frames.join(',') === 'H4,D1' && c2.smc === 'any' && c2.followups === true, 'config defaults');
    // Quiet hours in Cairo: 22:30 UTC = 00:30 Cairo in summer? use fixed formatter logic by checking known instant.
    // 2026-06-01T21:30:00Z is 00:30 EEST (UTC+3) => inside 23:00-07:00
    ok(A.inQuietHours(Date.parse('2026-06-01T21:30:00Z'), { start: 23*60, end: 7*60 }) === true, 'quiet wraps midnight');
    ok(A.inQuietHours(Date.parse('2026-06-01T10:00:00Z'), { start: 23*60, end: 7*60 }) === false, 'daytime not quiet');
    ok(A.inQuietHours(Date.parse('2026-06-01T10:00:00Z'), null) === false, 'no quiet config');
  }

  console.log('OK: all ' + checks + ' telegram alert checks passed');
})().catch(e => { console.error('FAIL:', e && (e.stack || e.message)); process.exit(1); });
