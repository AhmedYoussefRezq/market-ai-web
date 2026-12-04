#!/usr/bin/env node
/* Journal logic checks — the measurement the app is judged by, tested without a browser.
   Run: node scripts/verify_journal.js */
'use strict';
const path = require('path');
const JL = require(path.join(__dirname, '..', 'journal_logic.js'));

let pass = 0, fail = 0;
const problems = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fail++; problems.push(name + (detail ? (' → ' + detail) : ''));
}
function eq(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + ' want ' + JSON.stringify(want));
}
function near(name, got, want, tol) {
  const okv = Math.abs(got - want) <= (tol == null ? 1e-9 : tol);
  ok(name, okv, 'got ' + got + ' want ' + want);
}

const EXPIRE = { M15: 3, M30: 3, H1: 3, H4: 3, D1: 3 };
function trade(o) {
  return Object.assign({ id: 'x', tf: 'D1', side: 'BUY', entry: 100, stop: 95, tp: 110, rr: 2,
    lots: 0.01, riskAt: 10, bf: 1, barT: 1, lastBarT: 1, entered: false, status: 'pending',
    r: null, pnl: null, closedAt: null }, o || {});
}
const bar = (t, h, l) => ({ t, h, l, c: (h + l) / 2 });

/* ---------- 1) judging a trade on closed bars ---------- */
{
  const it = trade();
  const ch = JL.judgeStep(it, [bar(2, 112, 99)], EXPIRE);
  ok('win is detected', ch && it.status === 'win' && it.r === 2, it.status + '/' + it.r);
  ok('win records the close', it.closedAt === 2);
  ok('win records money', it.pnl === 20, String(it.pnl));
}
{
  // A bar that hits both the stop and the target must count as a loss.
  const it = trade();
  JL.judgeStep(it, [bar(2, 115, 90)], EXPIRE);
  ok('stop wins a bar that hits both', it.status === 'loss' && it.r === -1, it.status);
}
{
  const it = trade({ entered: true, status: 'open' });
  JL.judgeStep(it, [bar(2, 102, 96)], EXPIRE);
  ok('open trade with no touch stays open', it.status === 'open' && it.r === null);
}
{
  // Pending never touched: no entry, no result, but the cursor moves.
  const it = trade();
  const ch = JL.judgeStep(it, [bar(2, 99.5, 98)], EXPIRE);
  ok('untouched pending stays pending', ch && it.status === 'pending' && it.entered === false);
  ok('untouched pending moves the cursor', it.lastBarT === 2, String(it.lastBarT));
}
{
  const it = trade();
  JL.judgeStep(it, [bar(2, 99.5, 98), bar(3, 99.5, 98), bar(4, 99.5, 98)], EXPIRE);
  ok('pending expires after its bars', it.status === 'expired' && it.r === 0, it.status);
}
{
  // Old bars are already accounted for and must not be replayed.
  const it = trade({ lastBarT: 5 });
  const ch = JL.judgeStep(it, [bar(2, 112, 99)], EXPIRE);
  ok('bars at or before the cursor are ignored', ch === false && it.status === 'pending');
}
{
  // A dealer quote shifts the bars, not the levels.
  const it = trade({ bf: 1.5, entry: 150, stop: 140, tp: 170 });
  JL.judgeStep(it, [bar(2, 101, 99)], EXPIRE);
  ok('basis shift moves the bars', it.entered === true, 'entered=' + it.entered);
}
{
  const it = trade({ side: 'SELL', entry: 100, stop: 105, tp: 90 });
  JL.judgeStep(it, [bar(2, 101, 89)], EXPIRE);
  ok('sell target is detected', it.status === 'win' && it.r === 2, it.status);
}
{
  const it = trade({ side: 'SELL', entry: 100, stop: 105, tp: 90 });
  JL.judgeStep(it, [bar(2, 106, 99)], EXPIRE);
  ok('sell stop is detected', it.status === 'loss' && it.r === -1, it.status);
}
{
  const it = trade();
  ok('no bars means no change', JL.judgeStep(it, [], EXPIRE) === false && it.status === 'pending');
}

/* ---------- 2) where the levels came from ---------- */
{
  const d = { side: 'BUY', entry: 100, stop: 95, tp: 110 };
  eq('same object is rules', JL.aiLevelSource(d, d), 'rules');
  eq('identical copy is accepted', JL.aiLevelSource(d, Object.assign({}, d)), 'ai_accept');
  eq('changed entry is an adjustment',
    JL.aiLevelSource(d, Object.assign({}, d, { entry: 100.5 })), 'ai_adjust');
  eq('turned side is an adjustment',
    JL.aiLevelSource(d, Object.assign({}, d, { side: 'SELL' })), 'ai_adjust');
  eq('no rules level means the AI supplied it',
    JL.aiLevelSource({ side: 'BUY', entry: null }, { entry: 100, stop: 95, tp: 110, side: 'BUY' }), 'ai_adjust');
  eq('AI without levels leaves it to rules',
    JL.aiLevelSource(d, { entry: null, side: 'BUY' }), 'rules');
}

/* ---------- 3) costs ---------- */
const C = { spread: 0.3, commission: 0 };
{
  near('spread on one ounce', JL.costR({ lots: 0.01, riskAt: 10 }, C), 0.03, 1e-9);
  near('spread scales with lots', JL.costR({ lots: 0.1, riskAt: 10 }, C), 0.3, 1e-9);
  near('commission is flat',
    JL.costR({ lots: 0.01, riskAt: 10 }, { spread: 0.3, commission: 1 }), 0.13, 1e-9);
  eq('zero config costs nothing', JL.costR({ lots: 0.01, riskAt: 10 }, { spread: 0, commission: 0 }), 0);
  eq('a trade without risk costs nothing', JL.costR({ lots: 0.01, riskAt: 0 }, C), 0);
  ok('costs are capped at 1R', JL.costR({ lots: 5, riskAt: 10 }, C) === 1);
}

