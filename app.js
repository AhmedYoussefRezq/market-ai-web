/* Market AI — static GitHub Pages app. Keys stay in this browser only. */

const LS_KEY = 'market-ai-providers-v1';
const CACHE_KEY = 'market-ai-cache-v1';
const MAX_MODELS = 30;

const SYMBOLS = {
  XAUUSD: {label:'Gold / الذهب', yahoo:'GC=F', query:'gold price XAUUSD', kind:'metal'},
  XAGUSD: {label:'Silver / الفضة', yahoo:'SI=F', query:'silver price XAGUSD', kind:'metal'},
  EURUSD: {label:'EUR/USD', yahoo:'EURUSD=X', query:'EUR USD forex', kind:'forex'},
  GBPUSD: {label:'GBP/USD', yahoo:'GBPUSD=X', query:'GBP USD forex', kind:'forex'},
  USDJPY: {label:'USD/JPY', yahoo:'USDJPY=X', query:'USD JPY forex', kind:'forex'},
  BTCUSD: {label:'Bitcoin', yahoo:'BTC-USD', query:'Bitcoin BTC price', kind:'crypto'},
  ETHUSD: {label:'Ethereum', yahoo:'ETH-USD', query:'Ethereum ETH price', kind:'crypto'},
  US500: {label:'S&P 500', yahoo:'^GSPC', query:'S&P 500 stock market', kind:'index'},
  US30: {label:'Dow Jones', yahoo:'^DJI', query:'Dow Jones stock market', kind:'index'},
  NAS100: {label:'Nasdaq', yahoo:'^IXIC', query:'Nasdaq stock market', kind:'index'},
  VIX: {label:'Volatility VIX', yahoo:'^VIX', query:'VIX volatility market', kind:'index'},
  DXY: {label:'US Dollar Index', yahoo:'DX-Y.NYB', query:'US dollar index DXY', kind:'macro'},
  US10Y: {label:'US 10Y yield', yahoo:'^TNX', query:'US treasury yields', kind:'macro'},
  WTI: {label:'WTI Oil', yahoo:'CL=F', query:'crude oil price', kind:'energy'}
};
const MACRO = ['DXY','US10Y','VIX','US500','BTCUSD','WTI'];
const INTERVALS = {
  M15:['15m','1mo',1], M30:['30m','1mo',1], H1:['60m','3mo',1],
  H4:['60m','3mo',4], D1:['1d','1y',1]
};
const TEMPLATES = [
  {name:'groq', base_url:'https://api.groq.com/openai/v1', model:'openai/gpt-oss-120b', api_key:'', enabled:true},
  {name:'gemini', base_url:'https://generativelanguage.googleapis.com/v1beta/openai', model:'gemini-3.5-flash-lite', api_key:'', enabled:true},
  {name:'xai', base_url:'https://api.x.ai/v1', model:'grok-4.7', api_key:'', enabled:true},
  {name:'mistral', base_url:'https://api.mistral.ai/v1', model:'mistral-small-latest', api_key:'', enabled:true},
  {name:'cerebras', base_url:'https://api.cerebras.ai/v1', model:'gpt-oss-120b', api_key:'', enabled:true},
  {name:'huggingface', base_url:'https://router.huggingface.co/v1', model:'openai/gpt-oss-120b', api_key:'', enabled:true},
  {name:'openai', base_url:'https://api.openai.com/v1', model:'gpt-4o-mini', api_key:'', enabled:true},
  {name:'custom', base_url:'', model:'', api_key:'', enabled:true}
];
// One key from these providers can drive several models in parallel.
const FREE_MODEL_SETS = {
  groq:{label:'Groq', base:'https://api.groq.com/openai/v1', models:[
    'openai/gpt-oss-120b','openai/gpt-oss-20b','qwen/qwen3.8-27b','allam-2-7b'
  ]},
  cerebras:{label:'Cerebras', base:'https://api.cerebras.ai/v1', models:[
    'gpt-oss-120b','qwen-3.8-27b'
  ]},
  gemini:{label:'Google Gemini', base:'https://generativelanguage.googleapis.com/v1beta/openai', models:[
    'gemini-3.5-flash-lite','gemini-3.1-flash-lite','gemini-3.8-flash','gemini-4-hydrogen'
  ]},
  // xAI has no free tier: every completed request is billed on the user's own key.
  xai:{label:'Grok (xAI) — مدفوع', base:'https://api.x.ai/v1', paid:true, models:[
    'grok-4.7','grok-4.3','grok-4.20-0309-non-reasoning'
  ]},
  huggingface:{label:'Hugging Face', base:'https://router.huggingface.co/v1', models:[
    'openai/gpt-oss-120b','Qwen/Qwen3.8-27B','deepseek-ai/DeepSeek-V4.1-Flash-1017',
    'meta-llama/Llama-3.1-8B-Instruct'
  ]},
  mistral:{label:'Mistral', base:'https://api.mistral.ai/v1', models:[
    'mistral-small-latest','mistral-medium-latest','mistral-large-latest'
  ]}
};

const SYSTEM_PROMPT = `You are a disciplined institutional multi-asset trade analyst.
You receive REAL market data: price candles, indicators, macro instruments and news headlines.
Use ONLY the supplied data. Never invent prices, news or facts.
Study trend, momentum, volatility, support/resistance, macro risk and news together.
If signals conflict or news risk is high, choose WAIT. Never claim certainty.
Entry must be a realistic zone near the current price. Stop loss must be sensible.
Return ONLY one valid JSON object:
{"bias":"BUY"|"SELL"|"WAIT","confidence":0-100,"thesis":"2-3 short sentences",
"key_factors":["f1","f2","f3"],"news_impact":"short assessment",
"entry_zone":[low,high],"stop_loss":number or null,"take_profit":[tp1,tp2],
"risk_reward":number or null,"invalidation":"short condition",
"wait_conditions":"what must happen before entering or empty","time_horizon":"short label",
"risk_note":"short warning"}`;

/* ---------- helpers ---------- */
function esc(s){ return String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmt(v){ return (v===null||v===undefined||v==='')?'-':String(v); }
function el(id){ return document.getElementById(id); }
function err(msg){
  const n=el('err'); if(n) n.textContent = msg || '';
  const q=el('quickMsg'); if(q) q.textContent = msg || '';
  if(!n && !q) console.warn(msg);
}

async function getJSON(url, ms=20000){
  const ctl = new AbortController();
  const t = setTimeout(()=>ctl.abort(), ms);
  try{ const r = await fetch(url,{signal:ctl.signal, cache:'no-store'}); if(!r.ok) throw new Error('HTTP '+r.status); return await r.json(); }
  finally{ clearTimeout(t); }
}
async function getText(url, ms=20000){
  const ctl = new AbortController();
  const t = setTimeout(()=>ctl.abort(), ms);
  try{ const r = await fetch(url,{signal:ctl.signal, cache:'no-store'}); if(!r.ok) throw new Error('HTTP '+r.status); return await r.text(); }
  finally{ clearTimeout(t); }
}
function viaProxy(url){ return 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url); }
// Several free CORS bridges — try them in order so a single outage doesn't break the site.
const PROXIES = [
  u => viaProxy(u),
  u => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u),
  u => 'https://api.allorigins.win/get?url=' + encodeURIComponent(u)
];
async function fetchViaProxies(url, kind='json', ms=10000){
  const errors=[];
  for(const make of PROXIES){
    try{
      const target=make(url);
      let txt;
      if(target.includes('allorigins.win/get')){
        const d=await getJSON(target,ms);
        txt=d.contents;
        if(!txt) throw new Error('empty response');
      }else{
        txt=await getText(target,ms);
      }
      return kind==='json'?JSON.parse(txt):txt;
    }catch(e){ errors.push(String(e.message||e).slice(0,80)); }
  }
  throw new Error('proxies failed: '+errors.join(' | '));
}

