importScripts('./session.js', './strategy.js');

const CACHE = 'market-ai-web-v106';
// Relative to the service worker scope so it works on GitHub project Pages (/repo/).
const ASSETS = ['./index.html', './pro.html', './style.css', './pro.css', './session.js', './strategy.js', './history.js', './smc.js', './app.js', './journal_logic.js',
  './pro.js', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './apple-touch-icon.png', './data/market.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
// Data caches the app and this worker share must survive worker updates.
const DATA_CACHES = ['market-ai-gate-v1', 'market-ai-signals-v1'];
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys
      .filter(k => k !== CACHE && !DATA_CACHES.includes(k))
      .map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Session hours come from the shared rules in session.js (same ones the chip uses).
const marketOpenAt = ms => MarketSession.sessionStateAt(ms);

// Background coarse check (no API keys in SW): rule-based filter only.
// Reads LIVE Binance candles (never the static history file), so a stale file
// can no longer trigger an old signal. Notifies the user to open the app.
self.addEventListener('periodicsync', event => {
  if (event.tag !== 'market-ai-check') return;
  event.waitUntil((async () => {
    try {
      if (!marketOpenAt(Date.now())) return;
      const res = await fetch('https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=1d&limit=500', { cache: 'no-store' });
      if (!res.ok) return;
      const rows = await res.json();
      const step = 86400, cut = Math.floor(Date.now()/1000/step)*step;
      // closed daily candles only — the forming bar is rewritten on every tick
      // Same strategy module the app and the Actions script use (no local RSI copy).
      const cs = (Array.isArray(rows) ? rows : [])
        .filter(k => Math.floor(Number(k[0])/1000) < cut)
        .map(k => ({ t: Math.floor(Number(k[0])/1000), o: +k[1], h: +k[2], l: +k[3], c: +k[4] }))
        .filter(x => [x.o, x.h, x.l, x.c].every(isFinite));
      if (cs.length < STRAT.slow + 3) return;
      // Bars that opened while the gold market was shut never trade; ATR stays on the
      // full series so the alert levels match the app's.
      const bars = MarketSession.marketBars(cs);
      if (bars.length < STRAT.slow + 3) return;
      const sig = strategySignal(bars, atrLookup(cs));
      if (!sig) return;
      const bias = sig.bias;
      // Never alert on a setup the app's own gate rejected (or one older than 48h).
      let gate = null;
      try {
        const gc = await caches.open('market-ai-gate-v1');
        const txt = await gc.match('gates').then(x => x && x.text());
        gate = txt ? (JSON.parse(txt).D1 || null) : null;
      } catch (e) {}
      if (!gate || gate.pass !== true || (Date.now() - (gate.at || 0)) > 48*3600*1000) return;
      const cache = await caches.open('market-ai-signals-v1');
      const old = await cache.match('signal').then(x => x && x.text()).catch(() => null);
      if (old === bias) return;
      await cache.put('signal', new Response(bias));
      await self.registration.showNotification('Market AI Pro — فرصة محتملة', {
        body: 'XAUUSD / D1 · إشارة '+bias+' (الإعداد مقبول في بوابة الباكتيست) — افتح التطبيق للتأكيد',
        icon: 'icon-192.png', tag: 'market-ai-bg', data: { url: './pro.html' }
      });
    } catch (e) {}
  })());
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(list => {
    const found = list.find(c => c.url.includes('pro.html'));
    return found ? found.focus() : self.clients.openWindow('./pro.html');
  }));
});

// Network-first for every same-origin GET: fresh files/data when online, cached copy offline.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req).then(r => {
      if (r && r.status === 200) {
        const copy = r.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return r;
    }).catch(() => caches.match(req).then(hit => {
      if (hit) return hit;
      if (req.mode === 'navigate') return caches.match('./pro.html');
      return Response.error();
    }))
  );
});
