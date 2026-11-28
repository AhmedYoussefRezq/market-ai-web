const CACHE = 'market-ai-web-v31';
// Relative to the service worker scope so it works on GitHub project Pages (/repo/).
const ASSETS = ['./index.html', './pro.html', './style.css', './pro.css', './app.js',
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

// Same session rules as the app's session chip: Sun 22:00 → Fri 21:00 UTC,
// with the daily 21:00–22:00 break. No alerts while the market is closed.
const SESSION_OPEN_MIN = 22 * 60, SESSION_CLOSE_MIN = 21 * 60;
function marketOpenAt(ms) {
  const d = new Date(ms), day = d.getUTCDay();
  const m = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  if (day === 6) return false;                            // Saturday
  if (day === 5 && m >= SESSION_CLOSE_MIN) return false;   // after Friday close
  if (day === 0 && m < SESSION_OPEN_MIN) return false;     // before Sunday open
  if (m >= SESSION_CLOSE_MIN && m < SESSION_OPEN_MIN) return false; // daily break
  return true;
}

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
      const cl = (Array.isArray(rows) ? rows : [])
        .filter(k => Math.floor(Number(k[0])/1000) < cut)
        .map(k => Number(k[4])).filter(x => isFinite(x));
      if (cl.length < 60) return;
      const ema = p => { const k = 2/(p+1); let e = cl[0]; for (let i=1;i<cl.length;i++) e = cl[i]*k + e*(1-k); return e; };
      const p = 14; let g = 0, l = 0;
      for (let i=1;i<=p;i++) { const diff = cl[i]-cl[i-1]; g += Math.max(diff,0); l += Math.max(-diff,0); }
      g /= p; l /= p;
      let rsi = l === 0 ? 100 : 100 - 100/(1+g/l), prev;
      for (let i=p+1;i<cl.length;i++) {
        const diff = cl[i]-cl[i-1];
        g = (g*(p-1)+Math.max(diff,0))/p; l = (l*(p-1)+Math.max(-diff,0))/p;
        prev = rsi; rsi = l === 0 ? 100 : 100 - 100/(1+g/l);
      }
      const up = prev <= 50 && rsi > 50, dn = prev >= 50 && rsi < 50;
      const e20 = ema(20), e50 = ema(50);
      const bias = up && e20 > e50 ? 'BUY' : dn && e20 < e50 ? 'SELL' : 'WAIT';
      if (bias === 'WAIT') return;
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