/* ---------- storage ---------- */
function providers(){
  try{ return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); }catch(e){ return []; }
}
function saveProviders(list){
  try{ localStorage.setItem(LS_KEY, JSON.stringify(list)); return true; }
  catch(e){ err('مش قادر أحفظ في المتصفح: '+(e && e.message ? e.message : e)+'. جرّب تبويب عادي مش وضع خاص، وامسح بيانات الموقع لو ممتلئة.'); return false; }
}
function cacheGet(key){
  try{ const c = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); const hit = c[key]; if(hit && Date.now()-hit.t < 15*60*1000) return hit.v; }catch(e){}
  return null;
}
function cacheSet(key,value){
  try{ const c = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}'); c[key]={t:Date.now(),v:value}; localStorage.setItem(CACHE_KEY, JSON.stringify(c)); }catch(e){}
}

/* ---------- provider UI ---------- */
function renderProviders(){
  const list = providers();
  const kc=el('keyCount'), mc=el('modelCount'), pl=el('providerList');
  if(kc) kc.textContent = new Set(list.filter(p=>p.api_key).map(p=>p.api_key)).size;
  if(mc) mc.textContent = list.filter(p=>p.api_key&&p.enabled&&p.base_url&&p.model).length;
  if(!pl) return;
  pl.innerHTML = list.length ? list.map(p=>`
    <div class="provider"><b>${esc(p.name)}</b> <span class="tiny">${esc(p.model)}</span>
      <div class="tiny">${p.api_key?'المفتاح محفوظ':'مفيش مفتاح'} · ${p.enabled?'مفعّل':'متوقف'}</div>
      <div class="row"><button class="mini" onclick="toggleProvider('${esc(p.name)}')">${p.enabled?'إيقاف':'تفعيل'}</button>
      <button class="mini danger" onclick="removeProvider('${esc(p.name)}')">حذف</button></div>
    </div>`).join('') : '<p class="note">مفيش مزودين. اضغط «أضف قوالب المزودين المجانيين».</p>';
}
function toggleSettings(){ const s=el('settings'); s.style.display = s.style.display==='none'?'block':'none'; }
function addTemplates(){
  const list = providers();
  TEMPLATES.forEach(t=>{ if(!list.some(p=>p.name===t.name)) list.push({...t}); });
  saveProviders(list); renderProviders();
}
// Expand one saved key into every free model that provider currently offers.
function addFreeModels(source){
  const set = FREE_MODEL_SETS[source];
  if(!set) return;
  const list = providers();
  const owner = list.find(p=>p.name.toLowerCase()===source);
  if(!owner || !owner.api_key){ err('ضيف مفتاح '+set.label+' الأول في خانة المزود، وبعدين اضغط الزر.'); return; }
  const base = (owner.base_url || set.base).replace(/\/$/,'');
  let added = 0;
  set.models.forEach(model=>{
    if(list.some(p=>p.model===model && (p.base_url||'').replace(/\/$/,'')===base)) return;
    const name = source+'-'+model.split('/').pop().replace(/[^a-z0-9._-]/gi,'-');
    list.push({name,base_url:base,model,api_key:owner.api_key,enabled:true});
    added++;
  });
  saveProviders(list); renderProviders();
  err(added ? `اتضافت ${added} نماذج من ${set.label}${set.paid?' (كل طلب بيتحسب على مفتاحك)':' — كلهم هيحللوا بالتوازي'}.` : `كل نماذج ${set.label} موجودة بالفعل.`);
}
// Save a key and expand all free models for that provider.
function showSaveStatus(){
  const list = providers();
  const keys = new Set(list.filter(p=>p.api_key).map(p=>p.api_key)).size;
  const models = list.filter(p=>p.api_key&&p.enabled&&p.base_url&&p.model).length;
  err(keys ? `الحفظ شغال ✅ ${keys} مفتاح / ${models} نموذج محفوظين في هذا المتصفح.` : 'لسه مفيش مفتاح محفوظ في هذا المتصفح.');
}
function saveProvider(){
  const name = el('pName').value.trim();
  const base_url = el('pUrl').value.trim().replace(/\/$/,'');
  const model = el('pModel').value.trim();
  const key = el('pKey').value.trim();
  if(!name || !base_url || !model){ err('لازم الاسم والـ Base URL والموديل'); return; }
  const list = providers();
  const i = list.findIndex(p=>p.name.toLowerCase()===name.toLowerCase());
  const item = i>=0 ? list[i] : {name,api_key:'',enabled:true};
  item.base_url=base_url; item.model=model; if(key) item.api_key=key;
  if(i>=0) list[i]=item; else list.push(item);
  saveProviders(list); el('pKey').value=''; err(''); renderProviders();
}
function toggleProvider(name){ const list=providers(); const p=list.find(x=>x.name===name); if(p) p.enabled=!p.enabled; saveProviders(list); renderProviders(); }
function removeProvider(name){ if(!confirm('حذف '+name+'؟')) return; saveProviders(providers().filter(p=>p.name!==name)); renderProviders(); }

