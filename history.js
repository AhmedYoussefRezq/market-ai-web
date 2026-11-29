/* Decoder for the saved price history (data/history/*.json) — one reader for the
   app, the alert runner and the verification script.

   v2 keeps every bar as integer cents in a single delta stream and drops the
   per-bar timestamp (bars sit on a fixed grid with a few documented gaps), which
   is ~60% smaller than the [t,o,h,l,c] rows and decodes to exactly the same
   candles. Legacy files (plain arrays) still load, so older symbols keep working. */
(function (root) {
  function fromBars(rows) {
    return rows.map(function (a) { return { t: a[0], o: a[1], h: a[2], l: a[3], c: a[4] }; });
  }

  function decodeSeries(entry) {
    if (!entry) return [];
    if (Array.isArray(entry)) return fromBars(entry);       // legacy layout
    var n = entry.n | 0, px = entry.px || [];
    if (!n || px.length < n * 4) return [];
    var step = entry.step || 3600, skip = {};
    (entry.skip || []).forEach(function (g) { skip[g[0]] = g[1]; });
    // p = decimals kept by the file (2 for gold cents, 4 for Yahoo quotes).
    var scale = Math.pow(10, entry.p == null ? 2 : entry.p);
    var out = new Array(n), t = entry.t0, acc = 0;
    for (var i = 0; i < n; i++) {
      if (i) t += skip[i] || step;
      var o = (acc += px[i * 4]) / scale;
      var h = (acc += px[i * 4 + 1]) / scale;
      var l = (acc += px[i * 4 + 2]) / scale;
      var c = (acc += px[i * 4 + 3]) / scale;
      out[i] = { t: t, o: o, h: h, l: l, c: c };
    }
    return out;
  }

  // v2 files keep their series under `series`; legacy ones use the timeframe name.
  function candles(file, tf) {
    if (!file) return [];
    if (file.series && file.series[tf]) return decodeSeries(file.series[tf]);
    if (file[tf]) return decodeSeries(file[tf]);
    return [];
  }

  var api = { candles: candles, decodeSeries: decodeSeries };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.HistoryData = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