/* ---------- 4) net result and badge status ---------- */
{
  const w = { r: 2, status: 'win', lots: 0.01, riskAt: 10 };
  eq('a clear win stays a win', JL.netStatus(w, C), { r: 1.97, status: 'win' });
  const thin = { r: 0.05, status: 'win', lots: 0.01, riskAt: 10 };
  eq('a win eaten by costs becomes a loss', JL.netStatus(thin, C), { r: 0.02, status: 'win' });
  const eaten = { r: 0.02, status: 'win', lots: 0.01, riskAt: 10 };
  eq('a win smaller than the spread flips', JL.netStatus(eaten, C), { r: -0.01, status: 'loss' });
  eq('a loss stays a loss',
    JL.netStatus({ r: -1, status: 'loss', lots: 0.01, riskAt: 10 }, C), { r: -1.03, status: 'loss' });
  eq('an open trade has no net yet',
    JL.netStatus({ r: null, status: 'open', lots: 0.01, riskAt: 10 }, C), { r: null, status: 'open' });
  eq('break-even keeps its status',
    JL.netStatus({ r: 0, status: 'expired', lots: 0.01, riskAt: 10 }, { spread: 0, commission: 0 }),
    { r: 0, status: 'expired' });
}

/* ---------- 5) group numbers ---------- */
{
  const g = [{ r: 2, status: 'win', lots: 0.01, riskAt: 10 },
             { r: -1, status: 'loss', lots: 0.01, riskAt: 10 }];
  const zero = { spread: 0, commission: 0 };
  eq('gross group', JL.group(g, zero), { n: 2, wins: 1, rate: 50, pf: 2, net: 1 });
  eq('group after costs', JL.group(g, C), { n: 2, wins: 1, rate: 50, pf: 1.91, net: 0.94 });
  eq('all winners read as infinity',
    JL.group([{ r: 2, status: 'win', lots: 0.01, riskAt: 10 }], zero).pf, Infinity);
  eq('empty group', JL.group([], zero), { n: 0, wins: 0, rate: 0, pf: 0, net: 0 });
}

/* ---------- 6) the risk veto: a setup the plan cannot afford ---------- */
{
  const small = JL.riskPlan(138.87, { bal: 1000, risk: 1 });
  eq('small account: the floor lot is used', small.lots, 0.01);
  eq('small account: the real risk is stated', small.riskPct, 13.89);
  eq('small account: balance that would fit', small.needBal, 13887);
  ok('small account is refused', small.overRisk === true);

  const big = JL.riskPlan(138.87, { bal: 50000, risk: 1 });
  eq('big account: lot size', big.lots, 0.03);
  eq('big account: the real risk is stated', big.riskPct, 0.83);
  ok('big account is allowed', big.overRisk === false);

  const tiny = JL.riskPlan(50, { bal: 300, risk: 1 });
  eq('a 300$ account cannot take a 50$ stop', [tiny.lots, tiny.riskPct], [0.01, 16.67]);
  ok('that setup is refused', tiny.overRisk === true);

  ok('no balance cannot be judged', JL.riskPlan(100, { bal: 0, risk: 1 }).overRisk === false);
  ok('no risk percent cannot be judged', JL.riskPlan(100, { bal: 1000, risk: 0 }).overRisk === false);
  eq('no distance means no risk', [JL.riskPlan(0, { bal: 1000, risk: 1 }).riskAt,
    JL.riskPlan(0, { bal: 1000, risk: 1 }).overRisk], [0, false]);

  ok('exactly at the 0.02 tolerance is allowed',
    JL.riskPlan(10.2, { bal: 1000, risk: 1 }).overRisk === false);
  ok('just past the tolerance is refused',
    JL.riskPlan(10.3, { bal: 1000, risk: 1 }).overRisk === true);
}
{
  ok('a priced setup over the plan is blocked', JL.riskBlocked({ entry: 100, overRisk: true }) === true);
  ok('a fitting setup is not blocked', JL.riskBlocked({ entry: 100, overRisk: false }) === false);
  ok('a setup without levels is not "blocked", it has nothing to take',
    JL.riskBlocked({ entry: null, overRisk: true }) === false);

  const risky = { tf: 'D1', entry: 100, overRisk: true };
  const fits = { tf: 'H4', entry: 200, overRisk: false };
  eq('the frame that fits wins over the better one that does not',
    JL.chooseTrade([risky, fits]).tf, 'H4');
  eq('when nothing fits the best one is returned so the card can explain',
    JL.chooseTrade([risky, Object.assign({}, risky, { tf: 'M30' })]).tf, 'D1');
  eq('an empty scan has no trade', JL.chooseTrade([]), null);
}

/* ---------- 7) the open-risk ceiling ---------- */
{
  const items = [{ status: 'open', riskPct: 1 }, { status: 'pending', riskPct: 0.5 },
                 { status: 'win', riskPct: 1 }, { status: 'expired', riskPct: 2 },
                 { status: 'open' }];
  near('open risk counts live trades only', JL.openRisk(items), 1.5);
  eq('no items means no open risk', JL.openRisk([]), 0);
  ok('a trade under the cap is allowed', JL.riskCapHit([{ status: 'open', riskPct: 1 }], 1, 5) === null);
  ok('a trade over the cap is refused', JL.riskCapHit([{ status: 'open', riskPct: 4.5 }], 1, 5) !== null);
  eq('the refusal reports the numbers',
    JL.riskCapHit([{ status: 'open', riskPct: 4.5 }], 1, 5), { open: 4.5, add: 1, cap: 5, total: 5.5 });
  ok('exactly at the cap is still allowed', JL.riskCapHit([{ status: 'open', riskPct: 4 }], 1, 5) === null);
  ok('a missing cap means no ceiling', JL.riskCapHit([{ status: 'open', riskPct: 4 }], 1, 0) === null);
}