/* ---------- market data ---------- */
function resample(candles, factor){
  if(factor<=1 || !candles.length) return candles;
  const out=[];
  for(let i=0;i<candles.length;i+=factor){
    const g=candles.slice(i,i+factor); if(!g.length) continue;
    out.push({t:g[0].t,o:g[0].o,h:Math.max(...g.map(x=>x.h)),l:Math.min(...g.map(x=>x.l)),c:g[g.length-1].c,v:g.reduce((a,x)=>a+x.v,0)});
  }
  return out;
}
async function fetchCandles(symbol, interval){
  const cacheKey = 'c:'+symbol+':'+interval;
  const hit = cacheGet(cacheKey); if(hit) return hit;
  const [yi, range, factor] = INTERVALS[interval] || INTERVALS.H1;
  let candles = [];
  for(const host of ['query1','query2']){
    try{
      const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(SYMBOLS[symbol].yahoo)}?range=${range}&interval=${yi}&includePrePost=false`;
      const data = await fetchViaProxies(url, 'json', 12000);
      const res = ((data.chart||{}).result||[])[0];
      if(res && res.timestamp){
        const q = ((res.indicators||{}).quote||[])[0] || {};
        const closes=q.close||[], opens=q.open||[], highs=q.high||[], lows=q.low||[], vols=q.volume||[];
        res.timestamp.forEach((ts,i)=>{
          const c = Number(closes[i]); if(!isFinite(c)) return;
          candles.push({t:ts,o:Number(opens[i]??c),h:Number(highs[i]??Math.max(Number(opens[i]??c),c)),
            l:Number(lows[i]??Math.min(Number(opens[i]??c),c)),c,v:Number(vols[i]||0)});
        });
        candles = resample(candles, factor);
      }
    }catch(e){ /* try next host / fallback below */ }
    if(candles.length) break;
  }
  if(!candles.length){
    try{
      if(symbol==='BTCUSD'||symbol==='ETHUSD'){
        const pair = symbol==='BTCUSD'?'BTCUSDT':'ETHUSDT';
        const rows = await getJSON(`https://api.binance.com/api/v3/klines?symbol=${pair}&interval=1h&limit=100`,20000);
        candles = rows.map(r=>({t:Math.floor(r[0]/1000),o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[5]}));
      }else{
        const sym = symbol==='XAUUSD'?'XAU':symbol==='XAGUSD'?'XAG':null;
        if(sym){
          const d = await getJSON(`https://api.gold-api.com/price/${sym}`,15000);
          const p = Number(d.price);
          if(isFinite(p)) candles=[{t:Math.floor(Date.now()/1000),o:p,h:p,l:p,c:p,v:0}];
        }
      }
    }catch(e){}
  }
  if(candles.length) cacheSet(cacheKey,candles);
  return candles;
}
function ema(vals,p){ if(!vals.length) return null; const k=2/(p+1); let e=vals[0]; for(let i=1;i<vals.length;i++) e=vals[i]*k+e*(1-k); return e; }
function sma(vals,p){ return vals.length<p?null:vals.slice(-p).reduce((a,b)=>a+b,0)/p; }
function rsi(vals,p=14){ if(vals.length<=p) return null; let g=0,l=0; for(let i=vals.length-p;i<vals.length;i++){ const d=vals[i]-vals[i-1]; g+=Math.max(d,0); l+=Math.max(-d,0); } if(l===0) return 100; return 100-100/(1+(g/p)/(l/p)); }
function atr(cs,p=14){ if(cs.length<=p) return null; let s=0; for(let i=cs.length-p;i<cs.length;i++){ const c=cs[i], prev=cs[i-1].c; s+=Math.max(c.h-c.l,Math.abs(c.h-prev),Math.abs(c.l-prev)); } return s/p; }
function stoch(cs,p=14){ if(cs.length<p) return null; const w=cs.slice(-p), hi=Math.max(...w.map(x=>x.h)), lo=Math.min(...w.map(x=>x.l)); return hi===lo?50:100*(w[w.length-1].c-lo)/(hi-lo); }
function indicators(cs){
  if(!cs.length) return {};
  const cl=cs.map(c=>c.c), last=cl[cl.length-1], prev=cl[cl.length-2]??last;
  const m20=sma(cl,20), sd = cl.length>=20 ? Math.sqrt(cl.slice(-20).reduce((a,x)=>a+(x-cl.slice(-20).reduce((b,y)=>b+y,0)/20)**2,0)/20) : 0;
  const e20=ema(cl,20), e50=ema(cl,50), s50=sma(cl,50);
  const a=atr(cs), r=rsi(cl), st=stoch(cs);
  return {last:+last.toFixed(4),previous:+prev.toFixed(4),change_pct:+(((last-prev)/prev)*100).toFixed(3),
    ema20:e20?+e20.toFixed(4):null, ema50:e50?+e50.toFixed(4):null, sma200:sma(cl,200)?+sma(cl,200).toFixed(4):null,
    rsi14:r===null?null:+r.toFixed(1), atr14:a?+a.toFixed(4):null, atr_pct:a?+((a/last)*100).toFixed(3):null,
    bb_upper:m20?+(m20+2*sd).toFixed(4):null, bb_lower:m20?+(m20-2*sd).toFixed(4):null,
    stoch_k:st===null?null:+st.toFixed(1), high20:+Math.max(...cs.slice(-20).map(x=>x.h)).toFixed(4),
    low20:+Math.min(...cs.slice(-20).map(x=>x.l)).toFixed(4), bars:cs.length,
    trend: (e20&&s50)?(e20>s50&&last>e20?'bullish':e20<s50&&last<e20?'bearish':'mixed'):'unknown'};
}
/* ---------- rule-based strategy + real backtest: see strategy.js ---------- */
const HISTORY_CACHE = {};
// One download per symbol: D1/H4/H1 decode the same file, so the parallel gate run
// must not pull it three times.
const HISTORY_FILE = {};
function historyJSON(symbol){
  if(!HISTORY_FILE[symbol])
    HISTORY_FILE[symbol]=getJSON('data/history/'+symbol+'.json',25000).catch(()=>null);
  return HISTORY_FILE[symbol];
}

// M15/M30 live on their own file so the H1/H4/D1 numbers in XAUUSD.json never move.
var INTRADAY_FILE=null;
function intradayJSON(){
  if(!INTRADAY_FILE) INTRADAY_FILE=getJSON('data/history/XAUUSD_intraday.json',20000).catch(()=>null);
  return INTRADAY_FILE;
}
async function loadHistory(symbol, tf){
  const key=symbol+':'+tf;
  if(HISTORY_CACHE[key]) return HISTORY_CACHE[key];
  let raw=null;
  try{ raw=await historyJSON(symbol); }catch(e){}
  let cs=[], source='history';
  if(raw){
    // Prefer a native H4 series (Binance grid) and only resample when it is missing.
    cs=HistoryData.candles(raw,tf);
    if(!cs.length && tf==='H4') cs=resample(HistoryData.candles(raw,'H1'),4);
  }
  if(!cs.length && symbol==='XAUUSD' && (tf==='M15'||tf==='M30')){
    try{ const extra=await intradayJSON(); if(extra) cs=HistoryData.candles(extra,tf); }catch(e){}
  }
  if(cs.length<120){
    try{ cs=await fetchCandles(symbol,tf); source='live'; }catch(e){}
  }
  if(cs.length<120) throw new Error('مفيش بيانات تاريخية كفاية للأداة/الفريم ده. جرّب D1 أو أداة تانية.');
  const out={candles:cs,source,generated_at:(raw&&raw.generated_at)||null};
  HISTORY_CACHE[key]=out;
  return out;
}

function stratSignal(cs){
  const n=cs.length; if(n<60) return null;
  const {emaF,emaS,rsiA,atrA}=stratSeries(cs); const i=n-1;
  if(rsiA[i]===null||!atrA[i]) return null;
  const up=rsiA[i-1]<=50&&rsiA[i]>50;
  const dn=rsiA[i-1]>=50&&rsiA[i]<50;
  let bias='WAIT';
  if(up&&emaF[i]>emaS[i]) bias='BUY';
  else if(dn&&emaF[i]<emaS[i]) bias='SELL';
  const last=cs[i].c, a=atrA[i], entry=+last.toFixed(4);
  const sl=bias==='BUY'?+(entry-STRAT.sl*a).toFixed(4):bias==='SELL'?+(entry+STRAT.sl*a).toFixed(4):null;
  const tp=bias==='BUY'?+(entry+STRAT.tp*a).toFixed(4):bias==='SELL'?+(entry-STRAT.tp*a).toFixed(4):null;
  const trend=emaF[i]>emaS[i]?'صاعد':'هابط';
  const reasons=[
    `RSI14 = ${rsiA[i].toFixed(1)} (${rsiA[i]>50?'فوق 50':'تحت 50'})`,
    `EMA20 ${emaF[i]>emaS[i]?'فوق':'تحت'} EMA50 → اتجاه ${trend}`,
    `ATR14 = ${a.toFixed(4)} → الوقف ${STRAT.sl}×ATR والهدف ${STRAT.tp}×ATR`
  ];
  return {bias,entry,sl,tp,atr:+a.toFixed(4),rsi:+rsiA[i].toFixed(1),
    ema20:+emaF[i].toFixed(4),ema50:+emaS[i].toFixed(4),trend,reasons,last_t:cs[i].t,rr:STRAT.tp/STRAT.sl};
}

