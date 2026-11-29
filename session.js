/* Gold market session rules — single source of truth for pro.js and sw.js.
   Loaded as a classic script by pro.html and via importScripts() by sw.js. */
(function (root) {
  var OPEN_MIN = 22 * 60;   // Sunday 22:00 UTC the week opens
  var CLOSE_MIN = 21 * 60;  // Friday 21:00 UTC the week closes; daily break too

  function sessionStateAt(ms) {
    var d = new Date(ms), day = d.getUTCDay();
    var m = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
    if (day === 6) return false;                            // السبت
    if (day === 5 && m >= CLOSE_MIN) return false;           // الجمعة بعد الغلق
    if (day === 0 && m < OPEN_MIN) return false;             // الحد قبل الافتتاح
    if (m >= CLOSE_MIN && m < OPEN_MIN) return false;        // الاستراحة اليومية
    return true;
  }

  // Bars whose opening time falls in a closed window never traded on the gold market,
  // so the gate and the signal ignore them. ATR still comes from the full series.
  function marketBars(cs) {
    if (!Array.isArray(cs)) return [];
    var out = [];
    for (var i = 0; i < cs.length; i++) if (cs[i] && sessionStateAt(cs[i].t * 1000)) out.push(cs[i]);
    return out;
  }

  var api = { OPEN_MIN: OPEN_MIN, CLOSE_MIN: CLOSE_MIN, sessionStateAt: sessionStateAt, marketBars: marketBars };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.MarketSession = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