/* ---------- 8) live vs gate drift ---------- */
{
  const zero = { spread: 0, commission: 0 };
  const t = (id, tf, r, gatePf, closedAt) => ({ id, tf, r, gatePf, gatePfNet: gatePf, closedAt: closedAt || 1,
    status: r > 0 ? 'win' : (r < 0 ? 'loss' : 'expired'), lots: 0.01, riskAt: 10 });

  const none = JL.frameDrift([], 'D1', zero, {});
  eq('no trades means no drift reading', none, null);

  const few = [t('a', 'D1', 2, 2.18), t('b', 'D1', -1, 2.18)];
  eq('a small sample is not judged', JL.frameDrift(few, 'D1', zero, { minTrades: 10 }).level, 'sample');

  const good = Array.from({ length: 12 }, (_, i) => t('g' + i, 'D1', i % 2 ? -1 : 2, 2.18, i));
  const gd = JL.frameDrift(good, 'D1', zero, { minTrades: 10 });
  eq('matching the gate reads as ok', [gd.pf, gd.gatePf, gd.level], [2, 2.18, 'ok']);

  const bad = Array.from({ length: 12 }, (_, i) => t('b' + i, 'D1', i % 4 === 0 ? 2 : -1, 2.18, i));
  const bd = JL.frameDrift(bad, 'D1', zero, { minTrades: 10 });
  eq('losing far behind the gate reads as warn', [bd.pf, bd.level], [0.67, 'warn']);
  ok('the ratio is reported', bd.ratio === 0.31, String(bd.ratio));

  const mid = Array.from({ length: 12 }, (_, i) => t('m' + i, 'D1', i % 2 ? -1 : 2, 2.5, i));
  eq('slightly behind the gate reads as watch', JL.frameDrift(mid, 'D1', zero, { minTrades: 10 }).level, 'watch');

  const many = Array.from({ length: 30 }, (_, i) => t('w' + i, 'D1', i < 22 ? -1 : 2, 2.18, 30 - i));
  const win = JL.frameDrift(many, 'D1', zero, { window: 20, minTrades: 10 });
  eq('only the newest window is used', win.n, 20);
  eq('the window is the newest trades', win.pf, 0);

  const mixed = JL.driftByFrame([t('x', 'D1', 2, 2.18), t('y', 'H4', 2, 1.42)], zero, { minTrades: 1 });
  eq('every frame with trades is reported', mixed.map(d => d.tf), ['D1', 'H4']);
  eq('a frame without a gate value cannot be compared',
    JL.frameDrift([{ id: 'z', tf: 'D1', r: 2, status: 'win', lots: 0.01, riskAt: 10 }], 'D1', zero, { minTrades: 1 }).level, 'sample');
}

/* ---------- 9) the drift guard ---------- */
{
  const warn = { tf: 'D1', n: 12, pf: 0.64, gatePf: 2.18, ratio: 0.29, level: 'warn' };
  const watch = Object.assign({}, warn, { level: 'watch', pf: 1.9, ratio: 0.87 });
  const healthy = Object.assign({}, warn, { level: 'ok', pf: 2.2, ratio: 1.01 });
  ok('a drifting frame blocks while the guard is on', JL.driftBlocks(warn, true) === true);
  ok('the same frame trades when the guard is off', JL.driftBlocks(warn, false) === false);
  ok('watch and ok never block', JL.driftBlocks(watch, true) === false && JL.driftBlocks(healthy, true) === false);
  ok('a frame without a reading never blocks', JL.driftBlocks(null, true) === false);
}

/* ---------- 10) how a skipped frame is shown ---------- */
{
  const d1 = { tf: 'D1', n: 12, pf: 0.64, gatePf: 2.18, ratio: 0.29, level: 'warn' };
  eq('the note names the frame and both numbers',
    JL.driftSkipNote([d1]), 'D1 (PF 0.64 مقابل بوابة 2.18)');
  eq('two skipped frames are both named',
    JL.driftSkipNote([d1, { tf: 'H4', pf: 1.0, gatePf: 1.42 }]),
    'D1 (PF 0.64 مقابل بوابة 2.18) · H4 (PF 1.00 مقابل بوابة 1.42)');
  eq('a frame without numbers is still named', JL.driftSkipNote([{ tf: 'M30' }]), 'M30');
  eq('nothing skipped means no note', JL.driftSkipNote([]), '');
  eq('a null list means no note', JL.driftSkipNote(null), '');

  const row = JL.driftSkipRow([d1]);
  eq('the card row carries the label', row && row.label, 'فريم متخطّى');
  ok('the card row explains the reason', row && row.text.indexOf('أقل من بوابته') > 0, row && row.text);
  eq('no row when nothing was skipped', JL.driftSkipRow([]), null);
}

/* ---------- 11) one refusal model for both cards ---------- */
{
  const base = { tf: 'D1', side: 'WAIT', rsi: 51.2, atr: 92.8, entry: null };
  eq('a trade that exists is never a refusal', JL.refusal(Object.assign({}, base, { entry: 3753.1 })), null);
  eq('no draft means no refusal either', JL.refusal(null), null);

  const data = JL.refusal(Object.assign({}, base, { dataBlock: true, dataMsg: 'سعر متأخر' }));
  eq('data block wins', data.kind, 'data');
  eq('data block offers the health button', data.actions.join(','), 'health');
  ok('data block names the reason', data.reason.indexOf('سعر متأخر') === 0, data.reason);

  const smc = JL.refusal(Object.assign({}, base, { strictBlock: true, blockedSide: 'SELL', smcTrend: 'down' }));
  eq('smc block is its own kind', smc.kind, 'smc');
  eq('smc block shows the three comparison rows', smc.rows.length, 3);
  eq('smc rows carry both directions', smc.rows[0].value + '/' + smc.rows[1].value, 'بيع/down');
  ok('smc hint points at the toggle', smc.hint.indexOf('SMC صارم') > 0, smc.hint);
  ok('smc simple text says no trade', smc.simple.indexOf('مفيش توصية') > 0, smc.simple);

  const drift = JL.refusal(Object.assign({}, base, { driftBlock: true, driftMsg: 'PF أقل من البوابة',
    drift: { n: 12, pf: 0.64, gatePf: 2.18, ratio: 0.29, level: 'warn' }, driftSkipped: ['D1', 'H4'] }));
  eq('drift refusal is its own kind', drift.kind, 'drift');
  ok('drift rows keep the numbers, net of costs', drift.rows[1].value.indexOf('PF صافي 0.64 مقابل بوابة صافية 2.18') > 0, drift.rows[1].value);
  eq('drift rows list skipped frames as strings', drift.rows[2].value, 'D1, H4');
  ok('drift hint names the switch', drift.hint.indexOf('منع الصفقة على فريم منحرف') > 0, drift.hint);
  eq('drift refusal offers no buttons', drift.actions.length, 0);
  ok('drift simple text names the reason', drift.simple.indexOf('PF أقل من البوابة') > 0, drift.simple);

  const risk = JL.refusal(Object.assign({}, base, { riskBlock: true, riskMsg: '13.9% مخاطرة',
    lots: 0.01, riskAt: 138.87, riskPct: 13.9, wantPct: 1, needBal: 13887 }));
  eq('risk refusal is its own kind', risk.kind, 'risk');
  eq('risk rows show the size and the capital needed', risk.rows.length, 3);
  ok('risk row has the minimum lot maths', risk.rows[1].value.indexOf('0.01 لوت → 138.87$') === 0, risk.rows[1].value);
  ok('risk hint offers the cent account', risk.hint.indexOf('cent') > 0, risk.hint);

  const cap = JL.refusal(Object.assign({}, base, { riskBlock: true, riskCap: true, riskMsg: 'الحد 5%',
    capOpen: 4, capAdd: 0.83, capTotal: 4.83, capCap: 5 }));
  eq('the open-risk cap has its own kind', cap.kind, 'riskcap');
  ok('the cap row does the sum', cap.rows[1].value.indexOf('4.00% + 0.83% = 4.83%') === 0, cap.rows[1].value);
  ok('the cap hint says what to close', cap.hint.indexOf('اقفل صفقة') === 0, cap.hint);

  const ai = JL.refusal(Object.assign({}, base, { aiNoLevels: true, aiSide: 'BUY', aiReject: 'وقف بعيد' }));
  eq('bad AI levels are their own kind', ai.kind, 'ailevels');
  ok('bad AI levels keep the model reason', ai.reason.indexOf('وقف بعيد') === 0, ai.reason);
  ok('bad AI levels say nothing was logged', ai.reason.indexOf('مفيش صفقة مسجّلة') > 0, ai.reason);

  const gate = JL.refusal(Object.assign({}, base, { gatePass: false, gate: { pf: 0.82 }, modeUsed: 'scalp' }),
    { minPF: 1.8 });
  eq('a failing gate is its own kind', gate.kind, 'gate');
  ok('a failing gate quotes the floor', gate.reason.indexOf('PF 1.8') > 0, gate.reason);
  eq('scalp offers the auto mode', gate.actions.join(','), 'auto');
  eq('other modes offer H4',
    JL.refusal(Object.assign({}, base, { gatePass: false, gate: { pf: 0.82 }, modeUsed: 'swing' })).actions.join(','), 'h4');

  const wait = JL.refusal(Object.assign({}, base, { nextLevel: 3740 }));
  eq('no level at all is the wait kind', wait.kind, 'wait');
  eq('wait keeps the direction rows', wait.rows.length, 3);
  ok('wait says which level to watch', wait.rows[1].value.indexOf('3740.00') > 0, wait.rows[1].value);
  eq('wait has no simple text of its own', wait.simple, '');
  eq('wait offers no buttons', wait.actions.length, 0);
}

