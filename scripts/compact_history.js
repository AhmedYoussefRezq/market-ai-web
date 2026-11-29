#!/usr/bin/env node
/* Rewrite a saved history file in the compact v2 layout.

   node scripts/compact_history.js [path]        (default: data/history/XAUUSD.json)

   Prices become integer cents in one delta stream and timestamps follow the bar
   grid with a `skip` list for the gaps, which removes most of the file size. The
   script decodes its own output and compares every candle with the original
   before writing, so a lossy encode can never reach the repo. */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const ROOT = path.join(__dirname, '..');
const { candles, decodeSeries } = require(path.join(ROOT, 'history.js'));

const STEPS = { M15: 900, M30: 1800, H1: 3600, H4: 14400, D1: 86400 };

// Smallest number of decimals that reproduces every price exactly (gold needs 2,
// equity/FX quotes from Yahoo carry 4).
function precisionOf(bars) {
  for (let p = 0; p <= 4; p++) {
    const s = Math.pow(10, p);
    let ok = true;
    for (const b of bars) {
      for (const v of [b.o, b.h, b.l, b.c]) if (Math.round(v * s) / s !== v) { ok = false; break; }
      if (!ok) break;
    }
    if (ok) return p;
  }
  return 4;
}

function encodeSeries(bars, step) {
  const p = precisionOf(bars), scale = Math.pow(10, p), px = [], skip = [];
  let prev = 0, prevT = 0;
  bars.forEach((b, i) => {
    if (i) { const dt = b.t - prevT; if (dt !== step) skip.push([i, dt]); }
    prevT = b.t;
    for (const v of [b.o, b.h, b.l, b.c]) {
      const unit = Math.round(v * scale);
      px.push(unit - prev);
      prev = unit;
    }
  });
  return { t0: bars.length ? bars[0].t : 0, n: bars.length, step, p, skip, px };
}

function pack(file) {
  const out = {
    v: 2,
    symbol: file.symbol || null,
    generated_at: file.generated_at || null,
    source: file.source || null,
    series: {},
  };
  for (const tf of Object.keys(STEPS)) {
    const bars = candles(file, tf);
    if (bars.length) out.series[tf] = encodeSeries(bars, STEPS[tf]);
  }
  return out;
}

function same(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.t !== y.t || x.o !== y.o || x.h !== y.h || x.l !== y.l || x.c !== y.c) return false;
  }
  return true;
}

function main() {
  const target = process.argv[2] || path.join(ROOT, 'data/history/XAUUSD.json');
  const before = fs.readFileSync(target);
  const file = JSON.parse(before.toString('utf8'));
  const packed = pack(file);

  // Never write anything that does not decode back to the exact same candles.
  let bars = 0;
  for (const tf of Object.keys(packed.series)) {
    const original = candles(file, tf), back = decodeSeries(packed.series[tf]);
    if (!same(original, back)) {
      console.error(`${tf}: round trip mismatch — nothing written`);
      process.exit(1);
    }
    bars += back.length;
    console.log(`${tf}: ${back.length} bars · ${JSON.stringify(packed.series[tf]).length} bytes ` +
      `(gzip ${zlib.gzipSync(Buffer.from(JSON.stringify(packed.series[tf]))).length})`);
  }

  const text = JSON.stringify(packed);
  fs.writeFileSync(target, text);
  const gz = zlib.gzipSync(Buffer.from(text), { level: 9 }).length;
  console.log(`${path.relative(ROOT, target)}: ${before.length} -> ${text.length} bytes ` +
    `(${(100 - text.length / before.length * 100).toFixed(1)}% smaller) · ${bars} bars · ` +
    `gzip ${(before.length && gz ? gz : 0)} bytes`);
}

module.exports = { encodeSeries, pack, same, precisionOf };

if (require.main === module) main();