function equitySvg(curve){
  if(!curve||curve.length<2) return '<p class="note">مفيش بيانات كفاية.</p>';
  const w=600,h=140,pad=10;
  const min=Math.min(...curve,0), max=Math.max(...curve,0);
  const span=max-min||1;
  const x=i=>pad+i*(w-2*pad)/(curve.length-1);
  const y=v=>pad+(max-v)*(h-2*pad)/span;
  const pts=curve.map((v,i)=>`${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const zero=y(0).toFixed(1);
  return `<svg viewBox="0 0 ${w} ${h}" class="equity" preserveAspectRatio="none">
    <line x1="${pad}" y1="${zero}" x2="${w-pad}" y2="${zero}" stroke="#28313d" stroke-width="1"/>
    <polyline points="${pts}" fill="none" stroke="${curve[curve.length-1]>=0?'#43c77a':'#f2685e'}" stroke-width="2.5"/>
  </svg>`;
}

var LAST_STRAT=null;
function renderStrategy(symbol,tf,hist,trades,stats,signal){
  LAST_STRAT={symbol,tf,stats,signal};
  const s=stats;
  const quality=s.profit_factor>=1.5&&s.trades>=STRAT.minTrades?'جيدة':s.profit_factor>=STRAT.minPF&&s.trades>=STRAT.minTrades?'مقبولة':'ضعيفة';
  const weak=s.trades<STRAT.minTrades||s.profit_factor<STRAT.minPF;
  el('stratStats').innerHTML=[
    ['صفقات',s.trades],['نسبة النجاح',s.win_rate+'%'],['معامل الربح',s.profit_factor],
    ['إجمالي R',s.total_r],['أقصى تراجع',s.max_dd+'R'],['متوسط R',s.avg_r]
  ].map(([k,v])=>`<span class="chip">${esc(k)}: <b>${esc(v)}</b></span>`).join('');
  const b=signal;
  const badge=b?b.bias:'WAIT';
  el('stratSignal').innerHTML=`
    <div class="row"><span class="k">الإشارة الحالية</span><span class="badge ${badge==='BUY'?'buy':badge==='SELL'?'sell':'wait'}">${badge}</span></div>
    ${b&&b.bias!=='WAIT'?`
      <div class="row"><span class="k">الدخول</span><span class="v">${fmt(b.entry)}</span></div>
      <div class="row"><span class="k">الوقف</span><span class="v">${fmt(b.sl)}</span></div>
      <div class="row"><span class="k">الهدف</span><span class="v">${fmt(b.tp)}</span></div>
      <div class="row"><span class="k">العائد/المخاطرة</span><span class="v">1:${b.rr}</span></div>`:''}
    <div class="row"><span class="k">جودة الاختبار</span><span class="v">${quality} (PF ${s.profit_factor})</span></div>
    <ul>${(b?b.reasons:[]).map(x=>`<li>${esc(x)}</li>`).join('')}</ul>
    ${weak?'<p class="err">تحذير: عدد الصفقات أو معامل الربح ضعيف على الأداة/الفريم ده — الأفضل متتداولش عليه.</p>':''}
    <p class="note">${b&&b.bias==='WAIT'?'مفيش تقاطع جديد دلوقتي — الاستراتيجية بتستنى إشارة واضحة ومبتدخلش في نص الحركة.':'الإشارة دي قواعد ثابتة، مش رأي AI.'}</p>`;
  el('equityChart').innerHTML=equitySvg(s.curve);
  el('stratTrades').innerHTML=trades.slice(-6).reverse().map(t=>`
    <div class="provider"><b class="${t.r>0?'pos':'neg'}">${t.r>0?'+':''}${t.r}R</b> · ${t.side==='BUY'?'شراء':'بيع'} · ${t.reason}
      <div class="tiny">دخول ${t.entry} · خروج ${t.exit} · ${t.bars} شمعة</div></div>`).join('')||'<p class="note">مفيش صفقات كفاية.</p>';
  el('stratMsg').textContent=`${symbol} · ${tf} · ${hist.candles.length} شمعة (${hist.source==='history'?'بيانات محفوظة':'بيانات لحظية'}) — ${s.trades} صفقة تاريخية.`;
  calcRisk();
}

async function runStrategy(){
  const btn=el('stratBtn'); if(btn.disabled) return;
  const symbol=el('stratSymbol').value, tf=el('stratTf').value;
  btn.disabled=true; btn.textContent='جاري الاختبار...';
  el('stratMsg').textContent='بجيب البيانات وأشغّل الباكتيست...';
  try{
    const hist=await loadHistory(symbol,tf);
    const trades=backtest(hist.candles);
    if(trades.length<5) throw new Error('الصفقات التاريخية قليلة جداً على الفريم ده — جرّب D1.');
    const stats=stratStats(trades);
    const signal=stratSignal(hist.candles);
    renderStrategy(symbol,tf,hist,trades,stats,signal);
  }catch(e){ el('stratMsg').textContent='خطأ: '+e.message; }
  finally{ btn.disabled=false; btn.textContent='شغّل الاستراتيجية'; }
}

const CONTRACT={
  XAUUSD:{unit:'لوت',perPoint:100,note:'1 لوت = 100 أونصة'},
  XAGUSD:{unit:'لوت',perPoint:5000,note:'1 لوت = 5000 أونصة'},
  EURUSD:{unit:'لوت',perPoint:100000,pip:0.0001,pipValue:10,note:'1 لوت = 100,000 يورو'},
  GBPUSD:{unit:'لوت',perPoint:100000,pip:0.0001,pipValue:10,note:'1 لوت = 100,000 جنيه'},
  USDJPY:{unit:'لوت',perPoint:100000,pip:0.01,note:'قيمة النقطة بتتغير مع السعر'},
  BTCUSD:{unit:'وحدة',perPoint:1,note:'حسب بروكرك'},
  ETHUSD:{unit:'وحدة',perPoint:1,note:'حسب بروكرك'},
  US500:{unit:'عقد',perPoint:1,note:'1 عقد ≈ $1 للنقطة'},
  US30:{unit:'عقد',perPoint:1,note:'1 عقد ≈ $1 للنقطة'},
  NAS100:{unit:'عقد',perPoint:1,note:'1 عقد ≈ $1 للنقطة'},
  VIX:{unit:'عقد',perPoint:1,note:'تقديري'},
  DXY:{unit:'عقد',perPoint:1,note:'تقديري'},
  US10Y:{unit:'عقد',perPoint:1,note:'تقديري'},
  WTI:{unit:'عقد',perPoint:1,note:'1 عقد = 1000 برميل تقريباً'}
};
function calcRisk(){
  const out=el('riskOut'); if(!out) return;
  const st=LAST_STRAT;
  if(!st||!st.signal||st.signal.bias==='WAIT'){ out.textContent='شغّل الاستراتيجية الأول عشان تطلع إشارة، وبعدين احسب الحجم.'; return; }
  const acct=Number(el('acctSize').value)||0;
  const pct=Number(el('riskPct').value)||0;
  if(acct<=0||pct<=0){ out.textContent='اكتب رأس المال ونسبة المخاطرة (أكبر من صفر).'; return; }
  const sig=st.signal, dist=Math.abs(sig.entry-sig.sl);
  const spec=CONTRACT[st.symbol]||{unit:'وحدة',perPoint:1,note:'تقديري'};
  const riskAmt=acct*pct/100;
  let size, formula;
  if(spec.pip){
    const pips=dist/spec.pip;
    const pipVal=spec.pipValue||(1000/sig.entry);
    size=riskAmt/(pips*pipVal);
    formula=`${pips.toFixed(1)} نقطة × $${pipVal.toFixed(2)} للنقطة`;
  }else{
    size=riskAmt/(dist*spec.perPoint);
    formula=`${dist.toFixed(4)} حركة × $${spec.perPoint} للنقطة`;
  }
  const dec=size<0.01?4:2;
  out.innerHTML=`المخاطرة: <b>$${riskAmt.toFixed(2)}</b> · مسافة الوقف: <b>${dist.toFixed(4)}</b><br>
    الحجم المقترح: <b>${size.toFixed(dec)} ${spec.unit}</b> (${formula})<br>
    ${spec.unit==='لوت'&&size<0.01?'<span class="err">الحجم أقل من 0.01 لوت — قلل نسبة المخاطرة أو زود رأس المال أو استخدم حساب ميكرو.</span><br>':''}
    <span class="tiny">${spec.note} — تقديري، راجع بروكرك.</span>`;
}

async function fetchNews(query, limit){
  const cacheKey='n:'+query; const hit=cacheGet(cacheKey); if(hit) return hit;
  let items=[];
  try{
    const rss=`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    const d = await getJSON('https://api.rss2json.com/v1/api.json?rss_url='+encodeURIComponent(rss),10000);
    items=(d.items||[]).slice(0,limit).map(x=>({title:(x.title||'').slice(0,220),link:x.link||'',published:x.pubDate||'',source:x.source||''}));
  }catch(e){
    try{
      const rss=`https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
      const xml=await fetchViaProxies(rss,'text',10000);
      const doc=new DOMParser().parseFromString(xml,'text/xml');
      items=[...doc.querySelectorAll('item')].slice(0,limit).map(x=>({title:(x.querySelector('title')?.textContent||'').slice(0,220),link:x.querySelector('link')?.textContent||'',published:x.querySelector('pubDate')?.textContent||'',source:x.querySelector('source')?.textContent||''}));
    }catch(e2){}
  }
  if(items.length) cacheSet(cacheKey,items);
  return items;
}
/* ---------- live web search (Google News RSS via rss2json, CORS-open) ---------- */
const WEB_SEARCH_TTL = 5*60*1000;
var WEB_SEARCH_CACHE = null;

function googleNewsRss(q){
  return 'https://news.google.com/rss/search?q='+encodeURIComponent(q)+'&hl=en-US&gl=US&ceid=US:en';
}
async function fetchFeedViaRss2json(query, count=6){
  const url='https://api.rss2json.com/v1/api.json?rss_url='+encodeURIComponent(googleNewsRss(query))+'&count='+count;
  const d=await getJSON(url,15000);
  if(!d || d.status!=='ok' || !Array.isArray(d.items)) throw new Error('feed failed');
  return d.items.map(it=>{
    const title=String(it.title||'').replace(/\s+/g,' ').trim();
    const m=title.match(/^(.*)\s-\s([^-]{2,40})$/);
    return {title:(m?m[1]:title).slice(0,200), source:(m?m[2]:(it.author||'')).slice(0,60),
      published:it.pubDate||'', link:it.link||''};
  }).filter(x=>x.title);
}
// Real internet search: pulls fresh headlines for the instrument before the AI answers.
async function webResearch(symbol='XAUUSD', force=false){
  if(!force && WEB_SEARCH_CACHE && WEB_SEARCH_CACHE.symbol===symbol && Date.now()-WEB_SEARCH_CACHE.at<WEB_SEARCH_TTL){
    return WEB_SEARCH_CACHE.data;
  }
  const queries = symbol==='XAUUSD'
    ? ['gold price XAUUSD','gold forecast Fed','dollar index US yields gold']
    : [SYMBOLS[symbol].query, 'financial markets news'];
  const gathered=[]; let feeds=0;
  await Promise.all(queries.map(async q=>{
    try{ (await fetchFeedViaRss2json(q,6)).forEach(it=>gathered.push({...it,query:q})); feeds++; }catch(e){}
  }));
  const seen=new Set(), results=[];
  gathered.sort((a,b)=>(Date.parse(b.published)||0)-(Date.parse(a.published)||0));
  for(const it of gathered){
    const k=it.title.toLowerCase();
    if(seen.has(k)) continue;
    seen.add(k); results.push(it);
    if(results.length>=12) break;
  }
  const data={queried_at:new Date().toISOString().slice(0,19), queries, feeds_ok:feeds, results};
  if(feeds) WEB_SEARCH_CACHE={symbol, at:Date.now(), data};
  return data;
}

async function fetchMacro(){
  const out=[];
  await Promise.all(MACRO.map(async sym=>{
    try{ const cs=await fetchCandles(sym,'D1'); const i=indicators(cs); if(i.last) out.push({symbol:sym,label:SYMBOLS[sym].label,price:i.last,change_pct:i.change_pct,trend:i.trend}); }catch(e){}
  }));
  return out;
}
async function staticSnapshot(symbol, interval){
  try{
    const d=await getJSON('data/market.json',15000);
    const s=(d.symbols||{})[symbol];
    if(!s) return null;
    return {symbol,label:SYMBOLS[symbol].label,interval:s.interval||interval,generated_at:d.generated_at,
      indicators:s.indicators||{},recent_candles:s.recent_candles||[],macro:d.macro||[],news:s.news||[],
      warnings:['بيانات من النسخة المرفوعة على GitHub']};
  }catch(e){ return null; }
}
async function marketSnapshot(symbol, interval){
  const st=await staticSnapshot(symbol,interval);
  const stBars=st&&st.indicators&&Number(st.indicators.bars)||0;
  const stAge=st&&isFinite(Date.parse(st.generated_at))?Date.now()-Date.parse(st.generated_at):Infinity;
  // Fast path: freshly committed snapshot.
  if(st && stBars>=30 && stAge < 20*60*1000) return st;
  const warnings=[];
  let cs=[]; try{ cs=await fetchCandles(symbol,interval); }catch(e){ warnings.push('price error'); }
  if(!cs.length) warnings.push('no price data');
  const news=[...await fetchNews(SYMBOLS[symbol].query,8), ...await fetchNews('financial markets economy central banks',6)];
  const seen=new Set(), merged=[];
  for(const n of news){ if(n.title && !seen.has(n.title)){ seen.add(n.title); merged.push(n); } if(merged.length>=12) break; }
  // Refreshing macro through free proxies is slow — reuse the committed snapshot when present.
  let macro=[];
  try{ macro=await liveMacro(); }catch(e){}
  if(macro.length<2) macro=(st&&st.macro&&st.macro.length>=2)?st.macro:await fetchMacro();
  const snap={symbol,label:SYMBOLS[symbol].label,interval,generated_at:new Date().toISOString().slice(0,19),
    indicators:indicators(cs),recent_candles:cs.slice(-16).map(c=>({t:new Date(c.t*1000).toISOString().slice(0,16).replace('T',' '),o:+c.o.toFixed(4),h:+c.h.toFixed(4),l:+c.l.toFixed(4),c:+c.c.toFixed(4)})),
    macro, news:merged, warnings};
  if(st){
    // Never replace a full dataset with a 1-candle live fallback.
    if(cs.length<30){ snap.indicators=st.indicators; snap.recent_candles=st.recent_candles; snap.generated_at=st.generated_at; warnings.push('استخدمت نسخة احتياطية — بيانات محدودة'); }
    if(!snap.news.length) snap.news=st.news;
    if(snap.macro.length<2) snap.macro=st.macro;
  }
  return snap;
}

/* ---------- live gold (XAUUSD) ---------- */
// Binance PAXG/USDT is a free, CORS-open feed with real gold OHLC candles.
// Its series is re-anchored to the live XAU spot so price/levels match the broker quote.
const GOLD_PAIR = 'PAXGUSDT';
const GOLD_TF = {M15:'15m', M30:'30m', H1:'1h', H4:'4h', D1:'1d'};
var GOLD_BASIS = null;

async function fetchGoldCandles(interval='H1'){
  const iv = GOLD_TF[interval] || '1h';
  const rows = await getJSON('https://api.binance.com/api/v3/klines?symbol='+GOLD_PAIR+'&interval='+iv+'&limit=500', 12000);
  if(!Array.isArray(rows) || !rows.length) throw new Error('empty klines');
  return rows.map(r=>({t:Math.floor(Number(r[0])/1000),o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[5]}))
    .filter(c=>isFinite(c.c)&&isFinite(c.o)&&isFinite(c.h)&&isFinite(c.l)&&c.h>=c.l);
}

// Gold-api drifts dollars away from the broker feed (it showed 3698 while every
// dealer quoted 3675), so the live quote comes from TradingView's public scanner:
// real XAUUSD bid/ask from the dealer feeds, CORS-open, same endpoint as the macro board.
const GOLD_SPOT_FEEDS = ['FX_IDC:XAUUSD','OANDA:XAUUSD','FOREXCOM:XAUUSD','TVC:GOLD'];
// Feeds must agree before a level is quoted. Dealer quotes normally sit within a few
// cents; 0.6% catches a broken/delayed feed without blocking normal basis noise.
const GOLD_AGREE_PCT = 0.6;
var GOLD_SPOT_CACHE = {at:0, price:null, source:null, sources:[], deviation_pct:null, agree:null};
var GOLD_SPOT_SOURCE = null;
async function fetchGoldDealer(){
  if(GOLD_SPOT_CACHE.price && Date.now()-GOLD_SPOT_CACHE.at < 2500) return GOLD_SPOT_CACHE;
  const ac = typeof AbortController==='function' ? new AbortController() : null;
  const timer = ac ? setTimeout(()=>ac.abort(), 4500) : null;
  try{
    const body={symbols:{tickers:GOLD_SPOT_FEEDS,query:{types:[]}},
      columns:['close','bid','ask','update_time']};
    const r=await fetch('https://scanner.tradingview.com/global/scan',
      {method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(body),cache:'no-store',
       signal:ac?ac.signal:undefined});
    if(!r.ok) throw new Error('HTTP '+r.status);
    const d=await r.json(), rows={};
    (d.data||[]).forEach(row=>{ rows[row.s]=row.d; });
    // Read every feed, not just the first: one delayed dealer must never set the price
    // silently. The quote closest to the median wins so a single bad print cannot win.
    const quotes=[];
    for(const tid of GOLD_SPOT_FEEDS){
      const row=rows[tid]; if(!row) continue;
      const close=Number(row[0]), bid=Number(row[1]), ask=Number(row[2]);
      const p = isFinite(bid)&&isFinite(ask)&&bid>0&&ask>bid ? (bid+ask)/2 : close;
      if(isFinite(p) && p>0) quotes.push({id:tid, price:+p.toFixed(2),
        bid:isFinite(bid)&&bid>0?+bid.toFixed(2):null, ask:isFinite(ask)&&ask>0?+ask.toFixed(2):null});
    }
    if(!quotes.length) return null;
    const sorted=quotes.map(q=>q.price).sort((a,b)=>a-b);
    const median=sorted[Math.floor((sorted.length-1)/2)];
    let pick=quotes[0];
    for(const q of quotes) if(Math.abs(q.price-median)<Math.abs(pick.price-median)) pick=q;
    const deviation=sorted.length>=2?+(((sorted[sorted.length-1]-sorted[0])/median)*100).toFixed(3):null;
    const agree=deviation==null?null:deviation<=GOLD_AGREE_PCT;
    GOLD_SPOT_CACHE={at:Date.now(),price:pick.price,source:pick.id,
      bid:pick.bid,ask:pick.ask,sources:quotes,deviation_pct:deviation,agree};
    // Any quote read also feeds the live price line, so the panel never shows a
    // placeholder while a real price is already known.
    if(typeof GOLD_TICK!=='undefined') GOLD_TICK={price:GOLD_SPOT_CACHE.price, at:GOLD_SPOT_CACHE.at,
      source:pick.id, bid:GOLD_SPOT_CACHE.bid, ask:GOLD_SPOT_CACHE.ask, stream:false,
      sources:quotes, deviation_pct:deviation, agree,
      spread:(GOLD_SPOT_CACHE.bid&&GOLD_SPOT_CACHE.ask)?+((GOLD_SPOT_CACHE.ask-GOLD_SPOT_CACHE.bid)*(pick.price>1000?100:10000)).toFixed(0):null};
    return GOLD_SPOT_CACHE;
  }catch(e){ return null; }
  finally{ if(timer) clearTimeout(timer); }
}
async function fetchGoldSpot(){
  const dealer = await fetchGoldDealer();
  if(dealer && dealer.price){
    GOLD_SPOT_SOURCE = dealer.source;
    return dealer.price;
  }
  // A dealer quote that is a minute old still beats a spot feed that is 25 dollars off.
  if(GOLD_SPOT_CACHE.price){
    GOLD_SPOT_SOURCE = GOLD_SPOT_CACHE.source+' (كاش)';
    return GOLD_SPOT_CACHE.price;
  }
  try{
    const d = await getJSON('https://api.gold-api.com/price/XAU', 6000);
    const p = Number(d.price);
    if(isFinite(p) && p>0){ GOLD_SPOT_SOURCE = 'gold-api'; return p; }
    return null;
  }catch(e){ return null; }
}

/* ---------- ticking price ---------- */
// One live layer on top of the dealer quote: the page re-reads the broker quote every
// few seconds (bid/ask included) instead of trusting a socket that can go silent.
// Everything here is cloud-only — no computer needs to be running.
var GOLD_TICK = {price:null, at:0, source:null, bid:null, ask:null, stream:false, spread:null,
  sources:null, deviation_pct:null, agree:null};
async function refreshGoldTick(){
  const q = await fetchGoldDealer();
  if(!q || !q.price) return null;
  GOLD_TICK = {price:q.price, at:q.at||Date.now(), source:q.source,
    bid:q.bid||null, ask:q.ask||null, stream:false,
    sources:q.sources||null, deviation_pct:q.deviation_pct==null?null:q.deviation_pct,
    agree:q.agree===undefined?null:q.agree,
    spread:(q.bid&&q.ask)?+((q.ask-q.bid)*(q.price>1000?100:10000)).toFixed(0):null};
  GOLD_SPOT_SOURCE = q.source;
  return q;
}

/* Live macro board (DXY, US10Y, VIX, S&P 500) — TradingView public scanner, CORS-open. */
const MACRO_LIVE = [
  {tid:'TVC:DXY', symbol:'DXY', label:'مؤشر الدولار'},
  {tid:'TVC:US10Y', symbol:'US10Y', label:'عائد 10 سنين'},
  {tid:'TVC:VIX', symbol:'VIX', label:'التقلب VIX'},
  {tid:'SP:SPX', symbol:'US500', label:'S&P 500'}
];
var LIVE_MACRO_CACHE = {at:0, data:null};
async function liveMacro(force){
  if(!force && LIVE_MACRO_CACHE.data && Date.now()-LIVE_MACRO_CACHE.at<45000) return LIVE_MACRO_CACHE.data;
  const body={symbols:{tickers:MACRO_LIVE.map(m=>m.tid),query:{types:[]}},
    columns:['close','change','update_time','update_mode']};
  const r=await fetch('https://scanner.tradingview.com/global/scan',
    {method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(body),cache:'no-store'});
  if(!r.ok) throw new Error('HTTP '+r.status);
  const d=await r.json();
  const rows={};
  (d.data||[]).forEach(row=>{ rows[row.s]=row.d; });
  const out=MACRO_LIVE.map(m=>{
    const d=rows[m.tid]; if(!d) return null;
    const close=Number(d[0]), change=Number(d[1]), upd=Number(d[2]);
    if(!isFinite(close)) return null;
    return {symbol:m.symbol,label:m.label,price:+close.toFixed(4),
      change_pct:isFinite(change)?+change.toFixed(2):null,
      as_of:isFinite(upd)&&upd>0?new Date(upd*1000).toISOString():null,
      update_mode:d[3]||null};
  }).filter(Boolean);
  if(out.length) LIVE_MACRO_CACHE={at:Date.now(),data:out};
  return out;
}

async function liveGoldSnapshot(interval='H1'){
  const [raw, spot, macro] = await Promise.all([
    fetchGoldCandles(interval),
    fetchGoldSpot(),
    liveMacro().catch(()=>[])
  ]);
  if(raw.length < 60) throw new Error('gold candles too few');
  let factor = 1;
  const paxLast = raw[raw.length-1].c;
  if(spot && paxLast>0){
    const f = spot/paxLast;
    if(isFinite(f) && f>0.9 && f<1.1) factor = f;
  }
  GOLD_BASIS = factor===1 ? null : +((factor-1)*100).toFixed(3);
  const cs = raw.map(c=>factor===1 ? {...c} :
    {...c,o:c.o*factor,h:c.h*factor,l:c.l*factor,c:c.c*factor});
  // Put the freshest tick into the forming candle so price and indicators are truly live.
  const last = cs[cs.length-1];
  const price = spot || last.c;
  last.c = price;
  last.h = Math.max(last.h, price);
  last.l = Math.min(last.l, price);
  const warnings = [];
  if(!spot) warnings.push('مصادر السعر الفوري مش متاحة — السعر المعروض من Binance PAXG');
  const spotLabel = GOLD_SPOT_SOURCE==='gold-api' ? 'gold-api' : (GOLD_SPOT_SOURCE?('XAUUSD فوري · '+GOLD_SPOT_SOURCE):'PAXG');
  return {
    symbol:'XAUUSD', label:SYMBOLS.XAUUSD.label, interval,
    generated_at:new Date().toISOString().slice(0,19),
    live:true, source:'Binance PAXG/USDT + '+spotLabel, spot_source:GOLD_SPOT_SOURCE, basis_pct:GOLD_BASIS,
    as_of:new Date().toISOString(),
    indicators:indicators(cs),
    recent_candles:cs.slice(-16).map(c=>({t:new Date(c.t*1000).toISOString().slice(0,16).replace('T',' '),
      o:+c.o.toFixed(4),h:+c.h.toFixed(4),l:+c.l.toFixed(4),c:+c.c.toFixed(4)})),
    chart:cs.slice(-80).map(c=>({t:c.t,o:+c.o.toFixed(4),h:+c.h.toFixed(4),l:+c.l.toFixed(4),c:+c.c.toFixed(4)})),
    candles:cs,      // calibrated to the XAU spot (display + indicators)
    raw_candles:raw, // untouched PAXG bars — same basis as the saved history, for the gate
    macro, news:[], warnings
  };
}

/* ---------- rendering ---------- */
function renderIndicators(ind, ageText){
  const labels={last:'السعر',change_pct:'تغير %',ema20:'EMA20',ema50:'EMA50',sma200:'SMA200',rsi14:'RSI14',atr14:'ATR14',atr_pct:'ATR %',bb_upper:'BB upper',bb_lower:'BB lower',stoch_k:'Stoch',high20:'قمة 20',low20:'قاع 20',trend:'الاتجاه',bars:'شموع'};
  return Object.entries(labels).filter(([k])=>ind[k]!==null&&ind[k]!==undefined)
    .map(([k,l])=>`<span class="chip">${esc(l)}: <b>${esc(ind[k])}</b>${
      ageText?`<i class="age">${esc(ageText)}</i>`:''}</span>`).join('');
}
function renderMarket(m){
  if(!m) return '';
  return `<p class="tiny">${esc(m.label||m.symbol)} · ${esc(m.interval)} · ${esc(m.generated_at)}</p>
  <div class="chips">${renderIndicators(m.indicators||{})}</div>
  <h3>السوق الماكرو</h3><div class="chips">${(m.macro||[]).map(x=>`<span class="chip">${esc(x.label||x.symbol)}: <b>${fmt(x.price)}</b> (${fmt(x.change_pct)}%)</span>`).join('')}</div>
  <h3>الأخبار</h3><ul>${(m.news||[]).slice(0,8).map(n=>`<li><a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a></li>`).join('')}</ul>
  ${(m.warnings||[]).length?`<p class="note">${esc(m.warnings.join(' · '))}</p>`:''}`;
}
async function preview(){
  err(''); el('loading').style.display='block';
  try{
    const s=await marketSnapshot(el('symbol').value, el('interval').value);
    el('snapshot').style.display='block';
    el('snapInfo').innerHTML=`<p class="tiny">${esc(s.label)} · ${esc(s.interval)} · ${esc(s.generated_at)} · ${(s.recent_candles||[]).length} شمعة</p>`;
    el('snapInd').innerHTML=renderIndicators(s.indicators||{});
    el('snapMacro').innerHTML=(s.macro||[]).map(x=>`<span class="chip">${esc(x.label||x.symbol)}: <b>${fmt(x.price)}</b> (${fmt(x.change_pct)}%)</span>`).join('');
    el('snapNews').innerHTML=(s.news||[]).map(n=>`<li><a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a></li>`).join('');
  }catch(e){ err('فشل سحب البيانات: '+e.message); }
  finally{ el('loading').style.display='none'; }
}

/* ---------- AI ---------- */
function parseJSON(text){
  try{ return JSON.parse(text); }catch(e){}
  const s=(text||'').indexOf('{'), e=(text||'').lastIndexOf('}');
  if(s>=0&&e>s){ try{ return JSON.parse(text.slice(s,e+1)); }catch(e2){} }
  return {};
}
function redact(msg,key){ let s=String(msg); if(key) s=s.split(key).join('[redacted]'); return s.slice(0,400); }
async function callModel(p, messages){
  const started=Date.now();
  const out={name:p.name,model:p.model,ok:false,text:'',error:null,latency_ms:0};
  const payload={model:p.model,messages,temperature:0.15,response_format:{type:'json_object'}};
  try{
    let r=await fetch(p.base_url.replace(/\/$/,'')+'/chat/completions',{method:'POST',
      headers:{'Authorization':'Bearer '+p.api_key,'Content-Type':'application/json'},body:JSON.stringify(payload)});
    if(!r.ok){
      if(r.status===400||r.status===422){ delete payload.response_format; r=await fetch(p.base_url.replace(/\/$/,'')+'/chat/completions',{method:'POST',headers:{'Authorization':'Bearer '+p.api_key,'Content-Type':'application/json'},body:JSON.stringify(payload)}); }
      if(!r.ok) throw new Error('HTTP '+r.status);
    }
    const d=await r.json();
    out.text=((d.choices||[])[0]||{}).message?.content||'';
    out.ok=!!out.text;
  }catch(e){ out.error=redact(e.message,p.api_key); }
  out.latency_ms=Date.now()-started;
  return out;
}
function median(vals){
  const nums=vals.map(Number).filter(x=>isFinite(x)).sort((a,b)=>a-b);
  if(!nums.length) return null;
  const m=Math.floor(nums.length/2);
  return nums.length%2?nums[m]:(nums[m-1]+nums[m])/2;
}
function aggregate(results, snap){
  const parsed=[];
  results.forEach(r=>{ if(r.ok){ const o=parseJSON(r.text); if(o&&o.bias) parsed.push({...o,_meta:r}); } });
  const market={symbol:snap.symbol,label:snap.label,interval:snap.interval,generated_at:snap.generated_at,indicators:snap.indicators,macro:snap.macro,news:snap.news,warnings:snap.warnings};
  const rows=results.map(r=>{ const p=parsed.find(x=>x._meta.name===r.name); return {name:r.name,model:r.model,bias:p?String(p.bias).toUpperCase():'-',confidence:p?.confidence??null,latency_ms:r.latency_ms,ok:r.ok,error:r.error}; });
  if(!parsed.length) return {error:'كل المفاتيح فشلت. راجع المفاتيح والموديلات والـ Base URL.',market,providers:rows,execution:'ANALYSIS ONLY'};
  const votes={}; parsed.forEach(o=>{const b=String(o.bias).toUpperCase(); votes[b]=(votes[b]||0)+1;});
  const ranked=Object.entries(votes).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  let winner=ranked[0][0]; if(!['BUY','SELL','WAIT'].includes(winner)) winner='WAIT';
  if(['BUY','SELL'].includes(winner)&&ranked.length>1&&ranked[0][1]===ranked[1][1]) winner='WAIT';
  const pool=parsed.filter(o=>String(o.bias).toUpperCase()===winner); const use=pool.length?pool:parsed;
  const pick=(key,i)=>median(use.map(o=>Array.isArray(o[key])?o[key][i]:null));
  const zone=[pick('entry_zone',0),pick('entry_zone',1)], sl=median(use.map(o=>o.stop_loss));
  const tps=[0,1,2].map(i=>pick('take_profit',i)).filter(x=>x!==null);
  let rr=median(use.map(o=>o.risk_reward));
  if(rr===null&&sl!==null&&zone[0]!==null&&tps.length){ const risk=Math.abs(zone[0]-sl); if(risk) rr=+(Math.abs(tps[0]-zone[0])/risk).toFixed(2); }
  let conf=median(use.map(o=>o.confidence)); conf=conf===null?0:Math.max(0,Math.min(100,Math.round(conf)));
  const factors=[]; parsed.forEach(o=>(o.key_factors||[]).forEach(f=>{const t=String(f).trim(); if(t&&!factors.includes(t)) factors.push(t);}));
  const best=parsed.reduce((a,b)=>(+b.confidence||0)>(+a.confidence||0)?b:a,parsed[0]);
  const txt=(o,k)=>o?.[k]?String(o[k]):'-';
  return {symbol:snap.symbol,label:snap.label,interval:snap.interval,bias:winner,confidence:conf,
    thesis:txt(pool[0]||best,'thesis'),key_factors:factors.slice(0,8),news_impact:txt(best,'news_impact'),
    entry_zone:zone,stop_loss:sl,take_profit:tps,risk_reward:rr,invalidation:txt(best,'invalidation'),
    wait_conditions:txt(best,'wait_conditions'),time_horizon:txt(best,'time_horizon'),risk_note:txt(best,'risk_note'),
    market,generated_at:new Date().toISOString().slice(0,19),engine:'all enabled AI models in parallel — consensus',
    consensus:{providers_ok:parsed.length,providers_total:results.length,agreement:+(parsed.length?pool.length/parsed.length:0).toFixed(2),votes},
    providers:rows,execution:'ANALYSIS ONLY - no order was placed'};
}
function renderResult(r){
  el('result').style.display='block';
  if(r.error){ err(r.error); return; }
  const b=el('bias'); b.textContent=r.bias; b.className='badge '+(r.bias==='BUY'?'buy':r.bias==='SELL'?'sell':'wait');
  el('confBar').style.width=(r.confidence||0)+'%'; el('confText').textContent=(r.confidence||0)+'%';
  el('inst').textContent=`${r.symbol||'-'} / ${r.interval||'-'}`;
  el('entry').textContent=(r.entry_zone||[]).map(fmt).join(' - '); el('sl').textContent=fmt(r.stop_loss);
  el('tp').textContent=(r.take_profit||[]).map(fmt).join(' / ')||'-'; el('rr').textContent=fmt(r.risk_reward);
  el('inv').textContent=r.invalidation||'-'; el('wait').textContent=r.wait_conditions||'-';
  const c=r.consensus||{}; el('agree').textContent=`${c.providers_ok||0}/${c.providers_total||0} · توافق ${Math.round((c.agreement||0)*100)}%`;
  el('thesis').textContent=r.thesis||''; el('factors').innerHTML=(r.key_factors||[]).map(x=>`<li>${esc(x)}</li>`).join('');
  el('newsImpact').textContent=r.news_impact||'-'; el('risk').textContent=r.risk_note||'-';
  el('providersResult').innerHTML=(r.providers||[]).map(p=>`<div class="provider"><b>${esc(p.name)}</b> <span class="tiny">${esc(p.model)}</span><div class="tiny">${esc(p.bias)} · ${fmt(p.confidence)}% · ${p.latency_ms||0}ms ${p.ok?'':'· فشل'}</div>${p.error?`<div class="tiny err">${esc(p.error)}</div>`:''}</div>`).join('');
  el('resultMarket').innerHTML=renderMarket(r.market);
  el('stamp').textContent=(r.generated_at||'')+' — '+(r.execution||'');
}
async function analyze(){
  if(el('runBtn').disabled) return;
  err(''); el('runBtn').disabled=true; el('runBtn').textContent='جاري التحليل...'; el('loading').style.display='block';
  try{
    const snap=await marketSnapshot(el('symbol').value,el('interval').value);
    el('snapshot').style.display='block';
    el('snapInfo').innerHTML=`<p class="tiny">${esc(snap.label)} · ${esc(snap.interval)} · ${esc(snap.generated_at)}</p>`;
    el('snapInd').innerHTML=renderIndicators(snap.indicators||{});
    const active=providers().filter(p=>p.api_key&&p.enabled&&p.base_url&&p.model).slice(0,MAX_MODELS);
    if(!active.length){ err('مفيش مفاتيح مفعّلة. اضغط «إعداد مفاتيح AI» وأضف مفاتيحك.'); return; }
    const messages=[{role:'system',content:SYSTEM_PROMPT},{role:'user',content:JSON.stringify({instrument:snap.symbol,timeframe:snap.interval,indicators:snap.indicators,recent_candles:snap.recent_candles,macro_market:snap.macro,news:snap.news,data_warnings:snap.warnings})}];
    const results=await Promise.all(active.map(p=>callModel(p,messages)));
    renderResult(aggregate(results,snap));
  }catch(e){ err('خطأ: '+e.message); }
  finally{ el('loading').style.display='none'; el('runBtn').disabled=false; el('runBtn').textContent='اسأل النماذج (اختياري)'; }
}
function init(){
  // Remove any previously saved OpenRouter providers (feature cancelled by user).
  try{ const cleaned=providers().filter(p=>!String(p.base_url||'').includes('openrouter.ai')); if(cleaned.length!==providers().length) saveProviders(cleaned); }catch(e){}
  const options=Object.entries(SYMBOLS).map(([k,v])=>`<option value="${k}">${esc(v.label)} (${esc(v.kind)})</option>`).join('');
  const sel=el('symbol'); if(sel){ sel.innerHTML=options; sel.value='XAUUSD'; }
  const ssel=el('stratSymbol'); if(ssel){ ssel.innerHTML=options; ssel.value='XAUUSD'; }
  renderProviders();
  if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
}
init();