/* ---------- 12) does the confidence number predict the outcome? ---------- */
{
  const mk = (conf, r, extra) => Object.assign({ tf: 'H4', conf: conf, r: r, status: r > 0 ? 'win' : 'loss' }, extra || {});
  // 10 low-confidence trades that lose, 10 high-confidence trades that win.
  const items = [];
  for (let i = 0; i < 10; i++) items.push(mk(30, -1));
  for (let i = 0; i < 10; i++) items.push(mk(80, 1));

  const bands = JL.confBands(items, {}, { minTrade: 8 });
  eq('three bands are always reported', bands.length, 3);
  eq('bands are ordered weak to strong', bands.map(b => b.key).join(','), 'low,mid,high');
  eq('the weak band holds the weak trades', bands[0].n, 10);
  eq('the strong band holds the strong trades', bands[2].n, 10);
  eq('the middle band is empty here', bands[1].n, 0);
  eq('band win rate is the trades that won', bands[2].rate, 100);
  eq('band average is net R per trade', bands[2].avg, 1);
  ok('a band with no trades is never called thin evidence of a result', bands[1].thin === true, String(bands[1].thin));

  const good = JL.confVerdict(bands, { minTrade: 8 });
  eq('two full bands make the gauge usable', good.usable, true);
  eq('the spread is the difference in R per trade', good.spread, 2);
  ok('a positive spread is reported as working', good.note.indexOf('بيفرّق') > 0 && good.note.indexOf('مش') < 0, good.note);

  // Invert the outcomes: strong confidence now loses.
  const bad = JL.confVerdict(JL.confBands(items.map(i => mk(i.conf, -i.r)), {}, { minTrade: 8 }), { minTrade: 8 });
  eq('the inverted record has a negative spread', bad.spread, -2);
  ok('a negative spread is not sold as working', bad.note.indexOf('مش بيفرّق') > 0, bad.note);
  eq('the inverted record is still usable', bad.usable, true);

  // Small samples are never turned into a verdict.
  const thinItems = [mk(30, -1), mk(80, 1), mk(80, 1)];
  const thin = JL.confVerdict(JL.confBands(thinItems, {}, { minTrade: 8 }), { minTrade: 8 });
  eq('a thin sample is not usable', thin.usable, false);
  eq('a thin sample has no spread', thin.spread, null);
  ok('a thin sample says how short it is', thin.note.indexOf('العيّنة صغيرة') === 0, thin.note);

  const none = JL.confVerdict(JL.confBands([], {}, {}), {});
  eq('an empty journal is not usable', none.usable, false);
  ok('an empty journal says the number starts with the next trade', none.note.indexOf('الصفقة الجاية') > 0, none.note);

  // Only closed trades with a recorded confidence count.
  const mixed = [{ tf: 'H4', conf: 80, r: null, status: 'open' }, { tf: 'H4', conf: 80, r: 1, status: 'expired' },
    { tf: 'H4', r: 1, status: 'win' }, mk(80, 1)];
  const only = JL.confBands(mixed, {}, { minTrade: 8 });
  eq('open, expired and unrecorded trades are left out', only[2].n, 1);

  // Band edges are not double counted.
  const edges = JL.confBands([mk(44, 1), mk(45, 1), mk(69, 1), mk(70, 1)], {}, { minTrade: 1 });
  eq('44 stays in the weak band', edges[0].n, 1);
  eq('45 and 69 share the middle band', edges[1].n, 2);
  eq('70 starts the strong band', edges[2].n, 1);

  // Costs apply to the band maths, like every other journal number.
  const costed = JL.confBands([mk(80, 1, { lots: 0.01, riskAt: 10 })], { spread: 30 }, { minTrade: 1 });
  ok('band averages are net of costs', costed[2].avg < 1, String(costed[2].avg));
}

/* ---------- 13) the gate is netted before it is compared ---------- */
{
  const t = (r, entry, sl) => ({ r: r, entry: entry, sl: sl });
  // 2R win and 1R loss: gross PF is 2.00
  const raw = [t(2, 100, 90), t(-1, 100, 90)];
  eq('without costs the net PF is the gross one', JL.netPf(raw, {}).pf, 2);
  eq('net PF keeps the trade count', JL.netPf(raw, {}).n, 2);

  // Spread 1$ on a 10$ stop = 0.1R per trade: 1.9 win vs 1.1 loss.
  const withSpread = JL.netPf(raw, { spread: 1 });
  eq('a spread lowers the win and deepens the loss', withSpread.pf, +(1.9 / 1.1).toFixed(2));
  ok('the spread is charged on the stop distance', Math.abs(withSpread.net - 0.8) < 0.001, String(withSpread.net));

  // Same spread, tighter stop: same trade, more R paid.
  const tight = JL.netPf([t(2, 100, 95), t(-1, 100, 95)], { spread: 1 });
  ok('a tighter stop costs more R for the same spread', tight.net < withSpread.net, tight.net + ' vs ' + withSpread.net);

  // Commission needs the money risked, and says so by not inventing it.
  const noRisk = JL.netPf([t(2, 100, 90)], { commission: 5 });
  eq('commission without a risk size is ignored', noRisk.pf, Infinity);
  const withCommission = JL.netPf([t(2, 100, 90), t(-1, 100, 90)], { commission: 5 }, { riskUsd: 100 });
  eq('commission is charged against the money risked', withCommission.net, 0.9);
  eq('and it moves the profit factor the same way', withCommission.pf, +(1.95 / 1.05).toFixed(2));

  const capped = JL.netPf([t(2, 100, 99)], { spread: 50 });
  ok('a cost bigger than the trade is capped at 1R', Math.abs(capped.net - 1) < 0.001, String(capped.net));

  eq('an empty backtest has no profit factor', JL.netPf([], {}).pf, 0);
  eq('an empty backtest is zero trades', JL.netPf([], {}).n, 0);

  // The drift check itself, on a record whose gate is only good before costs.
  const row = (i, r, gross, net) => ({ id: 'd' + i, tf: 'D1', status: r > 0 ? 'win' : 'loss', r: r,
    closedAt: i, at: i, gatePf: gross, gatePfNet: net, lots: 0.01, riskAt: 10 });
  const record = [];
  for (let i = 0; i < 7; i++) record.push(row(i, 2, 3.0, 1.5));
  for (let i = 0; i < 10; i++) record.push(row(100 + i, -1, 3.0, 1.5));

  const d = JL.frameDrift(record, 'D1', {}, { window: 20, minTrades: 10 });
  eq('the record PF is net', d.pf, 1.4);
  eq('the gate PF used for the ratio is the net one', d.gatePf, 1.5);
  eq('comparing net to net calls a healthy frame healthy', d.level, 'ok');
  eq('the gross number would have flagged it', +(1.4 / 3.0).toFixed(2) < 0.7, true);

  // A genuinely bad record is still caught.
  const bad = record.map(x => Object.assign({}, x, { gatePfNet: 4.0 }));
  eq('a frame far behind its net gate is still a warning', JL.frameDrift(bad, 'D1', {}, { minTrades: 10 }).level, 'warn');

  // Rows logged before the net gate existed are not compared against gross.
  const legacy = record.map(x => Object.assign({}, x, { gatePfNet: null }));
  const leg = JL.frameDrift(legacy, 'D1', {}, { minTrades: 10 });
  eq('a record without a net gate has no ratio', leg.gatePf, null);
  eq('a record without a net gate is a sample, not a verdict', leg.level, 'sample');
  eq('the missing rows are counted', leg.gateMissing, 17);
  eq('the rows that did carry a net gate are counted', leg.gateN, 0);
}

/* ---------- 14) one cost formula and one PF formula ---------- */
{
  // A live trade (entry/stop) and the same trade as a backtest row (no stop prices,
  // distance only) must be charged identically.
  const live = { entry: 2400, stop: 2390, lots: 0.01, riskAt: 10 };
  const bt = { entry: 2400, sl: 2390, r: 2 };
  const cfg = { spread: 2, commission: 3 };
  const viaLive = JL.costR(live, cfg);
  const viaBt = +(2 - JL.netPf([bt], cfg, { riskUsd: 10 }).net).toFixed(3);
  eq('the journal and the backtest pay the same cost', viaBt, viaLive);
  eq('stop distance agrees with the prices', JL.stopDistance(live), 10);
  // When a row's prices and its money disagree, the money wins: that is what was risked.
  eq('the money at risk decides when the two disagree', JL.stopDistance({ entry: 2400, stop: 2390, lots: 0.1, riskAt: 10 }), 1);

  // A row without entry/stop still pays: the distance follows from size and money at risk.
  const sized = { lots: 0.02, riskAt: 20 };
  eq('a row without prices falls back to size and risk', JL.stopDistance(sized), 10);
  eq('and is charged the same', JL.costR(sized, { spread: 2 }), 0.2);

  eq('a row with no size and no prices pays nothing', JL.costR({}, { spread: 2 }), 0);
  eq('no costs means no charge', JL.costR(live, {}), 0);
  eq('commission without a risk size is not invented', JL.costInR({ commission: 5 }, { dist: 10 }), 0);

  // pfOf is the single definition behind group and the netted backtest.
  const vals = [2, -1, 2, -1, -1];
  const direct = JL.pfOf(vals);
  eq('pfOf counts every trade', direct.n, 5);
  eq('pfOf counts the wins', direct.wins, 2);
  eq('pfOf reports the profit factor', direct.pf, 1.33);
  eq('pfOf reports net R', direct.net, 1);
  eq('an empty list is not a division by zero', JL.pfOf([]).pf, 0);
  eq('an unwinnable list has no profit factor', JL.pfOf([-1, -2]).pf, 0);

  const row = (r) => ({ r: r, lots: 0.01, riskAt: 10, status: r > 0 ? 'win' : 'loss' });
  const g = JL.group([row(2), row(-1), row(2), row(-1), row(-1)], {});
  eq('group is pfOf over net R', [g.n, g.wins, g.pf, g.net], [direct.n, direct.wins, direct.pf, direct.net]);

  // Costs still land in the same place for both paths.
  const withCost = JL.group([row(2), row(-1)], { spread: 1 });
  ok('group still nets the cost', Math.abs(withCost.net - 0.8) < 0.001, String(withCost.net));
}

/* ---------- 15) the gate on the half of history it never saw ---------- */
{
  const t = (time, r) => ({ t: time, r: r, entry: 2400, sl: 2390 });
  const trades = [t(1, 2), t(2, -1), t(3, 2), t(4, -1), t(10, 2), t(11, -1), t(12, -1)];

  eq('the second half starts at the cut', JL.oosTrades(trades, 10, true).map(x => x.t).join(','), '10,11,12');
  eq('the first half ends before the cut', JL.oosTrades(trades, 10, false).map(x => x.t).join(','), '1,2,3,4');
  eq('an empty list splits into nothing', JL.oosTrades([], 10, true).length, 0);

  const ok1 = JL.oosVerdict({ isPf: 2.18, isN: 200, oosPf: 1.9, oosN: 120 }, {});
  eq('a surviving out-of-sample edge is ok', ok1.level, 'ok');
  ok('and says the number it survived with', ok1.note.indexOf('1.90') > 0, ok1.note);

  const fail = JL.oosVerdict({ isPf: 2.18, isN: 200, oosPf: 0.84, oosN: 120 }, {});
  eq('an out-of-sample PF under the floor fails', fail.level, 'fail');
  ok('and says what the number means', fail.note.indexOf('مش دليل') > 0, fail.note);

  const decay = JL.oosVerdict({ isPf: 2.18, isN: 200, oosPf: 1.25, oosN: 120 }, {});
  eq('a collapse from the fitted window is decay, not ok', decay.level, 'decay');
  ok('decay quotes both numbers', decay.note.indexOf('1.25') > 0 && decay.note.indexOf('2.18') > 0, decay.note);
  ok('an ok verdict also quotes the fitted window', ok1.note.indexOf('2.18') > 0, ok1.note);

  const thin = JL.oosVerdict({ isPf: 2.18, isN: 200, oosPf: 3.1, oosN: 6 }, {});
  eq('a thin out-of-sample half is a sample, not a pass', thin.level, 'sample');
  eq('the sample threshold is configurable', JL.oosVerdict({ isPf: 2, isN: 50, oosPf: 3, oosN: 6 }, { minTrades: 5 }).level, 'ok');

  const floorHonoured = JL.oosVerdict({ isPf: 2.18, isN: 200, oosPf: 1.3, oosN: 120 }, { minPF: 1.5 });
  eq('a stricter floor turns a pass into a fail', floorHonoured.level, 'fail');

  const noTradesEarly = JL.oosVerdict({ isPf: NaN, isN: 0, oosPf: 1.9, oosN: 40 }, {});
  eq('a missing in-sample PF still allows a verdict', noTradesEarly.level, 'ok');

  // End to end on the same bars: the split must not double count a trade.
  const early = JL.oosTrades(trades, 12, false), late = JL.oosTrades(trades, 12, true);
  eq('every trade lands in exactly one half', early.length + late.length, trades.length);
  eq('the halves are scored with the net cost model',
    JL.netPf(late, { spread: 1 }, { riskUsd: 10 }).n, 1);
}

/* ---------- 16) consecutive slices, each judged alone ---------- */
{
  const tr = (i, r) => ({ t: i, r: r, entry: 2400, sl: 2390 });
  // Deliberately out of order: the split must follow time, not input order.
  const series = [];
  for (let i = 0; i < 30; i++) series.push(tr(i, i < 10 ? 2 : -1));
  series.reverse();

  const segs = JL.wfSplit(series, 3, {}, { minTrades: 10, minPF: 1.2 });
  eq('three slices are produced', segs.length, 3);
  eq('every trade lands in exactly one slice', segs.reduce((a, s) => a + s.n, 0), 30);
  ok('slices are consecutive in time', segs[0].to < segs[1].from && segs[1].to < segs[2].from,
    segs.map(s => s.from + '-' + s.to).join(' | '));
  eq('the first slice is all winners', segs[0].pf, Infinity);
  eq('the last slice is all losers', segs[2].pf, 0);
  eq('slices carry their own win rate', segs[0].rate, 100);

  const wv = JL.wfVerdict(segs, { minTrades: 10 });
  eq('a gate that only works early is not ok', wv.level, 'mixed');
  eq('the passing slices are counted', wv.passed + '/' + wv.total, '1/3');
  ok('and the verdict says the halves hid it', wv.note.indexOf('بيخبّوا') > 0, wv.note);
  ok('the weakest slice is quoted', wv.note.indexOf('0.00') > 0, wv.note);

  // All slices pass -> ok, and the note says no single slice carries the result.
  const allGood = series.map(x => Object.assign({}, x, { r: 2 }));
  eq('a gate that works in every slice is ok',
    JL.wfVerdict(JL.wfSplit(allGood, 3, {}, { minTrades: 10 }), { minTrades: 10 }).level, 'ok');
  eq('an all-win slice counts as a pass, not as infinity trouble',
    JL.wfSplit(allGood, 3, {}, { minTrades: 10 })[0].pass, true);

  const allBad = series.map(x => Object.assign({}, x, { r: -1 }));
  const badV = JL.wfVerdict(JL.wfSplit(allBad, 3, {}, { minTrades: 10 }), { minTrades: 10 });
  eq('a gate that fails everywhere is fail', badV.level, 'fail');
  ok('and says it failed in all of them', badV.note.indexOf('كل الشرائح') > 0, badV.note);

  // A slice too small to judge is excluded, never counted as a pass.
  const thin = JL.wfSplit([tr(1, 2), tr(2, 2), tr(3, 2), tr(4, 2)], 3, {}, { minTrades: 10 });
  ok('a thin slice has no verdict of its own', thin[0].pass === null, String(thin[0].pass));
  const thinV = JL.wfVerdict(thin, { minTrades: 10 });
  eq('with no judgeable slice the answer is sample', thinV.level, 'sample');
  ok('and it says the halves were not enough', thinV.note.indexOf('مش كافيين') > 0, thinV.note);

  eq('an empty backtest has no slices', JL.wfSplit([], 3, {}, {}).length, 0);
  eq('two slices is the floor', JL.wfSplit(series, 1, {}, { minTrades: 1 }).length, 2);

  // Costs reach the slice numbers, like every other PF in the app.
  const costed = JL.wfSplit([tr(1, 2), tr(2, -1), tr(3, 2), tr(4, -1)], 2, { spread: 1 }, { minTrades: 1 });
  ok('slice PF is net of costs', costed[0].pf < 2 && costed[0].pf > 1.5, String(costed[0].pf));

  // The research script and the panel share these functions.
  const fs = require('fs'), path = require('path');
  const script = fs.readFileSync(path.join(__dirname, 'research_walkforward.js'), 'utf8');
  ok('the research script uses the shared slice functions',
    script.indexOf('JL.wfSplit') > 0 && script.indexOf('JL.wfVerdict') > 0, 'research_walkforward.js');
}

/* ---------- 12) the full gate: one verdict for the card, journal and alert ---------- */
{
  const bars = [];
  for (let i = 0; i < 60; i++) bars.push({ t: 1000 + i * 60, o: 100, h: 101, l: 99, c: 100 });
  const mk = (i, r) => ({ t: 1000 + i * 60, r, entry: 100, sl: 95 });
  const base = (o) => Object.assign({ trades: 60, pf: 2, max_dd: 1, minTrades: 40, minPF: 1.2,
    maxDD: 12, recent: { ok: true, pf: 1.9 } }, o || {});

  const good = [];
  for (let i = 0; i < 60; i++) good.push(mk(i, i % 2 === 0 ? 2 : -1));
  const g = JL.gateFull({ base: base(), trades: good, bars, cfg: { spread: 0.3 }, riskUsd: 10 });
  ok('a healthy frame passes every check', g.pass === true, JSON.stringify(g.reasons));
  eq('passing leaves no reasons', g.reasons.length, 0);
  eq('the verdict carries all eight checks', g.checks.length, 8);
  eq('checks have stable ids', g.checks.map(c => c.id).join(','),
    'trades,pf,dd,recent,net,stress,oos,wf');
  near('the verdict prices the backtest net of costs', g.pfNet, 1.83, 0.01);
  near('the verdict prices a doubled spread', g.stressPf, 1.68, 0.01);
  eq('out-of-sample is judged on the second half', g.oos.level, 'ok');
  eq('consecutive slices are judged too', g.wf.level, 'ok');
  eq('the verdict keeps the gross PF for old rows', g.pf, 2);
  const ddBase = base(); delete ddBase.max_dd; ddBase.dd = 3;
  ok('DD is read from the base dd field too',
    JL.gateFull({ base: ddBase, trades: good, bars, cfg: { spread: 0.3 }, riskUsd: 10 }).pass === true);

  const fails = (o, trades) => JL.gateFull(Object.assign({ base: base(o), trades: trades || good,
    bars, cfg: { spread: 0.3 }, riskUsd: 10 }));
  ok('too few trades fail the gate', fails({ trades: 10 }).pass === false);
  ok('too few trades say so', fails({ trades: 10 }).reasons.some(r => r.indexOf('عدد الصفقات') === 0));
  ok('a weak gross PF fails the gate', fails({ pf: 1.1 }).reasons.some(r => r.indexOf('PF خام') === 0));
  ok('too deep a drawdown fails the gate', fails({ max_dd: 13 }).reasons.some(r => r.indexOf('أقصى سحب') === 0));
  ok('a weak recent window fails the gate',
    fails({ recent: { ok: false, pf: 0.9 } }).reasons.some(r => r.indexOf('النافذة الأخيرة') === 0));

  const expensive = JL.gateFull({ base: base(), trades: good, bars, cfg: { spread: 5 }, riskUsd: 10 });
  ok('an expensive broker fails the net check', expensive.reasons.some(r => r.indexOf('PF صافي') === 0));
  const stressed = JL.gateFull({ base: base(), trades: good, bars, cfg: { spread: 0 }, riskUsd: 10,
    stressCfg: { spread: 5 } });
  ok('only the stress check fails when costs double', stressed.pass === false && stressed.reasons.length === 1 &&
    stressed.reasons[0].indexOf('PF تحت تكلفة مضاعفة') === 0, JSON.stringify(stressed.reasons));

  const oosBad = [];
  for (let i = 0; i < 60; i++) oosBad.push(mk(i, i < 30 ? (i % 2 === 0 ? 4 : -1) : -1));
  const ob = JL.gateFull({ base: base(), trades: oosBad, bars, cfg: { spread: 0.3 }, riskUsd: 10 });
  ok('a losing second half fails out-of-sample',
    ob.reasons.some(r => r.indexOf('خارج العيّنة') === 0) && ob.oos.level === 'fail', JSON.stringify(ob.reasons));

  const wfMixed = [];
  for (let i = 0; i < 60; i++) {
    const strong = i < 20 || i >= 40;
    wfMixed.push(mk(i, strong ? (i % 2 === 0 ? 4 : -1) : -1));
  }
  const wm = JL.gateFull({ base: base(), trades: wfMixed, bars, cfg: { spread: 0.3 }, riskUsd: 10 });
  eq('three slices expose the hidden weak stretch', wm.wf.level, 'mixed');
  ok('a mixed walk-forward fails the gate', wm.pass === false &&
    wm.reasons.some(r => r.indexOf('شرائح متتالية') === 0), JSON.stringify(wm.reasons));

  const thin = good.slice(0, 24);
  const th = JL.gateFull({ base: base({ trades: 24, minTrades: 20 }), trades: thin, bars,
    cfg: { spread: 0.3 }, riskUsd: 10 });
  eq('a thin second half is not a pass', th.oos.level, 'sample');
  eq('too few slices are not a pass either', th.wf.level, 'sample');
  ok('a sample frame is refused, not waved through', th.pass === false &&
    th.reasons.some(r => r.indexOf('خارج العيّنة') === 0), JSON.stringify(th.reasons));

  eq('stress doubles a normal spread', JL.stressCost({ spread: 0.3 }).spread, 0.6);
  eq('stress keeps a real spread floor', JL.stressCost({ spread: 0.1 }).spread, 0.6);
  eq('stress doubles commission too', JL.stressCost({ commission: 2 }).commission, 4);

  const fs = require('fs'), path = require('path');
  const pro = fs.readFileSync(path.join(__dirname, '..', 'pro.js'), 'utf8');
  const alert = fs.readFileSync(path.join(__dirname, '..', 'alerts', 'check.js'), 'utf8');
  ok('the app and the cloud alert call the same full gate',
    pro.indexOf('JL.gateFull') > 0 && alert.indexOf('JL.gateFull') > 0, 'pro.js / alerts/check.js');

  near('the gate reports out-of-sample net R', g.oosNet,
    JL.netPf(JL.oosTrades(good, bars[30].t, true), { spread: 0.3 }, { riskUsd: 10 }).net, 1e-9);
  ok('a losing second half shows as negative OOS R', ob.oosNet < 0, String(ob.oosNet));
}

/* ---------- 13) inside the trade: MAE/MFE and AI level verdict ---------- */
{
  const jt = (o) => Object.assign({ id: 'j', tf: 'H4', side: 'BUY', entry: 100, stop: 95, tp: 110, rr: 2,
    lots: 0.01, riskAt: 10, bf: 1, barT: 100, lastBarT: 100, entered: false, status: 'pending',
    r: null, pnl: null, closedAt: null }, o || {});
  const bar2 = (t, h, l) => ({ t, h, l, c: (h + l) / 2 });

  const b1 = jt();
  JL.judgeStep(b1, [bar2(160, 104, 98)], { H4: 3 });
  eq('the entry bar does not invent excursions', [b1.mae, b1.mfe], [0, 0]);
  JL.judgeStep(b1, [bar2(220, 106, 97)], { H4: 3 });
  eq('adverse and favourable travel are measured in R', [b1.mae, b1.mfe], [-0.6, 1.2]);
  JL.judgeStep(b1, [bar2(280, 111, 99)], { H4: 3 });
  eq('a winner records the target as its best excursion',
    [b1.status, b1.mae, b1.mfe], ['win', -0.6, 2]);

  const b2 = jt();
  JL.judgeStep(b2, [bar2(160, 104, 98)], { H4: 3 });
  JL.judgeStep(b2, [bar2(220, 110, 95)], { H4: 3 });
  eq('a bar that hits both levels is a loss, not a lucky win',
    [b2.status, b2.r, b2.mae, b2.mfe], ['loss', -1, -1, 0]);

  const s1 = jt({ side: 'SELL', entry: 100, stop: 105, tp: 90 });
  JL.judgeStep(s1, [bar2(160, 102, 97)], { H4: 3 });
  JL.judgeStep(s1, [bar2(220, 103, 94)], { H4: 3 });
  eq('SELL excursions have the right sign', [s1.mae, s1.mfe], [-0.6, 1.2]);
  JL.judgeStep(s1, [bar2(280, 101, 89)], { H4: 3 });
  eq('a SELL winner records the target as its best excursion',
    [s1.status, s1.mfe], ['win', 2]);

  const e1 = jt();
  JL.judgeStep(e1, [bar2(160, 99.5, 98.5)], { H4: 1 });
  eq('an untriggered trade expires without excursions',
    [e1.status, e1.mae, e1.mfe], ['expired', null, null]);

  const mkEx = (r, mae, mfe) => ({ status: r > 0 ? 'win' : 'loss', r: r, mae: mae, mfe: mfe });
  const exSet = [];
  for (let i = 0; i < 3; i++) exSet.push(mkEx(-1, -1, 1.5));
  for (let i = 0; i < 2; i++) exSet.push(mkEx(-1, -1, 0.2));
  for (let i = 0; i < 4; i++) exSet.push(mkEx(2, -0.6, 2));
  exSet.push(mkEx(2, -0.1, 2));
  const exs = JL.excursionStats(exSet);
  eq('excursion stats count both sides', [exs.n, exs.losers, exs.winners], [10, 5, 5]);
  eq('losers that first reached +1R are counted', [exs.losersTo1R, exs.losersTo1RPct], [3, 60]);
  eq('winners that dipped are counted', [exs.winnersDipped, exs.winnersDippedPct], [4, 80]);
  eq('excursion stats stay a sample under 20 trades', exs.enough, false);
  ok('the sample note asks for more trades', exs.note.indexOf('20') >= 0, exs.note);
  near('average MFE is in R', exs.mfe, 1.49, 0.01);
  near('average MAE is in R', exs.mae, -0.75, 0.01);
  eq('median handles even counts', JL.median([1, 3]), 2);
  eq('median handles odd counts', JL.median([1, 2, 9]), 2);
  const exb = JL.excursionStats(exSet.concat(exSet));
  eq('20 trades are enough to read the verdict', exb.enough, true);
  ok('a far target is called out', exb.note.indexOf('الهدف بعيد') >= 0, exb.note);
  eq('an empty journal has no excursions', JL.excursionStats([]).n, 0);

  const lvAi = JL.levelVerdict({ n: 10, net: 20 }, { n: 10, net: 5 });
  eq('the AI can win the comparison', [lvAi.enough, lvAi.better], [true, 'ai']);
  near('the comparison is net R per trade', lvAi.aiPer, 2);
  eq('the rules can win too', JL.levelVerdict({ n: 10, net: 2 }, { n: 10, net: 8 }).better, 'rules');
  eq('a tiny difference is not a verdict',
    JL.levelVerdict({ n: 10, net: 10 }, { n: 10, net: 9.6 }).better, null);
  eq('the comparison waits for samples', JL.levelVerdict({ n: 9, net: 20 }, { n: 10, net: 1 }).enough, false);

  // The live proof line behind every recommendation: closed trades, real vs gate performance.
  const mk = (r, status, gatePf) => ({ r: r, status: status, gatePf: gatePf });
  const mkWin = (gatePf) => mk(2, 'win', gatePf);
  const empty = JL.proofProgress([]);
  eq('an empty journal is a small sample with no proof yet', [empty.n, empty.enough, empty.level, empty.text],
    [0, false, 'sample', 'لسا مفيش صفقات مغلقة في السجل']);
  const small = JL.proofProgress([mkWin(2), mkWin(2), mkWin(2)]);
  eq('a short journal is labelled as a small sample', [small.level, small.enough], ['sample', false]);
  const okP = JL.proofProgress(Array.from({ length: 30 }, () => mkWin(2)));
  eq('thirty winning trades on the gate average are enough', [okP.n, okP.enough, okP.level],
    [30, true, 'ok']);
  const failP = JL.proofProgress(Array.from({ length: 30 }, () => mk(-1, 'loss', 2)));
  eq('thirty losing trades are a fail, not a watch', [failP.level, failP.note.indexOf('سال') >= 0], ['fail', true]);
  const watchP = JL.proofProgress([
    ...Array.from({ length: 30 }, () => mk(2, 'win', 2)),
    ...Array.from({ length: 30 }, () => mk(-1.5, 'loss', 2)),
  ]);
  eq('a real PF under the gate average is a watch', [watchP.level, watchP.n], ['watch', 60]);
}

console.log(fail ? '' : 'OK: all ' + pass + ' checks passed');
if (fail) {
  console.log('FAIL: ' + fail + ' of ' + (pass + fail) + ' checks failed');
  problems.forEach(p => console.log('  - ' + p));
  process.exit(1);
}
