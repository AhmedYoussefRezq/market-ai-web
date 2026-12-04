/* Market AI Pro — chat-first trading analyst.
   Static app: free public data + keys kept in this browser. ANALYSIS ONLY. */

const PRO_CHAT_KEY = 'market-ai-pro-chat-v2';
const PRO_PREF_KEY = 'market-ai-pro-prefs-v1';
const PRO_REC_KEY = 'market-ai-pro-rec-v1';
const PRO_SYSTEM = `أنت «Market AI Pro»، مساعد تحليل سوق (SMC/ICT + أخبار) يشرح لمستخدم عادي. قواعدك:
1) استخدم فقط البيانات المرفقة (JSON) — بما فيها ctx.smc (هيكل السوق: BOS/CHoCH، order blocks، FVG، liquidity، premium/discount، kill zone) والأخبار. لا تخترع أسعاراً أو أخباراً أو أرقاماً.
2) أجب بالعربية، ببساطة ووضوح: 3-5 نقاط كحد أقصى، كل نقطة جملة واحدة قصيرة. تجنّب المصطلحات (RSI/EMA/ATR/PF) إلا إذا شرحتها بكلمة واحدة. SMC: اشرح «هيكل» (trend)، «منطقة مؤسسات» (OB)، «فجوة» (FVG)، «سيولة» (liquidity).
3) ابدأ بـ «ماذا أفعل؟» (شراء/بيع/انتظار) ثم «أين؟» (دخول/وقف/هدف) ثم «لماذا؟» (سبب واحد أو اثنان، مع خبر إن وجد).
4) ادمج الأخبار: إذا وجد web_search، اذكر خبراً واحداً مؤثراً (عنوان + تاريخ) وتأثيره على الصفقة. إذا لم يوجد، قل «لا توجد أخبار لحظية».
5) لا وعود ربح. ذكّر بالمخاطرة بجملة واحدة في النهاية.
6) لا تقل «متأكد/مضمون». استخدم «البيانات تشير إلى...».
7) إذا كانت البيانات قديمة/بها تحذيرات، اذكر ذلك أولاً.
8) إذا quality_gate.pass=false، ممنوع BUY أو SELL: لازم WAIT أو شرح فقط، واذكر السبب (PF وعدد الصفقات).
9) application للتحليل فقط — اعتذر عن تنفيذ صفقات.
10) أرجع JSON فقط عندما يُطلب trade (bias/verdict/entry/stop/targets/rr/conditions/risk).`;

const PRO_PROMPTS = [
  'ماذا أفعل الآن؟',
  'أين الدخول والوقف والهدف؟',
  'ما أخبار اليوم وتأثيرها؟',
  'هل السوق آمن للتداول؟'
];

var PRO_CTX = null;
var PRO_SMC = null;
var LAST_DRAFT = null;
var PRO_CTX_AT = 0;
var PRO_BUSY = false;
var AI_REVIEW_TOKEN = 0;   // invalidates a review whose card was replaced by a newer run

function proEl(id){ return document.getElementById(id); }
var PRO_LIVE_CHART=null;
var PRO_CANDLES=null, PRO_CANDLES_RAW=null, PRO_CANDLES_TF=null;
var GATE_CACHE={key:'',at:0,data:null};
// One gate run per instrument/timeframe: the first paint, the live ticker and the AI
// context all wait on the same promise instead of downloading the history again.
var GATE_INFLIGHT=null;
// The exact closed candles the last gate ran on — the rules signal is drawn from them.
var GATE_CANDLES=null;
function proPrefs(){
  try{ return JSON.parse(localStorage.getItem(PRO_PREF_KEY)||'{}'); }catch(e){ return {}; }
}
function proSavePrefs(p){ try{ localStorage.setItem(PRO_PREF_KEY,JSON.stringify(p)); }catch(e){} }
function proChat(){
  try{ const a=JSON.parse(localStorage.getItem(PRO_CHAT_KEY)||'[]'); return Array.isArray(a)?a:[]; }catch(e){ return []; }
}
function proSaveChat(a){
  try{ localStorage.setItem(PRO_CHAT_KEY,JSON.stringify(a.slice(-60))); }catch(e){}
}
function proTime(){ return new Date().toLocaleTimeString('ar-EG',{hour:'2-digit',minute:'2-digit'}); }
function proMd(t){
  let s=esc(t||'');
  s=s.replace(/```([\s\S]*?)```/g,(_,c)=>'<pre><code>'+c.trim()+'</code></pre>');
  s=s.replace(/`([^`\n]+)`/g,'<code>$1</code>');
  s=s.replace(/^#{1,3}\s+(.+)$/gm,'<h4>$1</h4>');
  s=s.replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>');
  s=s.replace(/(^|[^*])\*([^*\n]+)\*/g,'$1<i>$2</i>');
  s=s.replace(/^\s*[-*•]\s+(.+)$/gm,'<li>$1</li>');
  s=s.replace(/^\s*(\d+)\.\s+(.+)$/gm,'<b>$1.</b> $2');
  return s.replace(/\n/g,'<br>');
}
function proPush(role,text,meta){
  const m={id:String(Date.now())+Math.random().toString(36).slice(2,7),role,text,meta:meta||{},at:proTime()};
  const all=proChat(); all.push(m); proSaveChat(all); proRenderChat(); return m.id;
}
function proFind(id){ return proEl('chat')?.querySelector('[data-id="'+id+'"]'); }
function proUpdate(id,text,meta){
  const node=proFind(id); if(!node) return;
  const body=node.querySelector('.body'); if(body) body.innerHTML=proMd(text);
  const who=node.querySelector('.who'); if(who&&meta){
    who.innerHTML='<b>'+esc(meta.model||'AI')+'</b>'+(meta.ms?'<span>· '+meta.ms+'ms</span>':'')+'<span>· '+esc(meta.at||'')+'</span>';
  }
  const all=proChat(); const m=all.find(x=>x.id===id);
  if(m){ m.text=text; if(meta) m.meta=meta; proSaveChat(all); }
}
function proRenderChat(){
  const box=proEl('chat'); if(!box) return;
  const all=proChat();
  const aiAv='<span class="mark">AI</span>';
  const meAv='';
  if(!all.length){
    box.innerHTML='';
  }else{
    box.innerHTML=all.map(m=>{
      const meta=m.meta||{};
      return '<div class="msg '+m.role+'" data-id="'+esc(m.id)+'">'+
        (m.role==='bot'?aiAv:meAv)+
        '<div class="bubble">'+
        (m.role==='bot'?'<div class="who"><b>'+esc(meta.model||'AI')+'</b>'+(meta.ms?'<span>· '+meta.ms+'ms</span>':'')+'<span>· '+esc(m.at||'')+'</span></div>':'<div class="who">'+esc(m.at||'')+'</div>')+
        '<div class="body">'+proMd(m.text)+'</div>'+
        (m.role==='bot'?'<div class="foot"><button onclick="proCopy(\''+esc(m.id)+'\')"><svg class="ico"><use href="#i-copy"/></svg> نسخ</button></div>':'')+
        '</div></div>';
    }).join('');
  }
  const meta=proEl('chatMeta'); if(meta) meta.textContent=all.length+' رسالة محفوظة في هذا المتصفح';
  box.scrollTop=box.scrollHeight;
}
function proCopy(id){
  const m=proChat().find(x=>x.id===id); if(!m) return;
  navigator.clipboard?.writeText(m.text).then(()=>err('اتنسخ الرد.')).catch(()=>err('مش قادر أنسخ — اختار النص واعمل نسخ يدوي.'));
}
function clearChat(){
  if(!confirm('مسح كل المحادثة المحفوظة؟')) return;
  proSaveChat([]); proRenderChat(); err('');
}
function exportChat(){
  const all=proChat(); if(!all.length){ err('مفيش محادثة لتصديرها.'); return; }
  const txt=all.map(m=>`[${m.at}] ${m.role==='user'?'أنت':((m.meta||{}).model||'AI')}\n${m.text}\n`).join('\n---\n');
  const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([txt],{type:'text/plain;charset=utf-8'}));
  a.download='market-ai-pro-chat.txt'; a.click(); URL.revokeObjectURL(a.href);
}
function switchFrameAndRegen(tf){
  const iv=proEl('proInterval'); if(iv){ iv.value=tf; }
  const prefs=proPrefs(); prefs.interval=tf; proSavePrefs(prefs);
  return proRecommend().catch(()=>{});
}
function switchModeAndRegen(m){
  const md=proEl('proMode'); if(md){ md.value=m; }
  const prefs=proPrefs(); prefs.mode=m; proSavePrefs(prefs);
  return proRecommend().catch(()=>{});
}
function applySimpleMode(on){
  document.body.classList.toggle('simple', !!on);
  const b=proEl('modeToggle'); if(b) b.textContent=on?'وضع بسيط':'وضع متقدم';
  const prefs=proPrefs(); prefs.simpleMode=!!on; proSavePrefs(prefs);
}
function toggleSimpleMode(){ applySimpleMode(!document.body.classList.contains('simple')); if(LAST_DRAFT) renderTrade(LAST_DRAFT); }
function closeOnboard(){ const ov=proEl('onboardOverlay'); if(ov) ov.style.display='none'; try{ localStorage.setItem('market-ai-onboard-v1','1'); }catch(e){} }
function showOnboard(){ const ov=proEl('onboardOverlay'); let seen=true; try{ seen=!!localStorage.getItem('market-ai-onboard-v1'); }catch(e){} if(ov && !seen) ov.style.display='flex'; }
function toggleProSettings(evt){
  const ov=proEl('settingsOverlay'); if(!ov) return;
  if(evt && evt.target!==ov) return;
  const show=ov.style.display!=='flex';
  ov.style.display=show?'flex':'none';
  document.body.classList.toggle('modal-open',show);
}
function proConnect(){
  const ov=proEl('settingsOverlay');
  if(ov){ ov.style.display='flex'; document.body.classList.add('modal-open'); }
  const k=proEl('groqKey'); if(k) setTimeout(()=>k.focus(),250);
  err('الصق مفتاح AI مجاني واضغط الزر — المفاتيح بتتخزن في متصفحك بس.');
}
function proQuickProvider(source){
  const ids={groq:'groqKey',cerebras:'cerebrasKey',gemini:'geminiKey',xai:'xaiKey',
    huggingface:'hfKey',mistral:'mistralKey'}, set=FREE_MODEL_SETS[source];
  if(!set) return;
  const input=proEl(ids[source]), key=(input?.value||'').trim();
  if(!key){ err('الصق المفتاح الأول من '+set.label); return; }
  addTemplates();
  const list=providers(), owner=list.find(p=>p.name.toLowerCase()===source);
  if(!owner) list.push({name:source,base_url:set.base,model:set.models[0],api_key:key,enabled:true});
  else owner.api_key=key;
  if(!saveProviders(list)) return;
  addFreeModels(source);
  if(input) input.value='';
  proFillModels(); renderProviders();
  const n=providers().filter(p=>p.api_key&&p.enabled&&p.base_url&&p.model).length;
  err(`تم ✅ ${set.label} — ${n} موديل جاهز.`+(set.paid?' كل طلب بيتحسب على مفتاحك.':''));
}
function proUseLocalBridge(){
  const list=providers(), base='http://localhost:8767/v1', model='openai/gpt-oss-120b';
  const found=list.find(p=>p.base_url===base&&p.model===model);
  if(found) found.enabled=true;
  else list.push({name:'groq-local',base_url:base,model,api_key:'local',enabled:true});
  saveProviders(list); renderProviders(); proFillModels();
  err('اتضاف موديل Groq المحلي. لو الجسر شغال (`python scripts/local_ai_bridge.py`) اسأل دلوقتي — المفتاح مش موجود في المتصفح.');
}
function proKeyAction(action){
  if(action==='templates') addTemplates();
  else if(action==='groq') addFreeModels('groq');
  else if(action==='cerebras') addFreeModels('cerebras');
  else if(action==='status') showSaveStatus();
  proFillModels();
}
function proFillModels(){
  const sel=proEl('proModel'); if(!sel) return;
  const list=providers().filter(p=>p.api_key&&p.enabled&&p.base_url&&p.model);
  sel.innerHTML=list.length?list.map((p,i)=>`<option value="${i}">${esc(p.name)} — ${esc(p.model)}</option>`).join('')
    :'<option value="">مفيش موديلات — افتح «مفاتيح AI»</option>';
  const prefs=proPrefs();
  if(prefs.model!==undefined && +prefs.model<list.length) sel.value=String(prefs.model);
}
function proFailKey(p){ return 'market-ai-fail-'+p.base_url+'|'+p.model; }
function markProviderFail(p,minutes){
  try{ localStorage.setItem(proFailKey(p),String(Date.now()+(minutes||10)*60000)); }catch(e){}
}
function markProviderOK(p){ try{ localStorage.removeItem(proFailKey(p)); }catch(e){} }
function proEnabledModels(){ return providers().filter(p=>p.api_key&&p.enabled&&p.base_url&&p.model); }
function proSortedModels(){
  const now=Date.now();
  return proEnabledModels().slice().sort((a,b)=>{
    let ta=0,tb=0;
    try{ ta=Number(localStorage.getItem(proFailKey(a))||0); tb=Number(localStorage.getItem(proFailKey(b))||0); }catch(e){}
    return (ta>now?1:0)-(tb>now?1:0);
  });
}
function proActiveModels(){
  // The dropdown is built from the stored order — keep that index intact.
  // Failure-based reordering applies only to harmony and to failover fallbacks.
  const all=proEnabledModels(), sel=proEl('proModel');
  if(proEl('proHarmony')?.checked) return proSortedModels().slice(0,4);
  const i=sel?Number(sel.value||0):0;
  return all[i]?[all[i]]:(all[0]?[all[0]]:[]);
}

/* ---------- grounded context ---------- */
function withTimeout(p,ms,fallback){
  return Promise.race([p,new Promise(r=>setTimeout(()=>r(fallback),ms))]);
}
async function quickPrice(symbol){
  if(symbol==='XAUUSD'||symbol==='XAGUSD'){
    try{
      const d=await getJSON('https://api.gold-api.com/price/'+(symbol==='XAUUSD'?'XAU':'XAG'),3500);
      const p=Number(d.price); return isFinite(p)?p:null;
    }catch(e){ return null; }
  }
  if(symbol==='BTCUSD'||symbol==='ETHUSD'){
    try{
      const pair=symbol==='BTCUSD'?'BTCUSDT':'ETHUSDT';
      const d=await getJSON('https://api.binance.com/api/v3/ticker/price?symbol='+pair,3500);
      const p=Number(d.price); return isFinite(p)?p:null;
    }catch(e){ return null; }
  }
  return null;
}
async function buildProContext(withBasics=true){
  const symbol=proEl('proSymbol')?.value||'XAUUSD';
  const interval=proEl('proInterval')?.value||'H4';
  const ctx={generated_at:new Date().toISOString().slice(0,19),instrument:symbol,timeframe:interval,mode:'ANALYSIS ONLY'};
  let livePrice=null;
  if(symbol!=='XAUUSD'){
    try{ livePrice=await withTimeout(quickPrice(symbol),4000,null); }catch(e){}
  }
  let snap=null;
  // Gold runs on the live path first: real candles + live spot, indicators computed here.
  if(symbol==='XAUUSD'){
    try{ snap=await withTimeout(liveGoldSnapshot(interval),9000,null); }catch(e){}
  }
  if(!snap){
    try{ snap=await withTimeout(staticSnapshot(symbol,interval),4000,null); }catch(e){}
    if(!snap||!((snap.indicators||{}).last)){
      try{ snap=await withTimeout(marketSnapshot(symbol,interval),9000,null); }catch(e){}
    }
  }
  // Saved news is only ever passed as a dated archive — never as fresh news.
  let archived=null, archivedAt=null;
  if(snap && snap.live){
    if(withBasics){
      const base=await withTimeout(staticSnapshot(symbol,interval),3000,null);
      if(base){
        if((!snap.macro||!snap.macro.length) && base.macro && base.macro.length) snap.macro=base.macro;
        if(base.news && base.news.length){ archived=base.news; archivedAt=base.generated_at; }
      }
    }else if(PRO_CTX){
      snap.macro=(PRO_CTX.market&&PRO_CTX.market.macro)||[];
      if(PRO_CTX.archived_news) ctx.archived_news=PRO_CTX.archived_news;
    }
    PRO_CANDLES=(snap.candles && snap.candles.length>=120) ? snap.candles : null;
    PRO_CANDLES_RAW=(snap.raw_candles && snap.raw_candles.length>=120) ? snap.raw_candles : null;
    PRO_CANDLES_TF=snap.interval||interval;
    // The snapshot's raw bars are the same PAXG candles gateCandles would fetch,
    // so seed the per-timeframe cache instead of requesting them again.
    if(PRO_CANDLES_TF && PRO_CANDLES_RAW) LIVE_BARS[PRO_CANDLES_TF]={at:Date.now(),candles:PRO_CANDLES_RAW};
  }
  PRO_LIVE_CHART = (snap && snap.live && snap.chart && snap.chart.length>=20) ? snap.chart : null;
  if(snap&&((snap.indicators||{}).last||livePrice!==null)){
    const i=snap.indicators||{}, warnings=[...(snap.warnings||[])];
    const age=snap.generated_at&&isFinite(Date.parse(snap.generated_at))?Date.now()-Date.parse(snap.generated_at):Infinity;
    if(!snap.live){
      if(age>24*3600*1000) warnings.push('بيانات المؤشرات من نسخة GitHub (قد تكون قديمة) — استخدم السعر اللحظي.');
      if(livePrice!==null) warnings.push('سعر لحظي: '+livePrice);
    }
    ctx.market={label:snap.label||SYMBOLS[symbol]?.label,source_snapshot:snap.generated_at,
      source:snap.live?'live':'snapshot',basis_pct:snap.basis_pct??null,spot_source:snap.spot_source||null,
      as_of:snap.as_of||snap.generated_at||null,
      price:snap.live?i.last:(livePrice!==null?livePrice:i.last),last:snap.live?i.last:(livePrice!==null?livePrice:i.last),
      snapshot_price:i.last,change_pct:i.change_pct,
      ema20:i.ema20,ema50:i.ema50,sma200:i.sma200,rsi14:i.rsi14,atr14:i.atr14,atr_pct:i.atr_pct,
      trend:i.trend,high20:i.high20,low20:i.low20,bars:i.bars,
      recent_candles:(snap.recent_candles||[]).slice(-8),
      macro:(snap.macro||[]).map(x=>({symbol:x.symbol,label:x.label,price:x.price,
        change_pct:x.change_pct,as_of:x.as_of||null})),
      warnings};
  }else{
    ctx.market={price:livePrice,error:'مفيش بيانات سوق متاحة دلوقتي — الموديل هيجاوب بدون أرقام سوق.'};
  }
  // SMC / ICT structure on the same closed bars the rules engine reads.
  try{
    const smcCs = (PRO_CANDLES_RAW && PRO_CANDLES_RAW.length>=30) ? PRO_CANDLES_RAW
                : (PRO_CANDLES && PRO_CANDLES.length>=30) ? PRO_CANDLES : null;
    if(smcCs && typeof SMC!=='undefined'){ ctx.smc = SMC.analyze(smcCs); PRO_SMC = ctx.smc; }
  }catch(e){}
  if(!ctx.archived_news){
    const savedNews=snap?snap.news:null;
    if(savedNews && savedNews.length){ archived=savedNews; archivedAt=(snap&&snap.generated_at)||null; }
    if(archived && archived.length){
      ctx.archived_news={as_of:archivedAt||null,
        note:'أرشيف محفوظ من نسخة سابقة — مش أخبار لحظية، ممنوع البناء عليه',
        items:archived.slice(0,5).map(n=>({title:n.title,published:n.published||null,
          age_hours:ageHours(n.published)}))};
    }
  }
  // Quality gate: a weak backtested setup gets no trade recommendation.
  try{
    const g=await ensureGate();
    ctx.quality_gate={pass:!!g.pass,pf:g.pf,trades:g.trades,minPF:g.minPF,minTrades:g.minTrades,
      profile:g.prof||profFor(interval),label:g.label||null,avg_hold:g.hold||null,
      bars:g.bars||null,full:g.full||null,source:g.source||null,error:g.error||null,at:g.at||null};
    // The rules engine's own read on the same closed bars, so the model argues with it
    // instead of inventing a direction that contradicts the backtested setup.
    const plan=(typeof strategyPlan==='function')?planFor(GATE_CANDLES,profFor(interval)):null;
    // The rules run on the raw PAXG bars; the levels the model must quote are the
    // broker levels, so shift them onto the live quote basis (ATR/RSI are unchanged).
    const bf=(ctx.market&&isFinite(ctx.market.basis_pct))?1+ctx.market.basis_pct/100:1;
    const lvl=v=>(v==null?null:+(v*bf).toFixed(2));
    if(plan) ctx.strategy_signal={source:'rules',symbol,timeframe:interval,bias:plan.bias,
      entry:lvl(plan.entry),stop:lvl(plan.stop),targets:plan.targets?plan.targets.map(lvl):plan.targets,
      rr:plan.rr,atr:plan.atr,rsi:plan.rsi,close:lvl(plan.close),
      bar:plan.t?new Date(plan.t*1000).toISOString():null,basis:'closed bars, calibrated to the live quote',
      basis_pct:bf===1?null:+((bf-1)*100).toFixed(3)};
  }catch(e){}

  // Real internet search attached to the context the AI sees.
  if(withBasics){
    try{
      const web=await withTimeout(webResearch(symbol),15000,null);
      if(web && web.results && web.results.length){
        ctx.web_search={queried_at:web.queried_at,
          results:web.results.slice(0,8).map(r=>({title:r.title,source:r.source,published:r.published,
            age_min:newsAgeMin(r.published),link:r.link}))};
      }
    }catch(e){}
  }else if(PRO_CTX && PRO_CTX.web_search){
    ctx.web_search=PRO_CTX.web_search;
  }

  // Backtest is used as a quality gate only (quality_gate) — no strategy levels are injected.

  return ctx;
}
function emaSeries(vals,p){
  const k=2/(p+1); let e=vals[0]; const out=[e];
  for(let i=1;i<vals.length;i++){ e=vals[i]*k+e*(1-k); out.push(e); }
  return out;
}
function paintCtxChart(cs){
  const box=proEl('ctxChart'); if(!box) return;
  const cl=(cs||[]).map(c=>c.c);
  if(cl.length<20){ box.innerHTML=''; return; }
  const e20=emaSeries(cl,20), e50=emaSeries(cl,50);
  const all=[...cl,...e20,...e50], min=Math.min(...all), max=Math.max(...all), span=max-min||1;
  const w=300,hgt=70,pad=4;
  const line=a=>a.map((v,i)=>((pad+i*(w-2*pad)/(a.length-1)).toFixed(1)+','+(pad+(max-v)*(hgt-2*pad)/span).toFixed(1))).join(' ');
  box.innerHTML='<svg viewBox="0 0 '+w+' '+hgt+'" preserveAspectRatio="none">'+
    '<polyline points="'+line(cl)+'" fill="none" stroke="#6c8cff" stroke-width="1.7"/>'+
    '<polyline points="'+line(e20)+'" fill="none" stroke="#2bd9a8" stroke-width="1.1" opacity=".85"/>'+
    '<polyline points="'+line(e50)+'" fill="none" stroke="#8c96ae" stroke-width="1" opacity=".7"/>'+
    '</svg>';
}
function drawCtxChart(symbol,tf){
  const box=proEl('ctxChart'); if(!box) return;
  if(PRO_LIVE_CHART && PRO_LIVE_CHART.length>=20){ paintCtxChart(PRO_LIVE_CHART.slice(-60)); return; }
  const useTf=['M15','M30','H1','H4','D1'].includes(tf)?tf:'D1';
  loadHistory(symbol,useTf).then(h=>paintCtxChart(h.candles.slice(-60))).catch(()=>{ box.innerHTML=''; });
}
async function refreshContext(quiet){
  const btn=proEl('ctxBtn'), stamp=proEl('ctxStamp');
  if(btn && !quiet) btn.disabled=true;
  if(stamp && !quiet) stamp.textContent='جاري سحب بيانات السوق...';
  // The history file is the heavy download: start it before the live snapshot so the
  // gate lands as soon as its bytes arrive instead of queueing behind the ticker.
  const gateReady=ensureGate();
  // The verdict is independent of the AI context: show it the moment it is computed
  // instead of waiting for the news search and macro snapshot to finish.
  gateReady.then(function(g){ renderGate(g); renderRules(); renderPlan(); }).catch(function(){});
  try{
    PRO_CTX=await buildProContext(!quiet); await gateReady; PRO_CTX_AT=Date.now();
    const m=PRO_CTX.market||{};
    // A failed fetch must not blank the panel: keep the last good numbers and say so.
    if(m.error || !isFinite(Number(m.price))){
      const last=ctxLastLoad();
      if(last && last.market && isFinite(Number(last.market.price))){
        PRO_CTX.market=Object.assign({},last.market,{stale:true,stale_at:last.saved_at,error:null});
      }
    }else{
      ctxLastSave(m);
    }
    const shown=PRO_CTX.market||{};
    if(stamp){
      const t=new Date().toLocaleTimeString('ar-EG',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
      stamp.innerHTML=(shown.stale?'<span class="stale-dot"></span>'
          :shown.source==='live'?'<span class="live-dot"></span>':'')+
        esc(PRO_CTX.instrument||'')+' / '+esc(PRO_CTX.timeframe||'')+' · '+esc(t)+
        (shown.stale?(' · آخر بيانات محفوظة '+(ageLabel(shown.stale_at)==='الآن'?'قبل لحظات':esc(ageLabel(shown.stale_at))))
          :(m.error?' · '+esc(m.error):''));
    }
    const ind=proEl('ctxInd');
    if(ind) ind.innerHTML=renderIndicators(shown, ageLabel(shown.as_of||shown.indicators_as_of||shown.source_snapshot)).replace(/undefined/g,'-');
    renderTickLine();
    renderMacro(shown.macro);
    renderGate(PRO_CTX.quality_gate||null);
    renderRules();
    renderPlan();
    confluenceRows(PRO_CTX.instrument||'XAUUSD',!quiet).then(renderConfluence).catch(()=>{});
    renderWebNews(PRO_CTX.web_search||null);
    drawCtxChart(PRO_CTX.instrument,PRO_CTX.timeframe);
  }catch(e){ if(stamp) stamp.textContent='خطأ في تحديث السياق: '+e.message; }
  finally{ if(!quiet && btn) btn.disabled=false; }
}
/* ---------- live tick line (dealer quote anchored, PAXG trades fill the seconds) ---------- */
var TICK_TIMER=null;
function renderTickLine(){
  const box=proEl('liveTick'); if(!box) return;
  const t=(typeof GOLD_TICK!=='undefined')?GOLD_TICK:null;
  const price=t&&t.price?t.price:null;
  if(!price){ box.innerHTML='<span class="muted tiny">السعر اللحظي بيتحمّل…</span>'; return; }
  const age=t&&t.at?Math.max(0,Math.round((Date.now()-t.at)/1000)):null;
  const fresh=age!==null&&age<=6;
  const parts=['<b class="tk-px">'+esc(fmt(price))+'</b>',
    '<span class="tk-chip'+(fresh?' live':'')+'">'+((fresh)?'حي · كل ٣ ثواني':'فيد البروكر')+'</span>'];
  if(t&&t.bid&&t.ask) parts.push('<span class="tk-ba">bid '+esc(fmt(t.bid))+' · ask '+esc(fmt(t.ask))+'</span>');
  if(t&&t.spread) parts.push('<span class="tk-ba">سبريد '+esc(t.spread)+'</span>');
  const src=(typeof GOLD_SPOT_SOURCE!=='undefined'&&GOLD_SPOT_SOURCE)?GOLD_SPOT_SOURCE:null;
  if(src) parts.push('<span class="tk-ba">'+esc(String(src).replace(/_/g,' '))+'</span>');
  if(t&&t.agree===false) parts.push('<span class="tk-ba tk-warn">⚠ المصادر مختلفة '+esc(fmt(t.deviation_pct))+'%</span>');
  if(age!==null) parts.push('<span class="tk-age"><i class="tk-dot'+(age<=5?' on':'')+'"></i>'
    +(age<2?'دلوقتي':age+'ث')+'</span>');
  box.innerHTML=parts.join('');
}
var TICK_TICKS=0;
function startTickLine(){
  if(TICK_TIMER) clearInterval(TICK_TIMER);
  // Coming back to the tab (or unlocking the phone) must repaint at once, not after 3s.
  if(!window.__tickVis){
    window.__tickVis=true;
    document.addEventListener('visibilitychange',function(){
      if(document.hidden) return;
      if(typeof refreshGoldTick==='function') refreshGoldTick().then(renderTickLine).catch(function(){ renderTickLine(); });
    });
  }
  TICK_TIMER=setInterval(async function(){
    if(document.hidden) return;
    if((proEl('proSymbol')?.value||'XAUUSD')!=='XAUUSD'){ renderTickLine(); return; }
    // Re-read the broker quote every third beat (~3s) and repaint the age each beat.
    if(TICK_TICKS++ % 3 === 0 && typeof refreshGoldTick==='function'){
      try{ await refreshGoldTick(); }catch(e){}
    }
    renderTickLine();
  },1000);
}
/* Live gold ticker: refreshes price/indicators every 15s while the page is visible. */
var LIVE_TIMER=null;
function startLiveTicker(){
  stopLiveTicker();
  LIVE_TIMER=setInterval(function(){
    if(document.hidden || PRO_BUSY) return;
    if((proEl('proSymbol')?.value||'XAUUSD')!=='XAUUSD') return;
    refreshContext(true);
  },15000);
}
function stopLiveTicker(){ if(LIVE_TIMER){ clearInterval(LIVE_TIMER); LIVE_TIMER=null; } }

/* ---------- backtest quality gate ---------- */
/* Gold only trades while the market is open, so the gate and the signal skip bars that
   opened during a closed window. ATR still comes from the full series (memoised per
   series object) so closed-market gaps can't inflate stops and targets. */
var ATR_MAPS=new WeakMap();
function atrFor(cs){
  if(!cs) return null;
  let m=ATR_MAPS.get(cs);
  if(!m){ m=atrLookup(cs); ATR_MAPS.set(cs,m); }
  return m;
}
function sessionBars(cs){ try{ return MarketSession.marketBars(cs); }catch(e){ return cs||[]; } }
/* Each timeframe is judged by the studied profile that belongs to it, so H4 trades the
   short-term rule it was actually tested with instead of borrowing D1's. */
const FRAME_PROFILE={D1:'swing',H4:'fast',H1:'swing',M30:'swing',M15:'swing'};
function profFor(tf){ return FRAME_PROFILE[tf]||'swing'; }
const TF_MIN={M15:15,M30:30,H1:60,H4:240,D1:1440};
function holdLabel(bars,tf){
  if(!bars) return null;
  const mins=Math.round(bars*(TF_MIN[tf]||60));
  if(mins<90) return mins+' دقيقة';
  const hours=Math.round(mins/60);
  return hours<36?(hours+' ساعة'):(Math.round(hours/24)+' يوم');
}
function planFor(cs,prof){ return (cs&&cs.length)?strategyPlan(sessionBars(cs),atrFor(cs),prof||'swing'):null; }
// What each frame's gate scored on the half of its history it never saw, for the panel.
var OOS={};
function gateFromCandles(cs,symbol,tf,source,prof){
  const key=prof||profFor(tf), P=PROFILES[key]||STRAT;
  const bars=sessionBars(cs), atr=atrFor(cs);
  const g=gateVerdict(bars,atr,key,{tf});
  const trades=backtest(bars,atr,key), stats=stratStats(trades);
  // One verdict for the card, the journal and the cloud alert: the base rules plus the
  // net-of-cost, stress-cost, out-of-sample and consecutive-slice checks. The gate can no
  // longer pass a frame whose own journal panel says it failed outside its window.
  const gc=gateCost();
  const gf=JL.gateFull({base:g,trades:trades,bars:bars,cfg:gc.cost,riskUsd:gc.riskUsd});
  OOS[tf]=Object.assign({at:Date.now()},gf.oos);
  return {symbol,tf,prof:key,label:P.label||null,
    pass:gf.pass,checks:gf.checks,reasons:gf.reasons,
    trades:stats.trades,pf:stats.profit_factor,pfNet:gf.pfNet,stressPf:gf.stressPf,oosNet:gf.oosNet,
    oos:gf.oos,wf:gf.wf,
    win_rate:stats.win_rate,max_dd:stats.max_dd,
    total_r:stats.total_r,avg_bars:stats.avg_bars,hold:holdLabel(stats.avg_bars,tf),sl:P.sl,tp:P.tp,
    minTrades:g.minTrades,minPF:g.minPF,maxDD:g.maxDD,dd:g.dd,recent:g.recent,
    bars:bars.length,full:cs.length,dropped:cs.length-bars.length,source:source||null,at:new Date().toISOString()};
}
/* «النمط» orders the frames instead of locking the trade to one of them: short-term
   stays on H4, swing leans on D1, and auto simply takes the best passing gate. */
var MODE_LABEL={auto:'تلقائي',fast:'قصير المدى',swing:'سوينج',scalp:'سكالب تجريبي'};
var MODE_FRAMES={auto:['D1','H4'],fast:['H4','H1'],swing:['D1','H4'],scalp:['M15','M30']};
function proMode(){ const v=proPrefs().mode||'auto'; return MODE_FRAMES[v]?v:'auto'; }
// Stitch the long saved history with the live candles, scaling the live leg to the
// history's price basis so the seam doesn't look like a fake gap.
// candle.t is in SECONDS (Binance kline open time / 1000)
const GATE_TF_SEC={M15:900,M30:1800,H1:3600,H4:14400,D1:86400};
function gateTfSec(tf){ return GATE_TF_SEC[tf]||0; }
// The newest live candle is still forming and its price is rewritten on every tick,
// so a backtest over it changes on each refresh. The gate only judges closed bars.
function closedOnly(cs,tf){
  const step=gateTfSec(tf);
  if(!step||!cs||cs.length<2) return cs||[];
  const cut=Math.floor(Date.now()/1000/step)*step;
  const out=cs.filter(c=>c.t<cut);
  return out.length>=2?out:cs.slice(0,-1);
}
// Saved D1 history is stamped at 05:00 UTC while Binance opens the day at 00:00,
// so the two legs share no timestamps at all. Snap everything to the candle grid.
function snapTime(cs,tf){
  const step=gateTfSec(tf);
  if(!step||!cs) return cs||[];
  return cs.map(c=>{ const t=Math.floor(c.t/step)*step; return t===c.t?c:{...c,t}; });
}
// Both legs arrive already snapped to the candle grid and closed-only.
function mergeSeries(hist,live){
  if(!hist||!hist.length) return live||[];
  if(!live||!live.length) return hist;
  const byT=new Map(hist.map(c=>[c.t,c.c]));
  const ratios=[];
  live.forEach(c=>{ const h=byT.get(c.t); if(h&&c.c) ratios.push(h/c.c); });
  let factor=1;
  if(ratios.length>=5){ ratios.sort((a,b)=>a-b); factor=ratios[Math.floor(ratios.length/2)]; }
  factor=+factor.toFixed(4); // fixed 0.01% grid so tick noise can't move the seam
  const scaled=factor===1?live:live.map(c=>({...c,o:c.o*factor,h:c.h*factor,l:c.l*factor,c:c.c*factor}));
  const map=new Map();
  hist.forEach(c=>map.set(c.t,c));
  scaled.forEach(c=>map.set(c.t,c));
  return [...map.values()].sort((a,b)=>a.t-b.t);
}
// Closed PAXG bars for one timeframe, shared by every panel that needs them.
var LIVE_BARS={};
function liveGoldBars(tf){
  const hit=LIVE_BARS[tf];
  if(hit && Date.now()-hit.at<2*60*1000) return Promise.resolve(hit.candles);
  if(typeof fetchGoldCandles!=='function') return Promise.resolve(hit?hit.candles:null);
  return fetchGoldCandles(tf).then(function(cs){
    LIVE_BARS[tf]={at:Date.now(),candles:cs}; return cs;
  }).catch(function(){ return hit?hit.candles:null; });
}
async function gateCandles(symbol,tf){
  let hist=null, live=null;
  // Only H1/H4/D1 have saved history; M15/M30 live on the live candles alone,
  // otherwise the gate would wait on dead CORS proxies and freeze the panel.
  const HIST_TFS=['M15','M30','H1','H4','D1'];
  // Judge gold on the raw PAXG bars (same basis as the saved file, so the calibration
  // factor is exactly 1). Both legs leave together: the saved file is the heavy
  // download and must never queue behind the live candles.
  const histP=(!HIST_TFS.includes(tf) && symbol==='XAUUSD')?Promise.resolve(null)
    :withTimeout(loadHistory(symbol,tf),8000,null).catch(()=>null);
  const liveP=(symbol==='XAUUSD')?liveGoldBars(tf).catch(()=>null):Promise.resolve(null);
  const legs=await Promise.all([histP,liveP]);
  if(legs[0]&&legs[0].candles) hist=legs[0].candles;
  live=legs[1]||null;
  if(live) live=closedOnly(snapTime(live,tf),tf);
  // loadHistory can fall back to a live fetch, so the history leg is filtered here too.
  if(hist) hist=closedOnly(snapTime(hist,tf),tf);
  if(hist && hist.length>=100 && live && live.length) return {candles:mergeSeries(hist,live),source:'history+live'};
  if(hist && hist.length>=100) return {candles:hist,source:'history'};
  if(live && live.length>=100) return {candles:live,source:'live'};
  return {candles:null,source:'none'};
}
async function ensureGate(){
  const symbol=proEl('proSymbol')?.value||'XAUUSD', tf=proEl('proInterval')?.value||'H4';
  const key=symbol+':'+tf;
  if(GATE_CACHE.key===key && Date.now()-GATE_CACHE.at<10*60*1000) return GATE_CACHE.data;
  if(GATE_INFLIGHT && GATE_INFLIGHT.key===key) return GATE_INFLIGHT.p;
  const p=runGate(symbol,tf,key).finally(function(){
    if(GATE_INFLIGHT && GATE_INFLIGHT.p===p) GATE_INFLIGHT=null;
  });
  GATE_INFLIGHT={key:key,p:p};
  return p;
}
async function runGate(symbol,tf,key){
  const got=await gateCandles(symbol,tf);
  GATE_CANDLES=(got.candles && got.candles.length>=100)?got.candles:null;
  if(!got.candles || got.candles.length<100){
    return {symbol,tf,pass:false,trades:0,pf:0,bars:(got.candles||[]).length,source:got.source,
      error:'مفيش شموع كفاية للباكتيست',minPF:STRAT.minPF,minTrades:STRAT.minTrades};
  }
  const g=gateFromCandles(got.candles,symbol,tf,got.source,profFor(tf));
  GATE_CACHE={key,at:Date.now(),data:g};
  // Share the verdict with the service worker so background alerts never fire
  // for a setup the gate rejected.
  try{
    const c=await caches.open('market-ai-gate-v1');
    const prev=await c.match('gates').then(x=>x&&x.text()).catch(()=>null);
    let map={}; try{ map=prev?JSON.parse(prev):{}; }catch(e){}
    map[tf]={symbol,pass:g.pass,pf:g.pf,pfNet:g.pfNet,stressPf:g.stressPf,
      oos:g.oos&&g.oos.level,wf:g.wf&&g.wf.level,trades:g.trades,at:Date.now()};
    await c.put('gates', new Response(JSON.stringify(map)));
  }catch(e){}
  return g;
}
var CTX_LAST_KEY='market-ai-ctx-last-v1';
function ctxLastSave(market){
  try{ localStorage.setItem(CTX_LAST_KEY,JSON.stringify({saved_at:new Date().toISOString(),market:market})); }catch(e){}
}
function ctxLastLoad(){ try{ return JSON.parse(localStorage.getItem(CTX_LAST_KEY)||'null'); }catch(e){ return null; } }
function renderGate(g){
  const box=proEl('ctxGate'); if(!box) return;
  // A context without a verdict must not erase the one already on screen.
  if(!g){ if(GATE_CACHE.data) return; box.className='gate'; box.innerHTML=''; return; }
  box.className='gate '+(g.pass?'ok':'bad');
  // When the first real verdict landed — handy for measuring the boot path.
  if(!document.documentElement.dataset.gateReadyAt && !g.error)
    document.documentElement.dataset.gateReadyAt=String(Math.round(performance.now()));
  const src=g.source==='history+live'?'حي + محفوظ':g.source==='live'?'حي':g.source==='history'?'محفوظ':'';
  const reasons=(g.checks||[]).filter(function(c){ return !c.ok; }).map(function(c){ return c.label; });
  if(!g.pass && !g.error && !reasons.length){
    if(!(g.pf>=g.minPF)) reasons.push('PF ≥ '+g.minPF);
    if(!(g.trades>=g.minTrades)) reasons.push(g.minTrades+' صفقة');
    if(g.maxDD!=null && !(g.max_dd<=g.maxDD) && !(g.dd<=g.maxDD)) reasons.push('DD ≤ '+g.maxDD+'R');
    if(g.recent && g.recent.ok===false) reasons.push('النافذة الأخيرة PF ≥ 1.05');
  }
  box.innerHTML='<b>بوابة الباكتيست</b>'+(g.label?(' · '+esc(g.label)):'')+' · '+(g.pass?'مقبول ✅':'مرفوض ⛔')+
    (g.error?(' · '+esc(g.error)):(' · PF صافي '+esc(fmt(g.pfNet!=null?g.pfNet:g.pf))+
      (g.pfNet!=null?' (خام '+esc(fmt(g.pf))+')':'')+' · '+esc(g.trades)+' صفقة'+
      (g.max_dd!=null?' · DD '+esc(g.max_dd)+'R':'')+
      (g.stressPf!=null?' · إجهاد '+esc(fmt(g.stressPf)):'')+
      (g.oos?(' · خارج '+esc(fmt(g.oos.oosPf))+(g.oos.level==='ok'?' ✅':' ⚠️')):'')+
      (g.wf?(' · شرائح '+esc(g.wf.passed)+'/'+esc(g.wf.total)):'')+
      (g.hold?(' · متوسط صفقة '+esc(g.hold)):'')+' · '+
      (g.full?esc(g.bars)+' من '+esc(g.full)+' شمعة جلسة':esc(g.bars)+' شمعة')))+
    (!g.pass && !g.error && g.oosNet!=null
      ?(' · <i>الرفض '+(g.oosNet<0?'منع خسارة ':'ضيّع ')+esc(fmt(Math.abs(+g.oosNet).toFixed(1)))+'R خارج العيّنة</i>'):'')+
    (src?(' · <i>'+esc(src)+(g.at?' · '+esc(ageLabel(g.at)):'')+'</i>'):'')+
    (g.pass?'':(' <i>المطلوب: '+esc(reasons.length?reasons.slice(0,3).join(' · ')+(reasons.length>3?' …':''):('PF صافي ≥ '+g.minPF+' و'+g.minTrades+' صفقة'))+'</i>'));
}
/* ---------- rules signal card (strategy.js is the only source of the rules) ---------- */
function marketShut(){
  try{ return typeof sessionStateAt==='function' && !sessionStateAt(Date.now()); }catch(e){ return false; }
}
function rulesBias(b){
  const s=String(b||'WAIT').toUpperCase();
  return {b:s,cls:(s==='BUY'||s==='SELL')?s.toLowerCase():'wait'};
}
function renderRules(){
  const out=proEl('rulesOut'), stamp=proEl('rulesStamp'); if(!out) return;
  const prof=profFor(proEl('proInterval')?.value||'H4'), P=PROFILES[prof]||STRAT;
  const plan=planFor(GATE_CANDLES,prof);
  if(!plan){
    out.innerHTML='<p class="muted tiny">محتاج شموع مقفولة أكتر على الإعداد ده ('+(P.slow+3)+' شمعة على الأقل) عشان أحسب الإشارة.</p>';
    if(stamp) stamp.textContent='—';
    return;
  }
  const d=rulesBias(plan.bias), rows=[['الاتجاه','<b class="rec-dir '+d.cls+'">'+esc(d.b)+'</b>']];
  // Levels come from the raw PAXG bars; quote them on the live broker basis so they
  // can be placed at the price the user sees. ATR/RSI stay exactly as backtested.
  const bf=(PRO_CTX&&PRO_CTX.market&&isFinite(PRO_CTX.market.basis_pct))?1+PRO_CTX.market.basis_pct/100:1;
  const onBasis=v=>(v==null?null:v*bf);
  if(d.b!=='WAIT'){
    rows.push(['الدخول',esc(fmt(onBasis(plan.entry)))],['الوقف',esc(fmt(onBasis(plan.stop)))],
      ['الهدف',esc((plan.targets||[]).map(v=>fmt(onBasis(v))).join(' / '))],['R:R',esc(fmt(plan.rr))]);
  }
  rows.push(['ATR14',esc(fmt(plan.atr))],['RSI14',esc(fmt(plan.rsi))]);
  out.innerHTML=rows.map(x=>'<div class="rec-row"><span>'+x[0]+'</span>'+x[1]+'</div>').join('')+
    '<p class="rec-note">'+(d.b==='WAIT'
      ? 'مفيش كروس جديد على آخر شمعة مقفولة — محتاج RSI يعدّي 50 مع اتجاه EMA'+P.fast+'/EMA'+P.slow+'.'
      : 'من إغلاق آخر شمعة مقفولة: وقف '+plan.slP+'×ATR وهدف '+plan.tpP+'×ATR — نفس قواعد الباكتيست.')+
      (plan.fast!==plan.slow?(' · EMA'+P.fast+' '+(plan.fast>plan.slow?'فوق':'تحت')+' EMA'+P.slow):'')+
      (bf!==1?' · المستويات معايَرة على سعر البروكر':'' )+
      (marketShut()?' · السوق مقفول دلوقتي، فدي آخر شمعة متاحة وهتتأكد بعد الفتح.':'')+'</p>';
  if(stamp) stamp.textContent=plan.t?new Date(plan.t*1000).toLocaleString('ar-EG',
    {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—';
}
/* ---------- trade plan: levels, condition and position size — always explicit ---------- */
var PLAN_PREFS_KEY='market-ai-plan-v1';
function planPrefs(){
  try{ return Object.assign({bal:1000,risk:1,openRisk:5,driftBlock:true},JSON.parse(localStorage.getItem(PLAN_PREFS_KEY)||'{}')); }
  catch(e){ return {bal:1000,risk:1,openRisk:5,driftBlock:true}; }
}
function savePlanPrefs(p){ try{ localStorage.setItem(PLAN_PREFS_KEY,JSON.stringify(p)); }catch(e){} }
/* The card is the answer the user asked for. Once a trade is refused there, a background
   refresh must not paint over it — only pressing «توليد» (or switching frame/mode) does. */
var REC_PIN=null;
function planCap(){ const p=+planPrefs().openRisk; return p>0?p:5; }
// The drift window is one setting, shared by the guard and the panel that explains it.
const DRIFT_OPTS={window:20,minTrades:10};
function driftFor(tf){ return JL.frameDrift(journalLoad(), tf, costCfg(), DRIFT_OPTS); }
function driftBlockOn(){ return planPrefs().driftBlock!==false; }
function saveDriftBlock(on){
  const p=planPrefs(); p.driftBlock=!!on; savePlanPrefs(p);
  err(on?'منع الصفقة على فريم منحرف شغال — لو آخر 20 صفقة أقل من 70% من البوابة مفيش توصية على الفريم ده.'
        :'منع الصفقة على فريم منحرف متوقف — الفريم هيظهر بتحذير بس.');
}
/* A frame the journal says is far behind its gate is refused, not merely flagged: the gate
   alone would keep approving a backtest that no longer matches the market. */
function driftBlockTrade(t, skipped){
  t.driftBlock=true;
  t.driftSkipped=skipped||[];
  const d=t.drift||{};
  t.driftMsg='آخر '+fmt(d.n)+' صفقة على '+t.tf+' PF صافي '+fmt(d.pf)+' مقابل بوابة صافية '+fmt(d.gatePf)+
    ' ('+Math.round((d.ratio||0)*100)+'%) — الأداء الحقيقي أقل بكتير من الباكتيست.';
  t.side='WAIT'; t.entry=null; t.stop=null; t.tp=null; t.kind='none'; t.ready=false;
  return t;
}
/* A setup whose smallest allowed lot risks more than the plan says is not a warning: the
   broker cannot size it down, so the trade is refused outright. */
function riskBlockTrade(t,why){
  t.riskBlock=true;
  t.riskMsg=why||((t.overRisk&&t.wantPct)?('أقل حجم ('+((t.lots||0)).toFixed(2)+' لوت) بيخاطر '+fmt(t.riskAt)+
    '$ = '+fmt(t.riskPct)+'% من حسابك، مش '+fmt(t.wantPct)+'% — محتاج رأس مال '+fmt(t.needBal)+'$ على الأقل.'):'');
  t.side='WAIT'; t.entry=null; t.stop=null; t.tp=null; t.kind='none'; t.ready=false;
  return t;
}
var ORDER_KEY='market-ai-order-v1';
var TF_STEP={M15:900,M30:1800,H1:3600,H4:14400,D1:86400};
function orderStore(){ try{ return JSON.parse(localStorage.getItem(ORDER_KEY)||'{}'); }catch(e){ return {}; } }
function orderSave(m){ try{ localStorage.setItem(ORDER_KEY,JSON.stringify(m)); }catch(e){} }
function renderPlan(){
  const out=proEl('planOut'); if(!out) return;
  const stamp=proEl('planStamp');
  const planProf=profFor(proEl('proInterval')?.value||'H4'), PP=PROFILES[planProf]||STRAT;
  const plan=planFor(GATE_CANDLES,planProf);
  if(!plan){
    out.innerHTML='<p class="muted tiny">محتاج '+(PP.slow+3)+' شمعة مقفولة على الفريم ده عشان أبني الخطة.</p>';
    if(stamp) stamp.textContent='—';
    return;
  }
  const r2=v=>+Number(v).toFixed(2);
  const symbol=proEl('proSymbol')?.value||'XAUUSD', tfv=proEl('proInterval')?.value||'H4';
  const step=TF_STEP[tfv]||3600;
  // When the next bar closes, measured from the clock (not from the saved bar, which
  // can be Friday's while the market is shut).
  const nextBarMs=(Math.floor(Date.now()/(step*1000))+1)*step*1000;
  const minsLeft=Math.max(0,Math.round((nextBarMs-Date.now())/60000));
  const leftText=minsLeft>=60?(Math.floor(minsLeft/60)+'س '+(minsLeft%60)+'د'):(minsLeft+'د');
  const shut=(typeof marketShut==='function')&&marketShut();
  const live=(typeof GOLD_TICK!=='undefined'&&GOLD_TICK.price)||((PRO_CTX&&PRO_CTX.market&&isFinite(PRO_CTX.market.price))?+PRO_CTX.market.price:null);
  const store=orderStore(), k=symbol+':'+tfv;
  let od=store[k];
  // A pending order must be a fixed number: levels are computed once per closed bar
  // and then frozen until that bar is replaced, instead of drifting with the live quote.
  if(!od || od.bar!==plan.t || od.tf!==tfv){
    const bf=(PRO_CTX&&PRO_CTX.market&&isFinite(PRO_CTX.market.basis_pct))?1+PRO_CTX.market.basis_pct/100:1;
    const A=r2(plan.atr*bf);
    const ready=(plan.bias==='BUY'||plan.bias==='SELL');
    const long=ready?plan.bias==='BUY':plan.fast>plan.slow;
    const dir=long?1:-1;
    const x=(typeof rsiCrossLevels==='function')?rsiCrossLevels(sessionBars(GATE_CANDLES),planProf):null;
    const trigger=x?((long?x.up:x.down)||null):null;
    const pending=!ready && trigger!==null;
    const blocked=!ready && trigger===null;
    od={bar:plan.t, tf:tfv, at:Date.now(), ready:ready, pending:pending, blocked:blocked,
      long:long, rsi:plan.rsi, atr:A, bf:bf, trigger:trigger,
      touch:blocked&&x?r2(((long?x.down:x.up)||plan.close)*bf):null};
    if(!blocked){
      const entry=ready?r2(plan.entry*bf):r2(trigger*bf);
      od.entry=entry;
      od.stop=r2(entry-dir*PP.sl*A);
      od.tp=r2(entry+dir*PP.tp*A);
      od.dist=r2(Math.abs(entry-od.stop));
    }
    store[k]=od; orderSave(store);
  }
  const rows=[];
  const state=od.ready?('<b class="rec-dir '+plan.bias.toLowerCase()+'">جاهزة ✅ '+esc(plan.bias)+'</b>')
    :od.pending?'<b class="rec-dir wait">أمر معلّق ⏳</b>'
    :'<b class="rec-dir wait">مفيش أمر</b>';
  rows.push(['الحالة', state]);
  const prefs=planPrefs(), bal=r2(+prefs.bal||0), riskPct=r2(+prefs.risk||0);
  let note='';
  if(!od.blocked){
    rows.push(['الاتجاه', '<b class="rec-dir '+(od.long?'buy':'sell')+'">'+(od.long?'شراء':'بيع')+'</b>']);
    rows.push(['الدخول', esc(fmt(od.entry))+(od.ready?'':' <i class="tiny">(سعر تحقّق الشرط)</i>')]);
    rows.push(['الوقف', esc(fmt(od.stop))+' <i class="tiny">('+PP.sl+'×ATR = '+esc(fmt(od.dist))+' دولار)</i>']);
    rows.push(['الهدف', esc(fmt(od.tp))+' <i class="tiny">('+PP.tp+'×ATR)</i>']);
    rows.push(['R:R', esc('1:'+fmt(PP.tp/PP.sl))]);
    // XAUUSD: 1 lot = 100 oz → 1 USD move = 100 USD per lot.
    const money=r2(bal*riskPct/100);
    const rawLots=od.dist>0?money/(od.dist*100):0;
    const lots=Math.max(0.01,Math.floor(rawLots*100)/100);
    const riskAtLot=r2(od.dist*lots*100), pct=r2(bal>0?riskAtLot/bal*100:0);
    rows.push(['حجم المركز', esc(lots.toFixed(2))+' لوت → مخاطرة <b>'+esc(fmt(riskAtLot))+'$</b> ('+esc(fmt(pct))+'% من الحساب)']);
    const gap=(live&&!od.ready)?r2(od.entry-live):null;
    note=od.ready
      ? 'إشارة على الشمعة المقفولة — الدخول مع فتح الشمعة الجديدة بنفس قواعد الباكتيست.'
      : 'أمر معلّق: '+(od.long?'شراء':'بيع')+' عند إغلاق شمعة '+(od.long?'فوق':'تحت')+' '+esc(fmt(od.entry))+
        ' — ده السعر اللي بيكسّر RSI خط 50 بالظبط'+(gap!==null?(' ('+(gap>0?'+':'')+esc(fmt(gap))+' من السعر الحالي)'):'')+'.';
    note+=' تلغي الخطة لو إغلاق شمعة '+(od.long?'تحت':'فوق')+' '+esc(fmt(od.stop))+' أو انعكس الكروس.';
    if(rawLots<0.01) note+=' ⚠️ أقل حجم على البروكر 0.01 لوت بيخاطر '+esc(fmt(riskAtLot))+'$ = '+esc(fmt(pct))+
      '% من الحساب — كبير؛ إما تصغر الفريم (وقف أصغر) أو تعتبره حساب تجريبي مش حقيقي.';
  }else{
    // No order exists: show why, and never print levels that look like a plan.
    rows.push(['الاتجاه', '<b class="rec-dir '+(od.long?'buy':'sell')+'">'+(od.long?'شراء':'بيع')+' (اتجاه فقط)</b>']);
    note='مفيش أمر معلّق على الفريم ده: RSI عند '+esc(fmt(od.rsi))+' والاتجاه '+(od.long?'صاعد':'هابط')+
      (od.touch?(', فلازم السعر يلمس '+esc(fmt(od.touch))+' الأول عشان RSI يعدّي 50 في الاتجاه التاني، وبعدها الكروس يتحسب من جديد.'):'.')+
      ' مفيش دخول/وقف/هدف هنا لحد ما الشرط يتحقق.';
    if(od.touch&&live) note+=' (المسافة '+(+(od.touch-live).toFixed(2)>0?'+':'')+esc(fmt(r2(od.touch-live)))+' من السعر الحالي)';
  }
  out.innerHTML=rows.map(x=>'<div class="rec-row"><span>'+x[0]+'</span>'+x[1]+'</div>').join('')+
    '<p class="rec-note">'+note+'</p>';
  if(stamp) stamp.innerHTML=esc(tfv)+' · ثابت على شمعة '+
    esc(plan.t?new Date(plan.t*1000).toLocaleString('ar-EG',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—')+
    (shut?' · السوق مقفول — الخطة ثابتة لحد الفتح':' · يعاد حسابه عند إغلاق الشمعة الجارية ('+esc(leftText)+')، ويثبت طولها');
}
/* ---------- D1/H4/H1 confluence, same strategy.js rules per timeframe ---------- */
var CONF_TFS=['D1','H4','H1'];
var CONF={key:'',at:0,rows:null,busy:false};
function confluenceRows(symbol,force){
  if(!force && CONF.key===symbol && CONF.rows && Date.now()-CONF.at<10*60*1000) return Promise.resolve(CONF.rows);
  if(CONF.busy) return Promise.resolve(CONF.rows);
  CONF.busy=true;
  const work=CONF_TFS.map(function(tf){
    return gateCandles(symbol,tf).then(function(got){
      const cs=got.candles;
      if(!cs || cs.length<100) return {tf:tf,error:'شموع قليلة',source:got.source};
      const prof=profFor(tf), g=gateFromCandles(cs,symbol,tf,got.source,prof), plan=planFor(cs,prof);
      return {tf:tf,bias:plan?plan.bias:'WAIT',entry:plan&&plan.entry,stop:plan&&plan.stop,
        targets:plan&&plan.targets,pf:g.pf,trades:g.trades,pass:g.pass,bars:cs.length,
        at:plan&&plan.t,source:got.source};
    }).catch(function(e){ return {tf:tf,error:e.message}; });
  });
  return Promise.all(work).then(function(rows){
    CONF={key:symbol,at:Date.now(),rows:rows,busy:false};
    return rows;
  },function(e){ CONF.busy=false; throw e; });
}
function confluenceVerdict(rows){
  const live=rows.filter(r=>!r.error);
  const buys=live.filter(r=>r.bias==='BUY').length, sells=live.filter(r=>r.bias==='SELL').length,
    waits=live.filter(r=>r.bias==='WAIT').length;
  const passing=live.filter(r=>r.pass).length;
  if(!live.length) return 'مفيش بيانات كفاية على الفريمات التلاتة.';
  const gate=passing?(' · بوابة مقبولة على '+passing+' من '+live.length):' · البوابة مرفوضة على الفريمات المتاحة';
  if(buys===live.length) return 'توافق صاعد على '+live.length+' فريم (BUY)'+gate+' — الإعداد ده اللي الباكتيست شغال عليه.';
  if(sells===live.length) return 'توافق هابط على '+live.length+' فريم (SELL)'+gate+' — الإعداد ده اللي الباكتيست شغال عليه.';
  if(waits===live.length) return 'مفيش إشارة على '+live.length+' فريم (WAIT) — استنى إغلاق شمعة جديدة.';
  return 'الفريمات متعارضة ('+buys+' BUY · '+sells+' SELL · '+waits+' WAIT)'+gate+' — مفيش إجماع، متدخلش.';
}
function confBarTime(t){
  if(!t) return 'مفيش شمعة محسوبة';
  const d=new Date(t*1000);
  return 'آخر شمعة '+d.toLocaleString('ar-EG',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})+
    ' · '+ageLabel(d.toISOString());
}
function renderConfluence(rows){
  const out=proEl('confOut'), stamp=proEl('confStamp'); if(!out) return;
  if(!rows || !rows.length){
    out.innerHTML='<p class="muted tiny">مفيش بيانات كفاية لحساب توافق الفريمات.</p>';
    if(stamp) stamp.textContent='—';
    return;
  }
  out.innerHTML=rows.map(function(r){
    if(r.error) return '<div class="conf-row"><b class="conf-tf">'+esc(r.tf)+'</b>'+
      '<span class="muted tiny">'+esc(r.error)+'</span><span class="conf-gate">—</span></div>';
    const d=rulesBias(r.bias);
    const lv=(d.b!=='WAIT' && r.entry)?(r.tf+' · دخول '+r.entry+' · وقف '+r.stop):r.tf;
    return '<div class="conf-row" title="'+esc(lv)+'"><b class="conf-tf">'+esc(r.tf)+'</b>'+
      '<b class="rec-dir '+d.cls+'">'+esc(d.b)+'</b>'+
      '<span class="conf-gate '+(r.pass?'ok':'bad')+'">'+(r.pass?'PF '+esc(r.pf)+' ✅':'PF '+esc(r.pf)+' ⛔')+'</span>'+
      '<i class="conf-at">'+esc(confBarTime(r.at))+(r.source==='history'?' · من التاريخ المحفوظ':'')+'</i></div>';
  }).join('')+'<p class="conf-note">'+esc(confluenceVerdict(rows))+'</p>';
  if(stamp) stamp.textContent=rows.filter(r=>!r.error).length+'/'+rows.length+' فريم';
}
/* ---------- mandatory gate in chat ---------- */
function wantsTradeDecision(t){
  const s=String(t||'');
  if(/\b(BUY|SELL|entry|stop|target)\b/i.test(s)) return true;
  if(/(توصي|توصية|دخول|أدخل|ادخل|صفقة|إشارة|اشارة|هدف)/.test(s)) return true;
  return /(?:^|\s)(شراء|أشتري|اشتري|بيع|أبيع|ابيع)(?=\s|$|[؟?،,.!])/.test(s);
}
function hasTradeCall(t){
  return /\b(BUY|SELL)\b|(?:^|\s)(شراء|بيع)(?=\s|$)/i.test(t||'');
}
function gateBlockText(g){
  const symbol=proEl('proSymbol')?.value||'XAUUSD', tf=proEl('proInterval')?.value||'H4';
  return '⛔ **بوابة الباكتيست: مفيش توصية على '+symbol+' / '+tf+'**\n'+
    (g.error?g.error:('معامل الربح '+g.pf+' · '+g.trades+' صفقة من '+g.bars+' شمعة'))+
    ' — المطلوب PF ≥ '+g.minPF+' و'+g.minTrades+' صفقة.\n'+
    'التفسير النصي مسموح، لكن BUY/SELL على الإعداد ده ممنوع. جرّب فريم أو أداة تانية.';
}
function enforceGateOnReply(txt,g){
  if(!g || g.pass) return txt;
  if(!hasTradeCall(txt)) return txt;
  return gateBlockText(g)+'\n\n— اتلغى رد الموديل لأنه تضمّن توصية على إعداد مرفوض.';
}

/* ---------- internet search panel ---------- */
function newsAgeMin(p){
  let s=String(p||'');
  if(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) s=s.replace(' ','T')+'Z';
  const t=Date.parse(s);
  return isFinite(t)?Math.max(0,Math.round((Date.now()-t)/60000)):null;
}
function ageHours(p){
  const m=newsAgeMin(p);
  return m===null?null:+(m/60).toFixed(1);
}
function ageLabel(iso){
  // rss2json / TradingView times arrive as ISO or "YYYY-MM-DD HH:MM:SS" in UTC.
  let s=String(iso||'');
  if(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) s=s.replace(' ','T')+'Z';
  const t=Date.parse(s); if(!isFinite(t)) return '';
  const sec=Math.max(0,Math.round((Date.now()-t)/1000));
  if(sec<45) return 'الآن';
  if(sec<3600) return 'قبل '+Math.max(1,Math.round(sec/60))+'د';
  const h=Math.round(sec/3600);
  if(h<48) return 'قبل '+h+'س';
  return 'قبل '+Math.round(h/24)+'ي';
}
function renderMacro(macro){
  const box=proEl('ctxMacro'); if(!box) return;
  const rows=macro||[];
  if(!rows.length){ box.innerHTML=''; return; }
  box.innerHTML=rows.map(x=>{
    const ch=Number(x.change_pct);
    const cls=isFinite(ch)?(ch>0?'pos':ch<0?'neg':''):'';
    return '<div class="macro-cell"><span class="m-label">'+esc(x.symbol)+'</span>'+
      '<b>'+esc(fmt(x.price))+'</b>'+
      '<span class="m-chg '+cls+'">'+(isFinite(ch)?(ch>0?'+':'')+ch.toFixed(2)+'%':'-')+'</span>'+
      '<i class="age">'+esc(ageLabel(x.as_of))+'</i></div>';
  }).join('');
}
function renderWebNews(web){
  const box=proEl('ctxNews'); if(!box) return;
  const rows=(web&&web.results)||[];
  if(!rows.length){
    box.innerHTML='<p class="muted tiny">بحث الإنترنت: مفيش نتائج دلوقتي — التحليل هيعتمد على بيانات السوق.</p>';
    return;
  }
  box.innerHTML='<p class="muted tiny">بحث الإنترنت · '+rows.length+' نتيجة · '+esc(String(web.queried_at||'').slice(11,16))+' UTC</p>'+
    rows.slice(0,5).map(r=>'<a class="news-item" href="'+esc(r.link||'#')+'" target="_blank" rel="noopener"><span>'+
      esc(r.title)+'</span><i>'+esc(ageLabel(r.published))+'</i></a>').join('');
}
async function ensureWebSearch(force){
  const box=proEl('ctxNews');
  if(!PRO_CTX) return null;
  if(force && box) box.innerHTML='<p class="muted tiny">بيدور في الإنترنت...</p>';
  let web=null;
  try{ web=await withTimeout(webResearch(PRO_CTX.instrument||'XAUUSD',!!force),15000,null); }catch(e){}
  if((!web || !web.results || !web.results.length) && window.WEB_SEARCH_CACHE) web=WEB_SEARCH_CACHE.data;
  if(web && web.results && web.results.length){
    PRO_CTX.web_search={queried_at:web.queried_at,
      results:web.results.slice(0,8).map(r=>({...r,age_min:newsAgeMin(r.published)}))};
  }
  renderWebNews(PRO_CTX.web_search || web || null);
  return PRO_CTX.web_search || null;
}

/* ---------- structured recommendation ---------- */
function proLoadRec(){
  try{ return JSON.parse(localStorage.getItem(PRO_REC_KEY)||'null'); }catch(e){ return null; }
}
function proSaveRec(r){ try{ localStorage.setItem(PRO_REC_KEY,JSON.stringify(r)); }catch(e){} }
function renderRec(r){
  if(REC_PIN) return;
  const out=proEl('recOut'); if(!out) return;
  if(!r){ out.innerHTML='<p class="muted tiny">اضغط «توليد» عشان الموديل يطلع دخول ووقف وهدف من البيانات الحالية.</p>'; return; }
  const dir=String(r.bias||'WAIT').toUpperCase();
  const cls=['BUY','SELL','WAIT'].includes(dir)?dir.toLowerCase():'wait';
  const targets=Array.isArray(r.targets)?r.targets.join(' / '):fmt(r.targets);
  // The merge: what the backtested rules say on the same closed bars vs the model.
  const plan=planFor(GATE_CANDLES);
  const tech=String((plan&&plan.bias)||'WAIT').toUpperCase();
  const ai=dir;
  const techCls=['BUY','SELL'].includes(tech)?tech.toLowerCase():'wait';
  const same=tech===ai && ['BUY','SELL'].includes(ai);
  const merge=same?'متطابقين ✅':((tech==='WAIT'||ai==='WAIT')?'رأي واحد بس':'متعارضين ⚠️');
  const mergeCls=same?'ok':((tech==='WAIT'||ai==='WAIT')?'part':'bad');
  out.innerHTML=[
    ['الاتجاه','<b class="rec-dir '+cls+'">'+esc(dir)+'</b>'],
    ['الدخول',esc(fmt(r.entry))],['الوقف',esc(fmt(r.stop))],['الهدف',esc(targets)],
    ['R:R',esc(fmt(r.rr))],
    ['التحليل الفني','<b class="rec-dir '+techCls+'">'+esc(tech)+'</b>'],
    ['رأي الـAI','<b class="rec-dir '+cls+'">'+esc(ai)+'</b>'],
    ['الدمج','<b class="rec-merge '+mergeCls+'">'+esc(merge)+'</b>']
  ].map(x=>'<div class="rec-row"><span>'+x[0]+'</span>'+x[1]+'</div>').join('')+
    '<p class="rec-note">'+esc(fmt(r.conditions||r.wait_conditions))+' · '+esc(fmt(r.risk||r.risk_note))+
      (r.symbol?(' · '+esc(r.symbol)+' / '+esc(r.tf||'')):'')+'</p>';
}
/* ---------- recommendation journal: the only honest measure of reliability ---------- */
const JOURNAL_KEY='market-ai-journal-v1', JOURNAL_MAX=60;
const JOURNAL_EXPIRE={M15:96,M30:72,H1:48,H4:24,D1:10};
function journalLoad(){
  try{ const o=JSON.parse(localStorage.getItem(JOURNAL_KEY)||'null'); return (o&&Array.isArray(o.items))?o.items:[]; }catch(e){ return []; }
}
function journalSave(items){
  try{ localStorage.setItem(JOURNAL_KEY,JSON.stringify({v:1,items:items.slice(0,JOURNAL_MAX)})); return true; }catch(e){ return false; }
}
function smcValidated(){
  const done=journalLoad().filter(i=>i.r!==null&&i.status!=='expired'&&i.smcAligned);
  if(done.length<30) return false;
  const wins=done.filter(i=>i.r>0).length;
  const wr=wins/done.length;
  const gross=done.filter(i=>i.r>0).reduce((a,i)=>a+(i.r||0),0);
  const loss=Math.abs(done.filter(i=>i.r<0).reduce((a,i)=>a+(i.r||0),0));
  const pf=loss>0?gross/loss:Infinity;
  return wr>=0.5 && pf>=1.5;
}
function smcAligned(side, smc){
  if(!smc) return false;
  const trendOk = (side==='BUY' && smc.trend==='up') || (side==='SELL' && smc.trend==='down');
  if(!trendOk) return false;
  const hasOB = Array.isArray(smc.orderBlocks) && smc.orderBlocks.some(o=>(side==='BUY'?o.type==='bull':o.type==='bear') && !o.mitigated);
  const hasFVG = Array.isArray(smc.fvg) && smc.fvg.some(g=>(side==='BUY'?g.type==='bull':g.type==='bear') && !g.filled);
  const hasSweep = Array.isArray(smc.liquidity&&smc.liquidity.sweeps) && smc.liquidity.sweeps.some(s=>(side==='BUY'?s.type==='low_sweep':s.type==='high_sweep'));
  return hasOB || hasFVG || hasSweep;
}
/* Strict SMC mode — the one variant that improved the studied rules on every gold
   config (H4 fast PF 1.42→1.59, H4 swing 1.37→1.69, D1 swing 2.18→2.46, raw and
   session bars identical). It is still research, so it stays a switch, off by default. */
function strictSmcOn(){ const b=proEl('proSmcStrict'); return !!(b&&b.checked); }
function strictSmcBlock(t, smc){
  t.blockedSide=t.side; t.side='WAIT';
  t.entry=null; t.stop=null; t.tp=null; t.kind='none'; t.ready=false;
  t.strictBlock=true; t.smcAligned=false; t.smcTrend=smc?smc.trend:null;
  return t;
}
function journalDrop(id){
  if(!id) return;
  const items=journalLoad().filter(i=>i.id!==id);
  journalSave(items); journalRender();
}
/* ---------- data guard: no level is quoted on an unverifiable price ---------- */
const DATA_MAX_PRICE_AGE=10*60*1000;   // a dealer quote older than 10 min is not live
// A flat 2% limit is wrong for every frame: gold can legitimately travel more than that
// between a D1 close and the live quote, and blocking then hid a perfectly valid shorter
// frame. The limit allows ~2 bars of the frame's own ATR and never drops below the 2% floor.
const DATA_MAX_BASIS_PCT=2;
const DATA_MAX_BASIS_ATR=2;
function basisLimitPct(candles){
  const last=(candles&&candles.length)?candles[candles.length-1]:null;
  if(!last||!(last.c>0)) return DATA_MAX_BASIS_PCT;
  let atr=0;
  try{ atr=(atrFor(candles)?.get(last.t))||0; }catch(e){ atr=0; }
  if(!(atr>0)) return DATA_MAX_BASIS_PCT;
  return Math.max(DATA_MAX_BASIS_PCT,+(atr/last.c*100*DATA_MAX_BASIS_ATR).toFixed(2));
}
function dataGuard(live, tick, candles, tf){
  if(live==null)
    return {block:true,msg:'مش قادر أجيب سعر البروكر دلوقتي — مفيش توصية على سعر مش مؤكد.'};
  if(tick && tick.at && Date.now()-tick.at>DATA_MAX_PRICE_AGE)
    return {block:true,msg:'آخر سعر بروكر أقدم من ١٠ دقايق — التحليل متوقف لحد ما يتحدّث.'};
  if(tick && tick.agree===false)
    return {block:true,msg:'مصادر السعر مش متطابقة ('+fmt(tick.deviation_pct)+'% فرق بين '+
      ((tick.sources&&tick.sources.length)||2)+' مصادر) — مفيش توصية على بيانات متناقضة.'};
  const last=(candles&&candles.length)?candles[candles.length-1]:null;
  if(last && tf){
    const tfMin=TF_MIN[tf]||60;
    const ageMin=(Date.now()-last.t*1000)/60000;
    let open=true;
    try{ open=MarketSession.sessionStateAt(Date.now()); }catch(e){}
    if(open && ageMin>tfMin*2+10)
      return {block:true,msg:'شموع '+tf+' متأخرة (~'+Math.round(ageMin)+' دقيقة) — التحليل متوقف.'};
    const basis=Math.abs(live/last.c-1)*100;
    const limit=basisLimitPct(candles);
    if(isFinite(basis) && basis>limit)
      return {block:true,reason:'فرق '+basis.toFixed(1)+'% والحد '+limit+'%'};
  }
  return {block:false};
}
function dataBlockTrade(t,msg){
  t.side='WAIT';
  t.entry=null; t.stop=null; t.tp=null; t.kind='none'; t.ready=false;
  t.dataBlock=true; t.dataMsg=msg;
  return t;
}
function journalAdd(d){
  const sym=proEl('proSymbol')?.value||'XAUUSD';
  if(sym!=='XAUUSD' || !d || d.entry==null || !d.gate || !d.gate.pass) return null;
  // Never log a trade the risk plan forbids.
  if(JL.riskBlocked(d) || d.riskBlock || d.driftBlock) return null;
  const items=journalLoad(), last=items[0];
  if(last && last.tf===d.tf && last.side===d.side && last.entry===d.entry && Date.now()-last.at<2*3600*1000) return last;
  const barT=(d.barT)||((GATE_CANDLES&&GATE_CANDLES.length)?GATE_CANDLES[GATE_CANDLES.length-1].t:0);
  const smc=PRO_SMC||null;
  const it={id:'j'+Date.now(),at:Date.now(),symbol:sym,tf:d.tf,prof:d.prof,label:d.label||'',
    kind:d.kind,side:d.side,entry:d.entry,stop:d.stop,tp:d.tp,rr:d.rr,lots:d.lots,riskAt:d.riskAt,riskPct:d.riskPct,wantPct:d.wantPct,
    gatePf:d.gate.pf,gatePfNet:isFinite(+d.gate.pfNet)?+d.gate.pfNet:null,gateV:2,
    gateTrades:d.gate.trades,ai:'',aiModel:'',source:d.source||'rules',frameConflict:0,barT,
    conf:isFinite(+d.conf)?+d.conf:null,confSrc:d.confSrc||'rules',
    bf:d.basis_pct?1+d.basis_pct/100:1,entered:d.kind==='market',status:d.kind==='market'?'open':'pending',
    smcAligned:smcAligned(d.side,smc),smcTrend:smc?smc.trend:null,smcZone:smc&&(smc.premiumDiscount?smc.premiumDiscount.currentZone:null),
    r:null,pnl:null,closedAt:null,lastBarT:barT};
  items.unshift(it); journalSave(items); journalRender(); autoBackup(); return it;
}
function journalJudge(it,bars){ return JL.judgeStep(it,bars,JOURNAL_EXPIRE); }
async function journalRefresh(){
  const items=journalLoad();
  if(!items.length){ journalRender(); return; }
  const tfs=[...new Set(items.filter(i=>i.status==='open'||i.status==='pending').map(i=>i.tf))];
  const byTf={};
  await Promise.all(tfs.map(async tf=>{
    try{ byTf[tf]=await liveGoldBars(tf); }catch(e){ byTf[tf]=null; }
  }));
  let changed=false;
  items.forEach(it=>{
    if(it.status!=='open'&&it.status!=='pending') return;
    if(journalJudge(it,byTf[it.tf])) changed=true;
  });
  if(changed) journalSave(items);
  journalRender();
  if(changed) autoBackup();
}
function jsrcLabel(s){
  return s==='ai_adjust'?'AI عدّل':s==='ai_accept'?'AI قبل':s==='ai'?'AI (قديم)':s==='rules'?'قواعد':String(s||'');
}
function jstatus(s){
  return {win:'ربح',loss:'خسارة',expired:'انتهت',pending:'معلّق',open:'مفتوحة'}[s]||s;
}
/* ---------- costs: a win that does not clear the spread is not a win ---------- */
var COST_KEY='market-ai-costs-v1';
const COST_DEFAULT={spread:0.30,commission:0};
function costCfg(){
  try{
    const c=JSON.parse(localStorage.getItem(COST_KEY)||'null');
    const src=(c&&typeof c==='object')?c:COST_DEFAULT;
    return {spread:Math.max(0,+src.spread||0),commission:Math.max(0,+src.commission||0)};
  }catch(e){ return Object.assign({},COST_DEFAULT); }
}
// One round turn per trade: spread on every ounce of the position plus a flat commission,
// expressed in R so it can be taken off the result of each closed trade.
function tradeCostR(it){ return JL.costR(it,costCfg()); }
// One trade's money at risk, so the backtest and the journal pay commission the same way.
function gateCost(){
  const p=planPrefs();
  return {cost:costCfg(), riskUsd:(+p.bal*+p.risk/100)||0};
}
function setCosts(){
  const s=proEl('costSpread'), k=proEl('costCommission');
  const v={spread:Math.max(0,+((s&&s.value)||0)),commission:Math.max(0,+((k&&k.value)||0))};
  try{ localStorage.setItem(COST_KEY,JSON.stringify(v)); }catch(e){}
  journalRender();
}
function journalRender(){
  const box=proEl('journalOut'), st=proEl('journalStats'); if(!box) return;
  const items=journalLoad(), done=items.filter(i=>i.r!==null&&i.status!=='expired');
  // Costs are taken off at read time, so changing the spread fixes every closed row instead
  // of only the trades that close next.
  const cost=costCfg();
  // One calculation for the headline, the chip and every group: the same JL.group the tests
  // run, so the two copies cannot drift apart again.
  const all=JL.group(done,cost);
  const wins=all.wins, netR=all.net;
  const costAvg=done.length?done.reduce((a,i)=>a+tradeCostR(i),0)/done.length:0;
  const csEl=proEl('costSpread'), ccEl=proEl('costCommission');
  if(csEl && document.activeElement!==csEl) csEl.value=String(cost.spread);
  if(ccEl && document.activeElement!==ccEl) ccEl.value=String(cost.commission);
  const pf=done.length?all.pf:null;
  const pfTxt=pf==null?'—':(isFinite(pf)?pf.toFixed(2):'∞');
  const gatePfs=done.map(i=>+i.gatePf).filter(v=>isFinite(v)&&v>0);
  const gateAvg=gatePfs.length?gatePfs.reduce((a,v)=>a+v,0)/gatePfs.length:null;
  const smcDone=done.filter(i=>i.smcAligned);
  const smcWins=JL.group(smcDone,cost).wins;
  const need=Math.max(0,30-done.length);
  // The only question that matters about the AI: do its levels beat the rules on the
  // trades that actually closed? Small samples are labelled as such, never compared as if
  // they were proof.
  const grp=list=>JL.group(list,cost);
  const pfS=function(v){ return v==null?'—':(isFinite(v)?v.toFixed(2):'∞'); };
  const isAi=s=>s==='ai'||s==='ai_adjust'||s==='ai_accept';
  const gAdj=grp(done.filter(i=>i.source==='ai_adjust')),
    gAcc=grp(done.filter(i=>i.source==='ai_accept')),
    gAiOld=grp(done.filter(i=>i.source==='ai')),
    gRules=grp(done.filter(i=>i.source==='rules')),
    gOld=grp(done.filter(i=>!isAi(i.source)&&i.source!=='rules')),
    gConf=grp(done.filter(i=>isAi(i.source)&&i.frameConflict)),
    gClean=grp(done.filter(i=>isAi(i.source)&&!i.frameConflict));
  const openPct=JL.openRisk(items), capPct=planCap();
  const jline=function(label,g){ return g.n?('<div class="jcmp-row"><span>'+esc(label)+'</span><span>'+esc(g.n+' صفقة · '+g.rate+'% نجاح · PF '+pfS(g.pf)+' · '+(g.net/g.n).toFixed(2)+'R/صفقة')+'</span></div>'):''; };
  // Live vs backtest, per frame: the gate cannot keep approving a frame the journal says loses.
  const drifts=JL.driftByFrame(items,cost,DRIFT_OPTS).filter(d=>d.n>=5);
  const driftHtml=drifts.length
    ? ('<div class="jcmp"><b>انحراف الأداء الحقيقي عن البوابة (آخر 20 صفقة لكل فريم)</b>'+
       drifts.map(d=>'<div class="jcmp-row'+(d.level==='warn'?' warn':'')+'"><span>'+esc(d.tf+' · '+d.n+' صفقة')+
         '</span><span>'+esc(d.gatePf
           ? ('PF صافي '+fmt(d.pf)+' مقابل بوابة صافية '+fmt(d.gatePf)+' ('+Math.round((d.ratio||0)*100)+'%)')
           : ('PF صافي '+fmt(d.pf)+' · بوابة صافية: —'))+'</span></div>').join('')+
       (drifts.some(d=>d.level==='warn')
         ? '<span class="jcmp-note">⚠️ فريم تحت بوابته بكتير — البوابة بتقيس الباكتيست، والسجل بيقيس اللي حصل فعلًا.</span>'
         : (drifts.some(d=>d.gatePf)
            ? '<span class="jcmp-note">مفيش انحراف كبير لحد دلوقتي.</span>'
            : '<span class="jcmp-note">الصفقات دي قديمة ومفيهاش بوابة صافية — المقارنة بتبدأ من الصفقات الجديدة.</span>'))+'</div>')
    : '';
  // The gate promise, judged on the half of the history it was never fitted to.
  const oosList=Object.keys(OOS).map(k=>OOS[k].oosN!=null?{tf:k,o:OOS[k]}:null).filter(Boolean);
  const OOS_MARK={ok:'✅',decay:'⚠️',fail:'⛔',sample:'·'};
  const oosHtml=oosList.length
    ? ('<div class="jcmp"><b>البوابة خارج العيّنة (النص التاني من التاريخ)</b>'+
       oosList.map(x=>'<div class="jcmp-row'+(x.o.level==='fail'?' warn':'')+'"><span>'+esc(x.tf+' '+OOS_MARK[x.o.level])+
         '</span><span>'+esc('داخل '+fmt(x.o.isPf)+' ('+x.o.isN+') · خارج '+fmt(x.o.oosPf)+' ('+x.o.oosN+')')+'</span></div>').join('')+
       '<span class="jcmp-note">'+esc(oosList.filter(x=>x.o.level!=='ok'&&x.o.level!=='sample').length
         ? oosList.filter(x=>x.o.level==='fail'||x.o.level==='decay').map(x=>x.tf+': '+x.o.note).join(' ')
         : (oosList.some(x=>x.o.level==='ok')
            ? 'الأداء متماسك خارج النص اللي البوابة اتظبطت عليه.'
            : 'العيّنة خارج النص لسه صغيرة — الحكم مستني صفقات أكتر.'))+'</span></div>')
    : ('<div class="jcmp"><b>البوابة خارج العيّنة (النص التاني من التاريخ)</b><span class="jcmp-note">'+
       esc('لسه ماتحسبتش — أول «توليد» بيحسبه لكل فريم بيتفحص.')+'</span></div>');
  // The same frame, cut into consecutive slices instead of halves.
  const wfList=oosList.filter(x=>x.o.wf);
  const OOS_MARK_WF={ok:'✅',mixed:'⚠️',fail:'⛔',sample:'·'};
  const wfHtml=wfList.length
    ? ('<div class="jcmp"><b>البوابة على شرائح متتالية (كل شريحة لوحدها)</b>'+
       wfList.map(x=>'<div class="jcmp-row'+(x.o.wf.level==='fail'?' warn':'')+'"><span>'+
         esc(x.tf+' '+OOS_MARK_WF[x.o.wf.level])+'</span><span>'+
         esc(x.o.wf.passed+'/'+x.o.wf.total+' · PF '+x.o.wf.pfs.join(' · '))+'</span></div>').join('')+
       '<span class="jcmp-note">'+esc((function(){
         const bad=wfList.filter(x=>x.o.wf.level==='fail'||x.o.wf.level==='mixed');
         if(bad.length) return bad.map(x=>x.tf+': '+x.o.wf.note).join(' ');
         return wfList.some(x=>x.o.wf.level==='ok')
           ? 'كل الشرائح عدّت — مش شريحة واحدة شايلة الأداء.'
           : 'الشرائح لسه صغيرة — الحكم مستني صفقات أكتر.';
       })())+'</span></div>')
    : '';
  // The confidence gauge on the card only means something if the closed trades agree.
  const cbands=JL.confBands(items,cost,{minTrade:8});
  const cverd=JL.confVerdict(cbands,{minTrade:8});
  const chtml=cbands.some(b=>b.n)
    ? ('<div class="jcmp"><b>هل «الثقة» بتتوقع النتيجة؟</b>'+
       cbands.map(b=>b.n?('<div class="jcmp-row"><span>'+esc('ثقة '+b.label)+'</span><span>'+
         esc(b.n+' صفقة · '+b.rate+'% نجاح · PF '+pfS(b.pf)+' · '+(b.avg>0?'+':'')+b.avg+'R/صفقة')+'</span></div>'):'').join('')+
       '<span class="jcmp-note">'+esc(cverd.note)+'</span></div>')
    : ('<div class="jcmp"><b>هل «الثقة» بتتوقع النتيجة؟</b><span class="jcmp-note">'+
       esc('الرقم بقى بيتسجل مع كل صفقة — أول ما تتقفل صفقات هقدر أقولك بيفرّق ولا لأ.')+'</span></div>');
  const aiAll=grp(done.filter(i=>i.source==='ai_adjust'||i.source==='ai_accept'));
  const lv=JL.levelVerdict(aiAll,gRules);
  const cmp=(gAdj.n||gAcc.n||gRules.n||gConf.n)
    ? ('<div class="jcmp"><b>مين الأفضل: مستويات الـAI مقابل القواعد</b>'+
       jline('AI عدّل/حدّد المستويات',gAdj)+jline('AI قبل مستويات القواعد كما هي',gAcc)+
       jline('مفيش مراجعة (قواعد)',gRules)+jline('AI (قبل التصنيف)',gAiOld)+
       jline('غير مسجّل (صفقات قديمة)',gOld)+
       '<b>الـAI وتوافق الفريمات</b>'+
       jline('AI متعارض مع الفريمات',gConf)+jline('AI متوافق',gClean)+
       '<div class="jcmp-row"><span>الحكم</span><span>'+esc(lv.note)+'</span></div>'+
       '<span class="jcmp-note">'+esc(Math.min(gAdj.n+gAcc.n,gRules.n)<10
         ?'العيّنة صغيرة — الفرق بين المجموعات مش دال قبل ~30 صفقة مغلقة في كل مجموعة.'
         :'الفرق اللي يستاهل الثقة محتاج ~30 صفقة مغلقة في كل مجموعة، مش أقل.')+'</span></div>')
    : '';
  // The trades' own path, not just their outcomes: an edge can be real and still lose money
  // because the stop sits inside the noise or the target is out of reach.
  const ex=JL.excursionStats(done);
  const exHtml=ex.n
    ? ('<div class="jcmp"><b>جوّه الصفقة: أقصى ربح وأقصى انحراف (MAE/MFE)</b>'+
       '<div class="jcmp-row"><span>متوسط أقصى ربح</span><span>'+esc('+'+ex.mfe+'R · وسيط '+ex.mfeMed+'R')+'</span></div>'+
       '<div class="jcmp-row"><span>متوسط أقصى انحراف</span><span>'+esc(ex.mae+'R · وسيط '+ex.maeMed+'R')+'</span></div>'+
       (ex.losers?('<div class="jcmp-row'+(ex.losersTo1RPct>=40?' warn':'')+'"><span>خسائر وصلت +1R قبل الخسارة</span><span>'+esc(ex.losersTo1R+'/'+ex.losers+' ('+ex.losersTo1RPct+'%)')+'</span></div>'):'')+
       (ex.winners?('<div class="jcmp-row"><span>كسبانين رجعوا -0.5R قبل الربح</span><span>'+esc(ex.winnersDipped+'/'+ex.winners+' ('+ex.winnersDippedPct+'%)')+'</span></div>'):'')+
       '<span class="jcmp-note">'+esc(ex.note)+'</span></div>')
    : '';
  if(st) st.innerHTML=[['مغلقة',String(done.length)],
    ['نجاح',done.length?Math.round(wins/done.length*100)+'%':'—'],
    ['PF حقيقي',pfTxt],
    ['صافي R',(netR>0?'+':'')+netR.toFixed(1)],
    ['متوافق SMC', smcDone.length?(smcWins+'/'+smcDone.length+' ('+Math.round(smcWins/smcDone.length*100)+'%)'):'—'],
    ['للإثبات', need?('باقي '+need):'جاهز للمراجعة']]
    .map(x=>'<div><b>'+esc(x[1])+'</b><span>'+x[0]+'</span></div>').join('')+
    '<div class="jproof '+(need?'warn':'ok')+'"><b>'+esc(need?'إثبات حي: لسه بدري':'إثبات حي: عينة أولية')+'</b>'+
    '<span>'+esc(done.length+'/30 صفقة مغلقة'+(gateAvg!=null?(' · متوسط PF البوابة وقتها '+gateAvg.toFixed(2)):'')+
    (pf!=null?(' · PF الحقيقي '+pfTxt):'')+
    ' · صافي بعد '+(cost.spread?('spread '+fmt(cost.spread)+'$'):'')+(cost.spread&&cost.commission?' + ':'')+
    (cost.commission?('عمولة '+fmt(cost.commission)+'$'):'')+(cost.spread||cost.commission?'':'(مفيش تكاليف مضبوطة)')+
    (costAvg>0?(' ≈ '+fmt(costAvg)+'R متوسط'):'')+
    ' · مخاطرة مفتوحة '+fmt(openPct)+'% من حد '+fmt(capPct)+'%'+
    (need?' — اجمع 30 صفقة قبل الحكم.':' — قارن بالأداء الحقيقي، مش بس الباكتيست.'))+'</span></div>'+cmp+exHtml+driftHtml+oosHtml+wfHtml+chtml;
  const bnote=proEl('backupNote');
  if(bnote) bnote.textContent=backupNoteText(items);
  if(!items.length){ box.innerHTML='<p class="muted tiny">لسه مفيش توصيات مسجّلة. اضغط «توليد» عشان أول صفقة تتحفظ هنا.</p>'; return; }
  const chip=proEl('journalChip');
  if(chip){
    const total=done.length, rate=total?Math.round(wins/total*100):null;
    chip.textContent=total?('سجل: '+wins+'/'+total+' ('+rate+'%) · PF '+pfTxt):'سجل: —';
  }
  box.innerHTML=items.slice(0,12).map(i=>{
    const nt=JL.netStatus(i,cost), rv=nt.r;
    const cls=/^(win|loss|expired|pending|open)$/.test(nt.status)?nt.status:'open';
    const when=new Date(i.at).toLocaleString('ar-EG',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
    const lv=(isFinite(i.entry)?fmt(i.entry):'—')+' / '+fmt(i.stop)+' / '+fmt(i.tp);
    const cr=tradeCostR(i);
    return '<div class="jrow"><span class="jtime">'+esc(when)+'</span><span class="jlevels">'+
      esc(i.tf+' · '+i.side+' · '+lv)+(i.pnl!=null?(' · '+(i.pnl>0?'+':'')+fmt(i.pnl)+'$'):'')+
      (i.source?(' · '+esc(jsrcLabel(i.source))):'')+(i.frameConflict?' ⚠️ تعارض':'')+
      (isFinite(i.riskPct)?(' · مخاطرة '+fmt(i.riskPct)+'%'):'')+(cr>0?(' · تكلفة '+fmt(cr)+'R'):'')+
      '</span><span class="jbadge '+cls+'">'+esc(jstatus(nt.status))+(rv!=null&&rv!==0?' '+fmt(rv)+'R':'')+'</span></div>';
  }).join('');
}
function journalExport(){
  const items=journalLoad();
  if(!items.length){ err('السجل فاضي.'); return; }
  const head=['at','tf','side','kind','entry','stop','target','rr','lots','risk_usd','risk_pct','gate_pf','gate_pf_net','conf','conf_src','ai','source','frame_conflict','status','R','cost_R','net_R','pnl_usd','MAE_R','MFE_R'];
  const rows=items.map(i=>[new Date(i.at).toISOString(),i.tf,i.side,i.kind,i.entry,i.stop,i.tp,i.rr,i.lots,i.riskAt,i.riskPct,i.gatePf,i.gatePfNet,i.conf,i.confSrc||'',i.ai,
    i.source||'',i.frameConflict?1:0,i.status,i.r,tradeCostR(i),(i.r==null?'':+(i.r-tradeCostR(i)).toFixed(3)),i.pnl,i.mae,i.mfe]);
  const csv='\ufeff'+[head].concat(rows).map(r=>r.map(v=>'"'+String(v==null?'':v).replace(/"/g,'""')+'"').join(',')).join('\r\n');
  downloadText('market-ai-journal.csv',csv,'text/csv');
}
function downloadText(name,text,type){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([text],{type:type||'application/json'}));
  a.download=name; a.rel='noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function(){ URL.revokeObjectURL(a.href); },1000);
}
/* ---------- journal backup: a real file, because localStorage can be wiped ---------- */
// The copy in localStorage dies with the site's data, so the copy that matters has to
// leave the browser. Every few days — and only when the journal actually changed since
// the last one — the app writes the same JSON file the button writes and records when.
const BACKUP_META_KEY='market-ai-backup-v1', AUTO_BACKUP_DAYS=3;
function backupMeta(){ try{ return JSON.parse(localStorage.getItem(BACKUP_META_KEY)||'null')||{}; }catch(e){ return {}; } }
function journalSignature(items){
  const newest=items[0]||null;
  const closed=items.reduce(function(a,i){ return Math.max(a,Number(i.closedAt)||0); },0);
  return [items.length,newest?newest.id:'',closed].join('|');
}
function backupStatus(){
  const items=journalLoad(), meta=backupMeta();
  if(!items.length) return {due:false,never:false,days:null,meta:meta};
  const age=meta.at?(Date.now()-meta.at)/86400000:null;
  const changed=meta.sig!==journalSignature(items);
  return {due:age==null||(age>=AUTO_BACKUP_DAYS&&changed),never:age==null,days:age,meta:meta};
}
function backupNoteText(items){
  if(!items.length) return 'النسخة التلقائية بتبدأ أول ما يكون فيه توصيات محفوظة.';
  const st=backupStatus();
  if(st.never) return 'لسه مفيش نسخة بره المتصفح — زر «نسخة JSON» بينزّل واحدة دلوقتي.';
  const d=Math.floor(st.days);
  return 'نسخة تلقائية كل '+AUTO_BACKUP_DAYS+' أيام · آخر نسخة '+(d<=0?'النهاردة':'قبل '+d+' يوم')+
    (st.meta.count?(' ('+st.meta.count+' صفقة)'):'')+
    (st.due?' · فيه تغييرات جديدة هتتنزّل في التنزيلات':'');
}
function journalBackupPayload(items){
  return {app:'market-ai-web',kind:'journal-backup',v:1,
    exportedAt:new Date().toISOString(),count:items.length,items:items};
}
function journalBackup(manual){
  if(manual===undefined) manual=true;
  const items=journalLoad();
  if(!items.length){ if(manual) err('السجل فاضي — مفيش حاجة تتصدّر.'); return false; }
  const stamp=new Date().toISOString().slice(0,16).replace(/[:T]/g,'-');
  downloadText('market-ai-journal-'+stamp+'.json',JSON.stringify(journalBackupPayload(items),null,1),'application/json');
  try{ localStorage.setItem(BACKUP_META_KEY,JSON.stringify({at:Date.now(),sig:journalSignature(items),count:items.length})); }catch(e){}
  journalRender();
  err(manual?('اتصدّر '+items.length+' صفقة — احتفظ بالملف بره المتصفح.')
    :('نسخة تلقائية: '+items.length+' صفقة اتنزّلت في مجلد التنزيلات.'));
  return true;
}
function autoBackup(){
  try{ return backupStatus().due?journalBackup(false):false; }catch(e){ return false; }
}
// Imported rows are rebuilt field by field: no prototype keys, no unknown fields, no
// strings longer than the UI can render, and no row without real levels.
function journalClean(x){
  if(!x || typeof x!=='object' || Array.isArray(x)) return null;
  const str=(v,n)=>typeof v==='string'?v.slice(0,n):null;
  const num=(v)=>{ const n=Number(v); return isFinite(n)?n:null; };
  const entry=num(x.entry);
  const side=x.side==='BUY'?'BUY':x.side==='SELL'?'SELL':null;
  const at=num(x.at);
  if(entry==null||entry<=0||!side||at==null||at<=0) return null;
  const stop=num(x.stop), tp=num(x.tp);
  if(stop==null||stop<=0||tp==null||tp<=0) return null;
  const o={id:str(x.id,80)||('j'+at+'-'+Math.random().toString(36).slice(2,7)),
    at, symbol:str(x.symbol,20)||'XAUUSD', tf:str(x.tf,6)||'H4',
    prof:str(x.prof,20), label:str(x.label,300)||'', kind:str(x.kind,12)||'none',
    side, entry, stop, tp, rr:num(x.rr), lots:num(x.lots), riskAt:num(x.riskAt),
    gatePf:num(x.gatePf), gateTrades:num(x.gateTrades),
    ai:str(x.ai,2000)||'', aiModel:str(x.aiModel,120)||'',
    barT:num(x.barT), bf:num(x.bf), entered:!!x.entered,
    status:['open','pending','win','loss','expired'].includes(x.status)?x.status:'pending',
    smcAligned:!!x.smcAligned, smcTrend:str(x.smcTrend,40), smcZone:str(x.smcZone,40),
    r:num(x.r), pnl:num(x.pnl), closedAt:num(x.closedAt), lastBarT:num(x.lastBarT),
    enteredAt:num(x.enteredAt)};
  if(o.rr==null) o.rr=2;
  if(o.bf==null||!(o.bf>0)) o.bf=1;
  if(o.barT==null) o.barT=0;
  if(o.lastBarT==null) o.lastBarT=o.barT;
  if(o.riskAt==null) o.riskAt=0;
  return o;
}
function journalFingerprint(i){
  return [i&&i.symbol||'XAUUSD', i&&i.tf||'', i&&i.side||'',
    Number(i&&i.entry), Number(i&&i.stop), Number(i&&i.tp),
    Math.floor((Number(i&&i.at)||0)/60000)].join('|');
}
// A closed/advanced copy beats an older one; the local copy wins ties so an old backup
// can never roll the journal backwards.
function journalBetter(a,b){
  const rank=function(i){ return [i.r!=null?1:0, Number(i.lastBarT)||0, Number(i.closedAt)||0, Number(i.at)||0]; };
  const x=rank(a), y=rank(b);
  for(let k=0;k<x.length;k++) if(x[k]!==y[k]) return x[k]>y[k];
  return false;
}
async function journalImportFile(input){
  const f=input&&input.files&&input.files[0]; if(!f) return;
  try{ input.value=''; }catch(e){}
  if(f.size>2*1024*1024){ err('الملف كبير جداً ('+Math.round(f.size/1024)+'KB) — مش نسخة سجل.'); return; }
  let data=null;
  try{ data=JSON.parse(await f.text()); }catch(e){ err('الملف مش JSON صالح.'); return; }
  const raw=Array.isArray(data)?data:(data&&Array.isArray(data.items)?data.items:null);
  if(!raw){ err('الملف مش نسخة سجل من التطبيق.'); return; }
  if(!raw.length){ err('الملف فيه صفر صفقات.'); return; }
  const items=journalLoad(), atId={};
  items.forEach(function(i,k){ atId[String(i.id)]=k; });
  const fps=new Set(items.map(journalFingerprint));
  let added=0, updated=0, dup=0, bad=0;
  raw.slice(0,5000).forEach(function(x){
    const it=journalClean(x);
    if(!it){ bad++; return; }
    const k=atId[String(it.id)];
    if(k!==undefined){
      if(journalBetter(it,items[k])){ items[k]=it; updated++; }
      else dup++;
      return;
    }
    if(fps.has(journalFingerprint(it))){ dup++; return; }
    atId[String(it.id)]=items.length;
    fps.add(journalFingerprint(it));
    items.push(it); added++;
  });
  if(!added&&!updated){ err(dup?('مفيش جديد — '+dup+' صفقة موجودة بالفعل.'):'مفيش صفقات صالحة في الملف.'); return; }
  items.sort(function(a,b){ return b.at-a.at; });
  const overflow=Math.max(0,items.length-JOURNAL_MAX);
  journalSave(items); journalRender(); autoBackup();
  err('استيراد: '+added+' جديدة'+(updated?(' · '+updated+' اتحدّثت'):'')+
    (dup?(' · '+dup+' مكررة اتخطّت'):'')+(bad?(' · '+bad+' غير صالحة'):'')+
    (overflow?(' · أقدم '+overflow+' خارج سعة '+JOURNAL_MAX):'')+'.');
}
function journalClear(){
  if(!confirm('مسح كل التوصيات المسجّلة؟')) return;
  journalSave([]); journalRender();
}
/* ---------- «توليد»: live price → rules → AI review → one concrete trade ---------- */
// The trade is built from the backtested rules on the newest CLOSED bar, quoted on the
// broker basis of the live price taken at the moment the button was pressed. The AI only
// reviews those numbers (it may not invent a level without a numeric reason), so the
// answer is a studied trade, not a model guess.
function tradeDraft(candles, tf, bf, live, gate){
  const prof=profFor(tf), P=PROFILES[prof]||STRAT;
  const plan=planFor(candles,prof);
  if(!plan) return null;
  const r2=v=>+Number(v).toFixed(2);
  const atrB=r2(plan.atr*bf);
  const ready=(plan.bias==='BUY'||plan.bias==='SELL');
  const long=ready?plan.bias==='BUY':plan.fast>plan.slow;
  const dir=long?1:-1;
  const cross=rsiCrossLevels(sessionBars(candles),prof);
  let entry=null, kind='none';
  if(ready){ entry=r2(plan.entry*bf); kind='market'; }
  else if(cross){
    const trig=long?cross.up:cross.down;
    if(trig!=null){ entry=r2(trig*bf); kind='pending'; }
  }
  const base={tf,prof,label:P.label||'',plan,ready,long,side:long?'BUY':'SELL',atr:atrB,rsi:plan.rsi,kind,entry,
    live:Number.isFinite(live)?+live.toFixed(2):null,basis_pct:bf===1?null:+((bf-1)*100).toFixed(2),
    nextLevel:cross?r2(((long?cross.down:cross.up)||plan.close)*bf):null,
    far: (entry!=null && Number.isFinite(live) && atrB>0) ? (Math.abs(entry-live)>2*atrB) : false,
    gatePass:gate?!!gate.pass:null,hold:(gate&&gate.hold)||null,gateTrades:(gate&&gate.trades)||0};
  // A frame that fails its own backtest never carries an executable level.
  if(gate && !gate.pass) return Object.assign({},base,{side:'WAIT',entry:null,kind:'none',stop:null,tp:null,lots:0});
  if(entry==null) return base;
  const stop=r2(entry-dir*P.sl*atrB), tp=r2(entry+dir*P.tp*atrB);
  const dist=r2(Math.abs(entry-stop));
  // Sizing and the verdict live in journal_logic.js: the rules draft and the AI's answer
  // have to refuse exactly the same trades.
  const rp=JL.riskPlan(dist, planPrefs());
  const bal=rp.bal, lots=rp.lots, riskAt=rp.riskAt, wantPct=rp.wantPct,
    actualPct=rp.riskPct, needBal=rp.needBal, overRisk=rp.overRisk;
  const pf=Math.min((gate&&gate.pf?gate.pf:0)/2,1);
  const rsiX=(plan.rsi<=30||plan.rsi>=70)?1:0.5;
  const gateX=(gate&&gate.pass)?1:0;
  const conf=Math.round(100*(0.4*pf+0.2*rsiX+0.25*gateX+0.15*0.6));
  return Object.assign(base,{entry,stop,tp,dist,lots,riskAt,rr:+(P.tp/P.sl).toFixed(2),
    bal,riskPct:actualPct,wantPct,needBal,overRisk,conf,confSrc:'rules',
    gap:(base.live!=null)?r2(entry-base.live):null});
}
function verdictAr(v){
  const s=String(v||'').trim().toLowerCase();
  if(!s) return '';
  if(/^(agree|accept|approve|approved|اعتمد|موافق|أوافق|اوافق)/.test(s)) return 'اعتمد';
  if(/^(adjust|edit|modify|عدّل|عدل|تعديل)/.test(s)) return 'عدّل';
  if(/^(wait|hold|skip|no[- ]?trade|استنى|انتظر|لا\s)/.test(s)) return 'استنى';
  return String(v).trim();
}
function renderTradeSimple(t){
  const out=proEl('recOut'); if(!out) return;
  if(!t){ out.innerHTML='<p class="muted tiny">اضغط «توليد توصية».</p>'; return; }
  const gate=t.gate||null;
  const dir=String(t.side||'WAIT').toUpperCase();
  const cls=dir==='BUY'?'buy':dir==='SELL'?'sell':'wait';
  const ar=dir==='BUY'?'شراء':dir==='SELL'?'بيع':'انتظار';
  if(t.entry==null){
    const ref=JL.refusal(t,{minPF:STRAT.minPF});
    const blockMsg=ref?ref.simple:'';
    const btns=ref?(ref.actions||[]).map(id=>REC_ACTION_SIMPLE[id]||'').join(''):'';
    out.innerHTML='<div class="simple-hero"><div class="simple-verdict '+cls+'">'+esc(ar)+'</div>'+
      '<p class="simple-sub">'+esc(blockMsg||'لا توجد إشارة دلوقتي — انتظر.')+'</p>'+btns+
      (t.scan?'<p class="muted tiny">اتفحص: '+esc(t.scan)+'</p>':'')+
      (ref&&ref.kind==='smc'?'<p class="muted tiny">تقدر توقف الفلتر من «SMC صارم» في الشريط العلوي.</p>':'')+
      '</div>';
    return;
  }
  const sideAr=dir==='BUY'?'شراء':'بيع';
  out.innerHTML='<div class="simple-hero">'+
    '<div class="simple-verdict '+cls+'">'+esc(ar)+'</div>'+
    '<div class="simple-zones">'+
      '<div><span>دخول</span><b>'+esc(fmt(t.entry))+'</b></div>'+
      '<div><span>وقف</span><b class="neg">'+esc(fmt(t.stop))+'</b></div>'+
      '<div><span>هدف</span><b class="pos">'+esc(fmt(t.tp))+'</b></div>'+
    '</div>'+
    (PRO_SMC?'<p class="simple-reason">سياق SMC (مش مُتحقق منه بعد): '+(PRO_SMC.trend||'—')+' · '+(PRO_SMC.premiumDiscount?PRO_SMC.premiumDiscount.currentZone:'—')+' · KZ: '+(PRO_SMC.killZone||'—')+'</p>':'')+
    (t.frameConflict?'<p class="simple-reason">⚠️ رأي الـAI يعارض توافق '+t.frameConflict.against+' فريم مجتاز — راجع قبل التنفيذ.</p>':'')+
    (t.driftSkipped&&t.driftSkipped.length
      ? '<p class="simple-reason">⚡ اتخطّى '+esc(JL.driftSkipNote(t.driftSkipped))+' لانحرافه — الصفقة على '+esc(t.tf)+'.</p>': '')+
    (t.drift&&(t.drift.level==='warn'||t.drift.level==='watch')
      ? '<p class="simple-reason">⚠️ أداء '+esc(t.tf)+' الحقيقي PF '+esc(fmt(t.drift.pf))+' مقابل بوابة '+esc(fmt(t.drift.gatePf))+
        ' — '+(t.drift.level==='warn'?'أقل بكتير من الباكتيست.':'أقل شوية من الباكتيست.')+'</p>': '')+
    '<div class="action-box"><b>ماذا أفعل؟</b><ol>'+
      (t.far
        ? '<li><b>لا تدخل الآن.</b> انتظر السعر يلمس <b>'+esc(fmt(t.entry))+'</b> ('+esc(fmt(Math.abs(t.entry-t.live)))+'$ بعيد).</li>'
        : '<li>انتظر السعر يلمس <b>'+esc(fmt(t.entry))+'</b> ('+sideAr+').</li>')+
      '<li>ضع وقف خسارة عند <b>'+esc(fmt(t.stop))+'</b>.</li>'+
      '<li>هدف <b>'+esc(fmt(t.tp))+'</b>.</li>'+
      (t.kind==='pending'?'<li>أمر معلّق — لا تدخل قبل أن يلمس السعر.</li>':'<li>دخول مع فتح الشمعة الجديدة.</li>')+
    '</ol></div>'+
    (t.ai&&t.ai.conditions?'<p class="simple-reason">🤖 '+esc(fmt(t.ai.conditions))+'</p>':'')+
    (t.ai&&t.ai.risk?'<p class="muted tiny">⚠️ '+esc(fmt(t.ai.risk))+'</p>':'')+
    '<button class="mini-btn" onclick="copyTrade()">نسخ التوصية</button>'+
  '</div>';
}
function copyTrade(){
  if(!LAST_DRAFT||LAST_DRAFT.entry==null){ err('لا توجد توصية لنسخها.'); return; }
  const t=LAST_DRAFT, side=t.side==='BUY'?'شراء':'بيع';
  const txt=side+' '+t.tf+' | دخول '+fmt(t.entry)+' | وقف '+fmt(t.stop)+' | هدف '+fmt(t.tp)+' | R:R 1:'+fmt(t.rr);
  try{ navigator.clipboard.writeText(txt); err('نسخ ✅ '+txt); }catch(e){ err(txt); }
}
/* ---------- رفض التوصية: موديل واحد نقي ---------- */
// The card used to explain a refusal with a chain of ternaries duplicated in the full and
// the simple view, and they could disagree. One pure model decides the reason, the rows,
// the hint and the buttons; the views only paint it.
const REC_ACTION={
  health:'<button onclick="runHealth()">افحص البيانات</button>',
  auto:'<button onclick="switchModeAndRegen(\'auto\')">جرّب الوضع التلقائي</button>',
  h4:'<button onclick="switchFrameAndRegen(\'H4\')">جرّب H4</button>'
};
const REC_ACTION_SIMPLE={
  health:'<button class="rec-gen-btn" onclick="runHealth()">افحص البيانات</button>',
  auto:'<button class="rec-gen-btn" onclick="switchModeAndRegen(&quot;auto&quot;)">جرّب الوضع التلقائي</button>',
  h4:'<button class="rec-gen-btn" onclick="switchFrameAndRegen(&quot;H4&quot;)">جرّب H4</button>'
};
const REC_TONE={bad:'rec-merge bad',part:'rec-merge part',ok:'rec-merge ok',buy:'rec-dir buy',sell:'rec-dir sell',wait:'rec-dir wait'};
// The record gets the last word on a number the card shows.
function confChip(){
  const v=JL.confVerdict(JL.confBands(journalLoad(),costCfg()),{minTrade:8});
  if(!v.usable) return '';
  return v.spread>=0.1
    ? '<i class="tiny">السجل بيأيده: أعلى شريحة +'+esc(v.spread)+'R/صفقة</i>'
    : '<i class="tiny">⚠️ السجل مش بيثبت إنه بيفرّق ('+esc(v.spread)+'R/صفقة)</i>';
}
function recRefusal(t){
  const ref=JL.refusal(t,{minPF:STRAT.minPF});
  if(!ref) return null;
  const rows=ref.rows||[];
  return {ref:ref, rows:rows, html:rows.map(r=>'<div class="rec-row"><span>'+esc(r.label)+'</span>'+
      (r.tone?'<b class="'+(REC_TONE[r.tone]||'')+'">'+esc(r.value)+'</b>':esc(r.value))+'</div>').join('')};
}
function renderTrade(t){
  if(REC_PIN && t!==REC_PIN) return;
  LAST_DRAFT=t;
  if(document.body.classList.contains('simple')){ renderTradeSimple(t); return; }
  const out=proEl('recOut'); if(!out) return;
  if(!t){ out.innerHTML='<p class="muted tiny">مفيش صفقة تتولد دلوقتي.</p>'; return; }
  const plan=t.plan||{};
  const gate=t.gate||null;
  const rows=[];
  rows.push(['الفريم',esc(t.tf)+(t.label?(' · '+esc(t.label)):'')+(t.fallbackFrom?(' <i class="tiny">('+esc(t.fallbackFrom)+' مش مجتاز البوابة)</i>'):'')]);
  const driftRow=JL.driftSkipRow(t.driftSkipped);
  if(driftRow && !t.driftBlock) rows.push([driftRow.label,'<b class="rec-merge part">'+esc(driftRow.text)+'</b>']);
  if(t.driftFrom) rows.push(['بدل الفريم','<b class="rec-merge part">'+esc(t.driftFrom)+' — انحرافه عن بوابته</b> <i class="tiny">مش رفض بوابة.</i>']);
   if(t.source) rows.push(['المصدر',t.source==='ai'?'<b class="rec-merge ok">توليد الـAI</b>':'<b class="rec-merge part">قواعد الباكتيست</b>']);
   if(t.smcAligned!==undefined) rows.push(['توافق SMC', t.smcAligned?'<b class="rec-merge ok">متطابق ✅</b>':'<b class="rec-merge part">غير متطابق ⚠️</b>']);
  if(t.drift && (t.drift.level==='warn'||t.drift.level==='watch')){
    const d=t.drift;
    rows.push(['انحراف الأداء','<b class="rec-merge '+(d.level==='warn'?'bad':'part')+'">آخر '+esc(d.n)+
      ' صفقة PF صافي '+esc(fmt(d.pf))+' مقابل بوابة صافية '+esc(fmt(d.gatePf))+' ('+esc(Math.round((d.ratio||0)*100))+'%)</b> '+
      (d.level==='warn'?'<i class="tiny">الفريم مش بيعمل زي الباكتيست — البوابة بتقيس الماضي، والسجل بيقيس اللي حصل.</i>'
        :'<i class="tiny">أقل شوية من البوابة — تحت المراقبة.</i>')]);
  }
  if(t.hold) rows.push(['المدة المتوقعة','~'+esc(t.hold)+' <i class="tiny">(متوسط '+esc(t.gateTrades)+' صفقة باكتيست)</i>']);
  rows.push(['السعر لحظي',esc(fmt(t.live))+(t.basis_pct?(' <i class="tiny">معايرة '+esc(fmt(t.basis_pct))+'%</i>'):'')]);
  const gateReasons=(gate&&gate.reasons&&gate.reasons.length)?(' · '+gate.reasons.slice(0,2).join(' · ')+((gate.reasons.length>2)?' …':'')):'';
  rows.push(['البوابة',gate?(gate.pass?'<b class="rec-merge ok">مقبول ✅ PF صافي '+esc(fmt(gate.pfNet!=null?gate.pfNet:gate.pf))+' · '+esc(gate.trades)+' صفقة</b>'
    :'<b class="rec-merge bad">مرفوض ⛔ PF صافي '+esc(fmt(gate.pfNet!=null?gate.pfNet:gate.pf))+' · '+esc(gate.trades)+' صفقة'+esc(gateReasons)+'</b>'):'—']);
  if(t.entry==null){
    const ref=JL.refusal(t,{minPF:STRAT.minPF});
    if(!ref){ out.innerHTML='<p class="muted tiny">مفيش صفقة تتولد دلوقتي.</p>'; return; }
    const paint=recRefusal(t);
    const btns=(ref.actions||[]).map(id=>REC_ACTION[id]||'').join('');
    const body=ref.kind==='wait'
      ? '<p class="rec-note">'+esc(ref.title+' — '+ref.reason)+'</p>'
      : '<div class="nosetup"><b>'+esc(ref.title)+'</b>'+
        (ref.reason?(' — '+esc(ref.reason)):'')+(ref.hint?('<br>'+esc(ref.hint)):'')+(btns?(' '+btns):'')+'</div>';
    out.innerHTML=(paint?paint.html:'')+body+(t.scan?(' · اتفحص: '+esc(t.scan)):'');
    return;
  }
  rows.push(['نوع الدخول',t.kind==='pending'
    ?'<b class="rec-dir wait">أمر معلّق</b> <i class="tiny">'+esc(t.side)+' عند '+esc(fmt(t.entry))+'</i>'
    :'<b class="rec-dir wait">مع فتح الشمعة الجديدة</b>']);
  rows.push(['الاتجاه','<b class="rec-dir '+(t.long?'buy':'sell')+'">'+esc(t.side==='BUY'?'شراء':'بيع')+'</b>']);
  rows.push(['الدخول',esc(fmt(t.entry))+(t.gap!=null&&t.kind==='pending'?(' <i class="tiny">('+(t.gap>0?'+':'')+esc(fmt(t.gap))+' من السعر)</i>'):'')]);
  rows.push(['الوقف',esc(fmt(t.stop))+' <i class="tiny">('+esc(fmt(t.dist))+'$ · '+esc(plan.slP)+'×ATR)</i>']);
  rows.push(['الهدف',esc(fmt(t.tp))+' <i class="tiny">('+esc(plan.tpP)+'×ATR)</i>']);
  rows.push(['R:R',esc('1:'+fmt(t.rr))]);
   if(isFinite(t.conf)) rows.push(['الثقة','<b class="conf-gauge '+(t.conf>=70?'conf-high':t.conf>=45?'conf-mid':'conf-low')+'">'+esc(t.conf)+'%</b> '+
     (confChip()||'<i class="tiny">بوابة + RSI + اتجاه + أخبار</i>')]);
  rows.push(['حجم المركز',esc(((t.lots||0)).toFixed(2))+' لوت → مخاطرة '+(t.overRisk?'<b class="rec-merge bad">':'<b>')+esc(fmt(t.riskAt))+'$</b> ('+esc(fmt(t.riskPct))+'%)']);
  const ai=t.ai;
  if(ai&&(ai.verdict||ai.bias)){
    const v=verdictAr(ai.verdict)||String(ai.bias||'').toUpperCase();
    const cls=v==='اعتمد'?'ok':v==='عدّل'?'part':'bad';
    rows.push(['رأي الـAI','<b class="rec-merge '+cls+'">'+esc(v+(ai._reject?' (مرفوض)':''))+'</b>'+
      (ai._model?(' <i class="tiny">'+esc(ai._model)+'</i>'):'')]);
    if(v==='عدّل'&&ai._reject)
      rows.push(['رفض تعديل الـAI','<b class="rec-merge bad">'+esc(ai._reject)+'</b>']);
    else if(v==='عدّل'&&isFinite(Number(ai.entry)))
      rows.push(['تعديل الـAI',esc(fmt(ai.entry))+' / '+esc(fmt(ai.stop))+' → '+
        esc(Array.isArray(ai.targets)?ai.targets.map(fmt).join(' / '):fmt(ai.targets))]);
  }
  if(t.frameConflict) rows.push(['تعارض الفريمات','<b class="rec-merge bad">⚠️ الـAI ('+
    esc(t.frameConflict.side==='BUY'?'شراء':'بيع')+') ضد توافق '+esc(t.frameConflict.against)+
    ' فريم مجتاز ('+esc(t.frameConflict.direction==='BUY'?'شراء':'بيع')+')</b> '+
    '<i class="tiny">تحذير من التحليل، مش رفض تلقائي.</i>']);
  let actionBox='';
  if(t.entry!=null){
    const sideAr=t.side==='BUY'?'شراء':'بيع';
    actionBox='<div class="action-box"><b>ماذا أفعل؟</b><ol>'+
       '<li>'+(t.far?'<b>لا تدخل الآن.</b> انتظر السعر يلمس <b>'+esc(fmt(t.entry))+'</b> ('+esc(fmt(Math.abs(t.entry-t.live)))+'$ بعيد).':'انتظر السعر يلمس <b>'+esc(fmt(t.entry))+'</b> ('+sideAr+').')+'</li>'+
      '<li>ضع وقف خسارة عند <b>'+esc(fmt(t.stop))+'</b>.</li>'+
      '<li>هدف <b>'+esc(fmt(t.tp))+'</b> (R:R '+esc('1:'+fmt(t.rr))+').</li>'+
      (t.kind==='pending'?'<li>أمر معلّق — لا تدخل قبل أن يلمس السعر.</li>':'<li>دخول مع فتح الشمعة الجديدة.</li>')+
      '</ol></div>';
  }
  let note=t.kind==='pending'
    ? 'أمر معلّق محسوب من الشمعة المقفولة: بيكسّر RSI خط 50 على '+esc(t.tf)+'، والوقف '+esc(plan.slP)+'×ATR والهدف '+esc(plan.tpP)+'×ATR — نفس قواعد الباكتيست.'
    : 'إشارة على آخر شمعة مقفولة — التنفيذ مع فتح الشمعة الجديدة بنفس قواعد الباكتيست.';
  if(t.modeUsed==='scalp') note='⚠️ سكالب تجريبي: فريمات سريعة ومخاطرتها أعلى، ومفيش توصية تتنفذ إلا لو البوابة مقبولة. '+note;
  if(t.fallbackFrom) note='فريم '+esc(t.fallbackFrom)+' مش مجتاز البوابة، فحسبتلك الصفقة على '+esc(t.tf)+' ('+esc(t.label)+'). '+note;
  if(t.scan) note+=' · اتفحص: '+esc(t.scan);
  if(ai&&ai.conditions) note+=' · 🤖 '+esc(fmt(ai.conditions));
  if(ai&&ai.risk) note+=' · ' + esc(fmt(ai.risk));
  const warn=t.overRisk
    ?'<p class="rec-warn">⚠️ أقل حجم مسموح ('+esc(((t.lots||0)).toFixed(2))+' لوت) بيخاطر <b>'+esc(fmt(t.riskAt))+'$ = '+esc(fmt(t.riskPct))+'%</b> من حسابك، مش <b>'+esc(fmt(t.wantPct))+'%</b> اللي كاتبها. عشان المخاطرة تفضل على '+esc(fmt(t.wantPct))+'% محتاج رأس مال <b>'+esc(fmt(t.needBal))+'$</b> على الأقل — أو حساب cent بلوت أصغر.</p>'
    :'';
  out.innerHTML=rows.map(x=>'<div class="rec-row"><span>'+x[0]+'</span>'+x[1]+'</div>').join('')+actionBox+warn+
    '<p class="rec-note">'+note+'</p>';
}
/* ---------- turn an AI answer into an executable, validated trade ---------- */
// The model is now the generator, not just a reviewer: it receives the rules engine's
// read (indicators, gate, news) and proposes its own levels. Every level is then
// re-checked against the same risk geometry the backtest was measured with, so a
// hallucinated stop or target can never reach the card.
function aiToTrade(ai, base, live){
  if(!ai) return null;
  const bias=String(ai.bias||'').toUpperCase();
  if(!['BUY','SELL','WAIT'].includes(bias)) return null;
  const long=bias==='BUY';
  const entry=Number(ai.entry), stop=Number(ai.stop);
  const targets=Array.isArray(ai.targets)?ai.targets.map(Number):[Number(ai.take_profit)];
  const tp=targets.filter(isFinite)[0];
  const rrIn=Number(ai.risk_reward);
  const gate=base.gate;
  let hasLevels=isFinite(entry)&&isFinite(stop)&&isFinite(tp)&&bias!=='WAIT';
  let reject=null;
  if(hasLevels){
    const dir=long?1:-1, risk=(entry-stop)*dir, reward=(tp-entry)*dir, atr=base.atr||0;
    if(!(risk>0&&reward>0)){ hasLevels=false; reject='مستويات الـAI عكست اتجاه الصفقة أو هدفها.'; }
    else if(atr>0&&(risk<0.3*atr||risk>3*atr)){ hasLevels=false; reject='وقف الـAI خارج نطاق 0.3–3×ATR.'; }
    else if(reward/risk<1.2){ hasLevels=false; reject='هدف الـAI أقل من 1.2× الوقف.'; }
    else if(Number.isFinite(live)&&atr>0&&Math.abs(entry-live)>5*atr){ hasLevels=false; reject='دخول الـAI بعيد أكتر من 5×ATR عن السعر.'; }
  }
  if(gate && !gate.pass){ hasLevels=false; reject=reject||'البوابة رفضت فريم الصفقة.'; }
  // A side the model could not back with valid levels is shown as WAIT — never a BUY/SELL
  // heading sitting above "لا توجد إشارة".
  const aiNoLevels=!hasLevels&&bias!=='WAIT';
  const side=aiNoLevels ? 'WAIT' : (bias==='WAIT' ? (base.side||'BUY') : bias);
  const kind=hasLevels?'market':'none';
  let lots=0,riskAt=0,dist=0,bal=0,riskPct=0,wantPct=0,needBal=0,overRisk=false;
  if(hasLevels){
    dist=Math.abs(entry-stop);
    const rp=JL.riskPlan(dist, planPrefs());
    lots=rp.lots; riskAt=rp.riskAt; riskPct=rp.riskPct; wantPct=rp.wantPct;
    needBal=rp.needBal; overRisk=rp.overRisk; bal=rp.bal;
  }
  const rrCalc=hasLevels? +(Math.abs(tp-entry)/Math.abs(entry-stop)).toFixed(2) : null;
  const atr=base.atr||0;
  return Object.assign({},base,{
    side, long, ready:!aiNoLevels&&bias!=='WAIT', kind,
    aiNoLevels, aiSide:aiNoLevels?bias:null, aiReject:aiNoLevels?reject:null,
    entry:hasLevels?+entry.toFixed(2):null,
    stop:hasLevels?+stop.toFixed(2):null,
    tp:hasLevels?+tp.toFixed(2):null,
    dist:hasLevels?+dist.toFixed(2):0, lots, riskAt,
    // Always show the R:R the validated levels actually produce, never the model's claim.
    rr:hasLevels?(rrCalc||base.rr):(isFinite(rrIn)?rrIn:base.rr),
    bal, riskPct, wantPct, needBal, overRisk,
    gap:hasLevels&&Number.isFinite(live)?+(entry-live).toFixed(2):null,
    // Recompute "too far" against the AI entry, not the rules draft entry.
    far:(hasLevels&&Number.isFinite(live)&&atr>0)?Math.abs(entry-live)>2*atr:false,
    source:'ai', ai:ai,
    conf:isFinite(Number(ai.confidence))?Math.max(0,Math.min(100,Math.round(Number(ai.confidence)))):(base.conf||null),
    confSrc:isFinite(Number(ai.confidence))?'ai':'rules'
  });
}
async function proRecommend(){
  REC_PIN=null;
  if(PRO_BUSY) return;
  PRO_BUSY=true;
  const btn=proEl('recBtn'); if(btn) btn.disabled=true;
  const out=proEl('recOut');
  if(out) out.innerHTML='<p class="muted tiny">بجيب السعر الحالي وبحلّل الشموع المقفولة…</p>';
  err('');
  try{
    const symbol=proEl('proSymbol')?.value||'XAUUSD';
    const tf=proEl('proInterval')?.value||'H4';
    PRO_SMC=null;
    // 1) The price at the moment of pressing, straight from the dealer feed.
    let live=null;
    if(symbol==='XAUUSD'&&typeof refreshGoldTick==='function'){
      try{ const q=await refreshGoldTick(); if(q&&q.price) live=q.price; }catch(e){}
    }
    if(symbol==='XAUUSD' && live==null && typeof GOLD_TICK!=='undefined' && GOLD_TICK.price) live=GOLD_TICK.price;
    // A price we cannot verify (missing / stale / feeds disagree) stops the whole run
    // before any network call or journal write. The guard is gold-only: other symbols
    // have no dealer quote and must never borrow the gold price.
    const tickNow=(typeof GOLD_TICK!=='undefined')?GOLD_TICK:null;
    if(symbol==='XAUUSD'){
      const guard0=dataGuard(live,tickNow,null,null);
      if(guard0.block){
        renderTrade(dataBlockTrade({tf,side:'WAIT',entry:null,gatePass:null},guard0.msg));
        err(guard0.msg);
        return;
      }
    }
    // 2) Fresh candles: drop the short cache so the analysis is on today's bars, not an
    //    old copy. The whole mode is fetched at once and every frame is judged by its own
    //    studied profile, so a refused frame can never borrow a passing one.
    const mode=proMode();
    // «سكالب» replaces the selected frame instead of extending it: a mode that says
    // M15/M30 must never hand back an H4 trade. Every other mode scans the selected
    // frame first and adds its own.
    const onlyMode=(mode==='scalp');
    const want=(onlyMode?(MODE_FRAMES[mode]||[]):[tf].concat(MODE_FRAMES[mode]||[]))
      .filter((f,i,a)=>a.indexOf(f)===i);
    const scans=await Promise.all(want.map(function(f){
      const prev=LIVE_BARS[f];
      LIVE_BARS[f]={at:0,candles:(prev&&prev.candles)||null};
      return gateCandles(symbol,f).then(function(got){
        if(!got.candles || got.candles.length<100) return {tf:f,error:'شموع قليلة'};
        return {tf:f,candles:got.candles,gate:gateFromCandles(got.candles,symbol,f,got.source,profFor(f))};
      }).catch(function(e){ return {tf:f,error:(e&&e.message)||'فشل التحميل'}; });
    }));
    const frames={};
    scans.forEach(function(r){ frames[r.tf]=r; });
    const scanned=want.filter(f=>frames[f]&&frames[f].candles);
    // The spot-vs-candles check is per frame: a frame whose last closed close is too far
    // from the live quote is skipped on its own, never the whole scan.
    const skipped=[];
    const usable=scanned.filter(function(f){
      if(symbol!=='XAUUSD') return true;
      const gd=dataGuard(live,tickNow,frames[f].candles,f);
      if(!gd.block) return true;
      skipped.push({tf:f,why:gd.reason||gd.msg});
      return false;
    });
    if(!usable.length){
      const msg=skipped.length
        ?('مفيش فريم بياناته متسقة مع السعر اللحظي — '+skipped.map(s=>s.tf+': '+s.why).join(' · ')+'.')
        :'مش قادر أجيب شموع كفاية دلوقتي — جرّب تاني بعد لحظات.';
      if(out) out.innerHTML='<p class="muted tiny">'+esc(msg)+'</p>';
      if(skipped.length) err(msg);
      return;
    }
    // 3) One draft per frame, quoted on the broker basis so the levels match the price on
    //    screen. A refused frame comes back with no levels at all, so only a studied setup
    //    can be actionable; when nothing is, the best gate still shows why it stayed empty.
    const drafts=usable.map(function(f){
      const cs=frames[f].candles, last=cs[cs.length-1];
      const bfx=(live&&last&&last.c>0)?+((live/last.c).toFixed(4)):1;
      const d=tradeDraft(cs,f,bfx,live,frames[f].gate);
      return d?Object.assign(d,{gate:frames[f].gate}):null;
    }).filter(Boolean);
    const frameSummary=drafts.map(function(d){
      return {frame:d.tf,profile:d.prof,label:d.label||null,bias:d.side,
        entry:d.entry,stop:d.stop,target:d.tp,rsi:d.rsi,atr:d.atr,expected_hold:d.hold,
        gate:{pass:!!d.gate.pass,pf:d.gate.pf,pfNet:d.gate.pfNet,trades:d.gate.trades,dd:d.gate.max_dd,
          stress_pf:d.gate.stressPf,
          oos:d.gate.oos?{level:d.gate.oos.level,pf:d.gate.oos.oosPf,n:d.gate.oos.oosN}:null,
          wf:d.gate.wf?{level:d.gate.wf.level,passed:d.gate.wf.passed,total:d.gate.wf.total}:null,
          reasons:d.gate.reasons||[],recent_pf:(d.gate.recent&&d.gate.recent.pf)}};
    });
    const frameView=frameAgreementView(frameSummary);
    const byPf=function(a,b){ return (b.gate.pass?1:0)-(a.gate.pass?1:0)||b.gate.pf-a.gate.pf; };
    // A frame whose smallest lot breaks the risk plan cannot be taken, so a frame that fits
    // wins over a "better" one that does not; the card still names what was skipped.
    const ranked=drafts.slice().sort(byPf);
    // Every frame gets its drift reading once. When the guard is on, a drifting frame is
    // removed from the pool so another frame can still trade; if nothing is left, it refuses.
    const driftOn=driftBlockOn();
    ranked.forEach(function(d){ d.drift=driftFor(d.tf); });
    const driftOut=driftOn?ranked.filter(d=>JL.driftBlocks(d.drift,true)):[];
    const pool=ranked.filter(d=>driftOut.indexOf(d)<0);
    const draft=JL.chooseTrade(pool.length?pool:ranked);
    if(!draft){ if(out) out.innerHTML='<p class="muted tiny">محتاج شموع أكتر على '+esc(usable[0])+' عشان أبني الصفقة.</p>'; return; }
    const pick=draft.tf, got=frames[pick], candles=got.candles;
    draft.modeUsed=mode;
    // Named before the frame row is built, so a drifted frame is never described as failing
    // its gate.
    if(driftOut.length) draft.driftSkipped=driftOut.map(d=>({tf:d.tf,n:d.drift.n,pf:d.drift.pf,gatePf:d.drift.gatePf,ratio:d.drift.ratio}));
    // SMC must come from the frame the trade is built on, and before journalAdd writes
    // the entry — otherwise the stored SMC alignment uses a stale/null structure.
    try{ if(typeof SMC!=='undefined' && candles && candles.length>=30) PRO_SMC=SMC.analyze(candles); }catch(e){}
    if(candles && candles.length) draft.barT=candles[candles.length-1].t;
    draft.scan=usable.map(function(f){ const g=frames[f].gate;
      return f+(g.label?(' '+g.label):'')+' PF صافي '+fmt(g.pfNet!=null?g.pfNet:g.pf)+(g.pass?' ✅':' ⛔'); }).join(' · ')
      +(skipped.length?(' · متخطّى: '+skipped.map(s=>s.tf+' ('+s.why+')').join(', ')):'');
    // A frame skipped for drift did pass its gate; saying "not passing the gate" would lie.
    if(pick!==tf && !onlyMode){
      if((draft.driftSkipped||[]).some(d=>d.tf===tf)) draft.driftFrom=tf;
      else draft.fallbackFrom=tf;
    }
    if(driftOn && JL.driftBlocks(draft.drift,true)){
      driftBlockTrade(draft, driftOut.map(d=>d.tf));
      REC_PIN=draft;
      renderTrade(draft);
      err('الصفقة مرفوضة — '+draft.driftMsg+' تقدر توقف المنع من «منع الصفقة على فريم منحرف» في خطة الصفقة.');
      return;
    }
    if(JL.riskBlocked(draft)){
      riskBlockTrade(draft);
      REC_PIN=draft;
      renderTrade(draft);
      err('الصفقة مرفوضة — '+draft.riskMsg+' عدّل «مخاطرة %» أو «رأس المال» في خطة الصفقة.');
      return;
    }
    // The picked frame already passed the per-frame spot check above.
    // The plan card belongs to the frame the user picked. Only when the trade is built on
    // that same frame do we refresh its shared candles; an alternative frame is shown on
    // its own inside the trade card, never as if it were the selected frame's plan.
    if(pick===tf){
      GATE_CANDLES=candles;
      GATE_CACHE={key:symbol+':'+tf,at:Date.now(),data:got.gate};
      renderGate(got.gate); renderRules(); renderPlan();
    }
    const strict=strictSmcOn();
    draft.smcAligned=smcAligned(draft.side,PRO_SMC);
    if(strict && draft.entry!=null && !draft.smcAligned){
      strictSmcBlock(draft,PRO_SMC);
      renderTrade(draft);
      err('فلتر SMC الصارم: '+(draft.blockedSide==='BUY'?'شراء':'بيع')+' مش متوافق مع SMC ('+(draft.smcTrend||'—')+') — مفيش توصية.');
      return;
    }
    // Several 1% trades are not 1% of risk: the sum of what is still live has a ceiling too.
    const capHit=JL.riskCapHit(journalLoad(), draft.riskPct, planCap());
    if(capHit){
      riskBlockTrade(draft,'مجموع المخاطرة المفتوحة '+fmt(capHit.open)+'% + الصفقة دي '+fmt(capHit.add)+
        '% = '+fmt(capHit.total)+'%، وده يعدّي الحد '+fmt(capHit.cap)+'%.');
      draft.riskCap=true; draft.capOpen=capHit.open; draft.capAdd=capHit.add;
      draft.capTotal=capHit.total; draft.capCap=capHit.cap;
      REC_PIN=draft;
      renderTrade(draft);
      err('الصفقة مرفوضة — حد المخاطرة المفتوحة ('+fmt(capHit.total)+'% > '+fmt(capHit.cap)+'%). اقفل صفقة أو ارفع الحد.');
      return;
    }
    const logStart=Date.now();
    const logged=journalAdd(draft);
    // The rules trade is complete before any network call: show it now and let one AI
    // review update the card in the background instead of blocking the button for 4-5s.
    renderTrade(draft);
    const models=proSortedModels();
    if(!models.length){ err('الصفقة اتحسبت من القواعد — اربط موديل AI عشان يراجعها كمان.'); return; }
    err('صفقة القواعد جاهزة على '+pick+' — الـAI ('+models[0].name+') بيراجع…'+
      (draft.drift&&draft.drift.level==='warn'
        ? (' ⚠️ أداء '+pick+' الحقيقي أقل من البوابة: PF صافي '+fmt(draft.drift.pf)+' مقابل بوابة صافية '+fmt(draft.drift.gatePf)+'.')
        : '')+
      ((function(){ const n=JL.driftSkipNote(draft.driftSkipped); return n?(' · اتخطّى '+n+' لانحرافه عن البوابة.'):''; })()));
    aiReview(draft,{logged,logStart,pick,tf,symbol,live,candles,provider:models[0],
      frames:frameSummary,view:frameView,token:++AI_REVIEW_TOKEN});
  }catch(e){
    err('فشل توليد الصفقة: '+(e&&e.message||e));
    if(out) out.innerHTML='<p class="muted tiny">حصل خطأ وأنا بجيب السعر/الشموع — اضغط «توليد» تاني.</p>';
  }finally{
    PRO_BUSY=false;
    if(btn) btn.disabled=false;
  }
}
/* The scan and the live journal are facts the model should reason about, not guess at.
   Built once per run and shipped inside the AI context. */
function frameAgreementView(frames){
  const list=frames||[], passing=list.filter(f=>f.gate&&f.gate.pass);
  const n=s=>passing.filter(f=>f.bias===s).length;
  const buy=n('BUY'), sell=n('SELL');
  return {passing:passing.length,total:list.length,buy:buy,sell:sell,wait:n('WAIT'),
    direction:buy>sell?'BUY':(sell>buy?'SELL':'SPLIT'),
    frames:list.map(f=>f.frame+':'+f.bias+(f.gate&&f.gate.pass?'':' (مرفوض)'))};
}
/* A model that lands against two or more frames which actually passed their gate is not
   silently followed: the card says so. It is a warning, never an automatic veto. */
function frameConflict(side, view){
  if(!view||(side!=='BUY'&&side!=='SELL')) return null;
  const agree=side==='BUY'?view.buy:view.sell, against=side==='BUY'?view.sell:view.buy;
  if(against<2||against<=agree) return null;
  return {side:side,against:against,agree:agree,passing:view.passing,direction:view.direction};
}
function journalTrackRecord(){
  const done=journalLoad().filter(i=>i.r!=null&&i.status!=='expired');
  if(!done.length) return {closed:0,note:'no closed journal trades yet'};
  const wins=done.filter(i=>i.r>0).length;
  const gw=done.filter(i=>i.r>0).reduce((a,i)=>a+(+i.r||0),0);
  const gl=Math.abs(done.filter(i=>i.r<0).reduce((a,i)=>a+(+i.r||0),0));
  return {closed:done.length,wins:wins,win_rate:Math.round(wins/done.length*100),
    pf:gl?+(gw/gl).toFixed(2):null,net_r:+done.reduce((a,i)=>a+(+i.r||0),0).toFixed(2)};
}
/* The rules trade is already on screen before this runs. One background review may
   adjust it; a newer run or a frame change invalidates it through the token. */
async function aiReview(draft, o){
  const {logged,logStart,pick,tf,symbol,live,candles,provider,frames,token}=o;
  const view=o.view||frameAgreementView(frames||[]);
  const same=()=>token===AI_REVIEW_TOKEN
    && (proEl('proSymbol')?.value||'XAUUSD')===symbol
    && (proEl('proInterval')?.value||'H4')===tf;
  try{
    const ctx=await buildProContext(true);
    if(!same()) return;
    ctx.live_price=live;
    ctx.analysis_frame=pick;
    ctx.selected_frame=tf;
    // buildProContext analyses the SELECTED frame. When the trade fell back to another
    // frame, the AI context and the alignment check must use the trade frame's SMC.
    if(pick!==tf){
      try{ if(typeof SMC!=='undefined' && candles && candles.length>=30){ PRO_SMC=SMC.analyze(candles); ctx.smc=PRO_SMC; } }catch(e){}
    }
    ctx.strategy_signal=null;
    // The model used to read the rejected selected frame's gate (H1 PF 0.82) and reject a
    // perfectly passing H4 trade, so the gate it sees is the one the trade was built on.
    ctx.quality_gate={pass:draft.gate.pass,pf:draft.gate.pf,pfNet:draft.gate.pfNet,
      stressPf:draft.gate.stressPf,trades:draft.gate.trades,mdd:draft.gate.max_dd,oosNet:draft.gate.oosNet,
      oos:draft.gate.oos?{level:draft.gate.oos.level,pf:draft.gate.oos.oosPf,n:draft.gate.oos.oosN}:null,
      wf:draft.gate.wf?{level:draft.gate.wf.level,passed:draft.gate.wf.passed,total:draft.gate.wf.total}:null,
      failed:(draft.gate.reasons||[]),
      frame:pick,profile:draft.prof,label:draft.label,avg_hold:draft.hold,
      minPF:STRAT.minPF,minTrades:STRAT.minTrades,
      note:pick!==tf?('فريم '+tf+' اللي المستخدم مختاره مش مجتاز البوابة، والصفقة محسوبة على '+pick+' المجتاز'):null};
    ctx.frames=frames||[];
    ctx.confluence=view;
    ctx.track_record=journalTrackRecord();
    ctx.trade_draft=draft.entry==null
      ? {frame:pick,bias:draft.side,rsi:draft.rsi,atr:draft.atr,next_level:draft.nextLevel,note:'no valid entry level on the newest closed bar'}
      : {frame:pick,profile:draft.prof,setup:draft.label,expected_hold:draft.hold,
         side:draft.side,kind:draft.kind,entry:draft.entry,stop:draft.stop,target:draft.tp,
         rr:draft.rr,atr:draft.atr,rsi:draft.rsi,lots:draft.lots,risk_usd:draft.riskAt,
         live_price:draft.live,gap_from_live:draft.gap,gate:{pass:draft.gate.pass,pf:draft.gate.pf,
           pfNet:draft.gate.pfNet,stressPf:draft.gate.stressPf,trades:draft.gate.trades,oosNet:draft.gate.oosNet,
           oos:draft.gate.oos?draft.gate.oos.level:null,wf:draft.gate.wf?draft.gate.wf.level:null}};
    const q='السياق فيه trade_draft و ctx.smc (SMC/ICT: trend, BOS/CHoCH, order blocks, FVG, liquidity, premium/discount, kill zone). استخدم ctx.smc لتحديد bias/entry/stop/target. الأخبار (web_search) تؤثر على bias.  محسوب من قواعد الباكتيست على الشموع المقفولة، وlive_price هو سعر البروكر وقت الضغط. أنت من يحدد الصفقة. استخدم trade_draft (قراءة قواعد) كمرجع، لكن اقترح مستوياتك الخاصة (entry/stop/targets) مع سبب رقمي. إذا اعتمدت مستويات القواعد، انسخها كما هي. ctx.frames فيه كل فريم اتفحص بنفس البوابة (اتجاه + PF صافي/إجهاد/خارج العيّنة/شرائح + RSI/ATR) وctx.confluence ملخص توافقهم وctx.track_record أداء السجل الحقيقي — راجعهم، ولو رأيك يعارض فريمين مجتازين أو أكتر لازم سبب رقمي من الأخبار أو SMC في conditions. entry must be within 1 ATR of live_price; if no valid near entry, return WAIT with empty levels. راجع بالأرقام: هل الاتجاه متوافق مع EMA السريعة/البطيئة للإعداد (trade_draft.profile) وRSI؟ هل الوقف والهدف منطقيين مقابل ATR والأخبار؟ أرجع JSON فقط بالحقول: bias (BUY أو SELL أو WAIT)، verdict (واحدة من الكلمات دي بالظبط: اعتمد أو عدّل أو استنى)، entry، stop، targets (مصفوفة)، rr، conditions (سبب رقمي مختصر)، risk. احكم على quality_gate المرفق لأنه بتاع فريم الصفقة نفسه (trade_draft.frame) ومتقارنوش بفريم تاني. لو اعتمدت انسخ أرقام trade_draft كما هي. لو عدّلت اكتب الأرقام الجديدة واذكر السبب الرقمي في conditions. لو الدخول أمر معلّق اذكر ده في conditions. ممنوع وعود ربح.';
    const messages=[{role:'system',content:PRO_SYSTEM+' أرجع JSON فقط بالحقول المطلوبة، بدون أي نص إضافي.'},
      {role:'user',content:JSON.stringify({question:q,context:ctx})}];
    // One review call only: the rules card is already on screen, so a second or third
    // provider would only spend the user's key on a card that already works.
    const r=await proCallChat(provider,messages,null);
    if(!same()) return;
    if(r.ok) markProviderOK(provider); else markProviderFail(provider);
    let ai=null, model=null;
    if(r.ok){ const o=parseJSON(r.text); if(o&&o.bias){ ai=o; model=provider.name; } }
    const strict=strictSmcOn();
    if(ai){
      ai._model=model; ai.symbol=symbol; ai.tf=pick;
      // AI is the generator now: build an executable trade from its levels, validated.
      let final=aiToTrade(ai,draft,live) || draft;
      // An AI that echoes the rules' levels adds no numbers, only an opinion. The rule lives
      // in journal_logic.js so it can be tested outside the browser.
      final.source = JL.aiLevelSource(draft, final);
      // The model's own levels can need a lot the plan cannot afford: rejected on risk, and
      // the rules trade (when there is one) keeps the card.
      if(final.source!=='rules' && JL.riskBlocked(final)){
        const why='المستويات المقترحة بتحتاج '+((final.lots||0)).toFixed(2)+' لوت = مخاطرة '+
          fmt(final.riskPct)+'% > '+fmt(final.wantPct)+'%';
        if(draft.entry!=null)
          final=Object.assign({},draft,{source:'rules',ai:ai,aiNoLevels:true,aiSide:final.side,aiReject:why});
        else{
          riskBlockTrade(final,why);
          REC_PIN=final;
          renderTrade(final);
          err('صفقة الـAI مرفوضة — '+why+'.');
          return;
        }
      }
      // Only once the setup fits on its own does the sum of what is live matter: a trade that
      // breaks the per-trade limit must say so, not be blamed on the open-risk ceiling.
      if(final.source!=='rules' && final.entry!=null){
        const capHit=JL.riskCapHit(journalLoad(), final.riskPct, planCap());
        if(capHit){
          riskBlockTrade(final,'مجموع المخاطرة المفتوحة '+fmt(capHit.open)+'% + الصفقة دي '+fmt(capHit.add)+
            '% = '+fmt(capHit.total)+'%، وده يعدّي الحد '+fmt(capHit.cap)+'%.');
          final.riskCap=true; final.capOpen=capHit.open; final.capAdd=capHit.add;
          final.capTotal=capHit.total; final.capCap=capHit.cap;
          REC_PIN=final;
          renderTrade(final);
          err('صفقة الـAI مرفوضة — حد المخاطرة المفتوحة ('+fmt(capHit.total)+'% > '+fmt(capHit.cap)+'%).');
          return;
        }
      }
      // The model's numbers can be unusable while the rules' trade is still valid: the card
      // keeps the executable rules levels and states why the proposal was dropped.
      if(final.aiNoLevels && draft.entry!=null)
        final=Object.assign({},draft,{source:'rules',ai:ai,
          aiNoLevels:true,aiSide:final.aiSide,aiReject:final.aiReject});
      final.ai=ai;
      if(final.source==='ai' && final.entry!=null) final.frameConflict=frameConflict(final.side,view);
      // A setup the rules could not see is exactly where the review adds something, so it
      // gets its own journal row: without this the sample only holds trades the rules found
      // and the comparison can never say the AI added a trade.
      let rowId=logged?logged.id:null;
      if(!rowId && final.entry!=null){
        const nr=journalAdd(Object.assign({},final,{source:'ai'}));
        if(nr) rowId=nr.id;
      }
      final.smcAligned=smcAligned(final.side,PRO_SMC);
      if(strict && final.entry!=null && !final.smcAligned){
        const blockedSide=final.side;
        strictSmcBlock(final,PRO_SMC);
        if(logged && logged.at>=logStart) journalDrop(logged.id);
        proSaveRec(Object.assign({},ai,{bias:'WAIT',_trade:{entry:null,stop:null,tp:null,lots:0,tf:pick},source:'rules'}));
        renderTrade(final);
        err('فلتر SMC الصارم رفض صفقة الـAI: '+(blockedSide==='BUY'?'شراء':'بيع')+' مش متوافق مع SMC ('+(final.smcTrend||'—')+').');
        return;
      }
      if(final.smcAligned && smcValidated() && isFinite(final.conf)) final.conf=Math.min(100,final.conf+10);
      ai._reject = final.aiReject || undefined;
      const recSave=Object.assign({},ai,{_trade:{entry:final.entry,stop:final.stop,tp:final.tp,lots:final.lots,tf:pick},source:final.source});
      if(final.aiNoLevels){ recSave.bias='WAIT'; recSave.wait_conditions=final.aiReject||null; }
      proSaveRec(recSave);
      const jid=logged?logged.id:rowId;
      if(jid){
        const saved=journalLoad(), row=saved.find(x=>x.id===jid);
        if(row){
          row.ai=verdictAr(ai.verdict)||String(ai.bias||'').toUpperCase();
          row.aiModel=model;
          row.source=final.source||'rules';
          row.frameConflict=final.frameConflict?1:0;
          if(final.entry!=null){ row.entry=final.entry; row.stop=final.stop; row.tp=final.tp; row.side=final.side;
            row.kind=final.kind; row.lots=final.lots; row.riskAt=final.riskAt; row.rr=final.rr;
            row.smcAligned=final.smcAligned;
            row.smcTrend=PRO_SMC?PRO_SMC.trend:null;
            row.smcZone=PRO_SMC&&PRO_SMC.premiumDiscount?PRO_SMC.premiumDiscount.currentZone:null; }
          journalSave(saved); journalRender();
        }
      }
      renderTrade(final);
      if(final.aiNoLevels && final.entry==null)
        err('الـAI ('+model+') اقترح '+(final.aiSide==='BUY'?'شراء':'بيع')+' لكن '+
          (final.aiReject||'مستوياته مش صالحة')+' — مفيش صفقة.');
      else
        err('صفقة '+final.side+' على '+pick+' — '+(final.source==='ai'?'توليد الـAI':'قواعد الباكتيست')+' ('+model+'): '+(ai.verdict||ai.bias)+'.'+
          (final.frameConflict?(' ⚠️ رأي الـAI ضد توافق '+final.frameConflict.against+' فريم مجتاز.'):'')+
          (function(){ const n=JL.driftSkipNote(final.driftSkipped); return n?(' · اتخطّى '+n+' لانحرافه عن البوابة.'):''; })());
    }else{
      draft.source='rules';
      draft.smcAligned=smcAligned(draft.side,PRO_SMC);
      if(draft.smcAligned && smcValidated() && isFinite(draft.conf)) draft.conf=Math.min(100,draft.conf+10);
      renderTrade(draft);
      err('الصفقة اتحسبت من القواعد، لكن الـAI مرجعش رأي — جرّب موديل تاني.');
    }
  }catch(e){
    if(same()) err('الـAI مرجعش رأي ('+(e&&e.message||e)+') — التوصية اللي على الشاشة هي بتاعة القواعد.');
  }
}
/* ---------- chat engine ---------- */
async function proCallChat(p,messages,onChunk){
  const started=Date.now(), url=p.base_url.replace(/\/$/,'')+'/chat/completions';
  const headers={'Authorization':'Bearer '+p.api_key,'Content-Type':'application/json'};
  const base={model:p.model,messages,temperature:0.35,max_tokens:1400};
  try{
    const r=await fetch(url,{method:'POST',headers,body:JSON.stringify({...base,stream:true})});
    if(!r.ok||!r.body) throw new Error('HTTP '+r.status);
    const reader=r.body.getReader(), dec=new TextDecoder();
    let buf='', full='';
    for(;;){
      const {done,value}=await reader.read(); if(done) break;
      buf+=dec.decode(value,{stream:true});
      let i;
      while((i=buf.indexOf('\n\n'))>=0){
        const raw=buf.slice(0,i); buf=buf.slice(i+2);
        for(const line of raw.split('\n')){
          if(!line.startsWith('data:')) continue;
          const data=line.slice(5).trim(); if(!data||data==='[DONE]') continue;
          try{ const j=JSON.parse(data), t=j.choices?.[0]?.delta?.content; if(t){ full+=t; if(onChunk) onChunk(full); } }catch(e){}
        }
      }
    }
    if(!full.trim()) throw new Error('empty stream');
    return {ok:true,text:full,error:null,ms:Date.now()-started,name:p.name,model:p.model};
  }catch(e){
    try{
      const r=await fetch(url,{method:'POST',headers,body:JSON.stringify({...base,stream:false})});
      if(!r.ok) throw new Error('HTTP '+r.status);
      const d=await r.json(), text=(d.choices||[])[0]?.message?.content||'';
      if(!text) throw new Error('empty response');
      if(onChunk) onChunk(text);
      return {ok:true,text,error:null,ms:Date.now()-started,name:p.name,model:p.model};
    }catch(e2){ return {ok:false,text:'',error:redact(e2.message,p.api_key),ms:Date.now()-started,name:p.name,model:p.model}; }
  }
}
async function proSend(preset){
  if(PRO_BUSY) return;
  const input=proEl('proInput');
  const text=(preset||input?.value||'').trim();
  if(!text) return;
  if(input) input.value='';
  err(''); proPush('user',text);
  // Mandatory gate in chat too: a trade question on a weak setup is refused before any AI call.
  const gate=await ensureGate();
  renderGate(gate);
  if(!gate.pass && wantsTradeDecision(text)){
    proPush('bot',gateBlockText(gate),{model:'بوابة الجودة'});
    return;
  }
  const models=proActiveModels();
  if(!models.length){
    const msg='لسه مفيش ذكاء اصطناعي مربوط. الموديلات المجانية محتاجة مفتاح (Groq/Gemini/Mistral/Cerebras/HF). المفتاح بيتحفظ في متصفح الهاتف بس، والتطبيق هيشتغل من غير أي كمبيوتر.';
    const id=proPush('bot',msg);
    const body=proFind(id)?.querySelector('.body');
    if(body) body.innerHTML=proMd(msg)+
      '<div class="foot"><button onclick="proConnect()"><svg class="ico"><use href="#i-key"/></svg> اربط AI مجاني الآن</button></div>';
    proConnect();
    return;
  }
  if(!PRO_CTX||Date.now()-PRO_CTX_AT>10*60*1000){
    const stamp=proEl('ctxStamp'); if(stamp) stamp.textContent='بحدّث بيانات السوق قبل الرد...';
    try{ PRO_CTX=await buildProContext(); PRO_CTX_AT=Date.now(); refreshContext(); }catch(e){}
  }
  await ensureWebSearch(true);
  const hist=proChat().slice(-5,-1).map(m=>({role:m.role==='user'?'user':'assistant',content:String(m.text||'').slice(0,700)}));
  const messages=[{role:'system',content:PRO_SYSTEM},...hist,
    {role:'user',content:JSON.stringify({question:text,context:PRO_CTX})}];

  PRO_BUSY=true;
  const btn=proEl('sendBtn'), lbl=btn?.querySelector('span');
  if(btn){ btn.disabled=true; if(lbl) lbl.textContent='جاري الرد...'; }
  const ids=models.map(p=>{
    const id=proPush('bot','جاري التحليل...',{model:p.name,at:proTime()});
    const body=proFind(id)?.querySelector('.body');
    if(body) body.innerHTML='<span class="typing"><i></i><i></i><i></i></span> جاري التحليل...';
    return id;
  });
  try{
    if(models.length>1){
      await Promise.all(models.map((p,k)=>proCallChat(p,messages,partial=>{
        proUpdate(ids[k],partial,{model:p.name,at:proTime()});
      }).then(r=>{
        r.ok?markProviderOK(p):markProviderFail(p);
        const final=r.ok?enforceGateOnReply(r.text,gate):'تعذّر الحصول على رد من '+p.name+' — '+r.error;
        proUpdate(ids[k],final,{model:p.name,ms:r.ms,at:proTime()});
      })));
    }else{
      const p=models[0], id=ids[0];
      const fallbacks=proSortedModels().filter(x=>x.base_url!==p.base_url||x.model!==p.model).slice(0,3);
      let r=await proCallChat(p,messages,partial=>proUpdate(id,partial,{model:p.name,at:proTime()}));
      if(!r.ok) markProviderFail(p); else markProviderOK(p);
      let used=p, tries=0;
      while(!r.ok&&tries<fallbacks.length){
        const next=fallbacks[tries++];
        proUpdate(id,'⚠️ '+p.name+' فشل ('+r.error+') — جاري التجربة مع '+next.name+'...',{model:next.name,at:proTime()});
        r=await proCallChat(next,messages,partial=>proUpdate(id,partial,{model:next.name,at:proTime()}));
        if(!r.ok) markProviderFail(next); else markProviderOK(next);
        used=next;
      }
      const final=r.ok?enforceGateOnReply(r.text,gate):'كل المزودات فشلت. آخر خطأ: '+r.error;
      proUpdate(id,final,{model:used.name,ms:r.ms,at:proTime()});
    }
  }catch(e){ err('خطأ: '+e.message); }
  finally{
    PRO_BUSY=false;
    if(btn){ btn.disabled=false; const l=btn.querySelector('span'); if(l) l.textContent='إرسال'; }
  }
}

/* ---------- automatic analysis (card only, no alerts) ---------- */
var AUTO_TIMER=null;
function proSignalKey(sym,tf){ return 'market-ai-signal-'+sym+'-'+tf; }
/* ---------- market session alarm (gold: opens Sun 22:00 UTC, closes Fri 21:00 UTC,
   daily break 21:00–22:00 UTC) ---------- */
var SESSION_ALARM=true, SESSION_TIMER=null, SESSION_LAST=null;
// Rules live in session.js only; the SW imports the same file.
var SESSION_OPEN_MIN=MarketSession.OPEN_MIN, SESSION_CLOSE_MIN=MarketSession.CLOSE_MIN;
function sessionStateAt(ms){ return MarketSession.sessionStateAt(ms); }
function sessionNextChange(ms){
  const nowState=sessionStateAt(ms), base=new Date(ms);
  const t0=Date.UTC(base.getUTCFullYear(),base.getUTCMonth(),base.getUTCDate());
  let best=null;
  for(let i=0;i<9;i++){
    [SESSION_CLOSE_MIN,SESSION_OPEN_MIN].forEach(min=>{
      const t=t0+i*86400000+min*60000;
      // only the boundary that actually flips the state counts
      if(t>ms && sessionStateAt(t)!==nowState && (best===null||t<best)) best=t;
    });
  }
  return best||ms;
}
function sessionDur(ms){
  const m=Math.max(0,Math.round(ms/60000)), h=Math.floor(m/60);
  return (h?h+'س ':'')+(m%60)+'د';
}
function sessionWhen(ms,latin){
  // latin: Arabic weekday with Latin 24h digits, so the block keeps one digit style.
  return latin
    ? new Date(ms).toLocaleDateString('ar-EG',{weekday:'short'})+' '+mktClock(ms)
    : new Date(ms).toLocaleString('ar-EG',{weekday:'short',hour:'2-digit',minute:'2-digit'});
}
function sessionText(now){
  const open=sessionStateAt(now), next=sessionNextChange(now);
  return {open,next,
    label:open?('السوق مفتوح · يقفل بعد '+sessionDur(next-now))
              :('السوق مقفول · يفتح بعد '+sessionDur(next-now))};
}
function renderSession(){
  const btn=proEl('sessionChip'); if(!btn) return null;
  const now=Date.now(), s=sessionText(now);
  btn.className='session-chip '+(s.open?'s-open':'s-closed')+(SESSION_ALARM?'':' s-muted');
  btn.innerHTML='<i class="dot"></i><span>'+esc(s.label)+'</span>'+
    (SESSION_ALARM?'':'<b class="bell-off">منبه مقفول</b>');
  btn.title=(s.open?'غلق':'فتح')+' السوق '+sessionWhen(s.next)+' · اضغط '+(SESSION_ALARM?'لإيقاف':'لتشغيل')+' المنبه';
  return s;
}
function proSessionNotify(open,next){
  const txt=open?'السوق فتح — الذهب بيتداول دلوقتي':('السوق قفل — التداول وقف لحد '+sessionWhen(next));
  const toast=proEl('autoToast');
  if(toast){ toast.textContent=txt; toast.style.display='block';
    setTimeout(()=>{ toast.style.display='none'; },12000); }
  if('Notification' in window && Notification.permission==='granted'){
    const title=open?'Market AI Pro — السوق فتح':'Market AI Pro — السوق قفل';
    const opts={body:txt,icon:'icon-192.png',tag:'market-ai-session',data:{url:'./pro.html'}};
    if('serviceWorker' in navigator){
      navigator.serviceWorker.ready
        .then(reg=>reg.showNotification(title,opts))
        .catch(()=>{ try{ new Notification(title,opts); }catch(e){} });
    }else{
      try{ new Notification(title,opts); }catch(e){}
    }
  }
}
/* ---------- market hours: when each cash session opens, in the reader's own clock ----------
   UTC windows of the four sessions gold trades through. `days` are the UTC weekdays the
   session opens on (0 = Sunday) and `dur` is its length in minutes; Sydney crosses midnight. */
var MARKET_SESSIONS=[
  {name:'سيدني',start:21*60,dur:9*60,days:[0,1,2,3,4]},
  {name:'طوكيو',start:0,dur:9*60,days:[1,2,3,4,5]},
  {name:'لندن',start:7*60,dur:9*60,days:[1,2,3,4,5]},
  {name:'نيويورك',start:12*60,dur:9*60,days:[1,2,3,4,5]}
];
// Latin digits + 24h so the opening times read the same as the UTC table under them.
function mktClock(ms){ return new Date(ms).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',hour12:false}); }
function marketHours(now){
  now=now||Date.now();
  const d=new Date(now), t0=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate());
  return MARKET_SESSIONS.map(function(s){
    // One pass from yesterday to next week: it finds the window we are inside (Sydney's
    // starts the day before) or the next one, with nothing to sort.
    let open=false, left=null, at=null;
    for(let i=-1;i<8;i++){
      const st=t0+i*86400000+s.start*60000;
      if(s.days.indexOf(new Date(st).getUTCDay())<0) continue;
      const end=st+s.dur*60000;
      if(now>=st && now<end){ open=true; left=sessionDur(end-now); break; }
      if(st>now && (at===null||st<at)) at=st;
    }
    const from=t0+s.start*60000;
    return {name:s.name, open, left, at,
      hours:mktClock(from)+'–'+mktClock(from+s.dur*60000)};
  });
}
function renderMarketHours(s,now){
  const box=proEl('ctxSessions'); if(!box) return;
  now=now||Date.now(); s=s||sessionText(now);
  const rows=marketHours(now);
  box.innerHTML='<div class="sess-head"><span>مواعيد فتح الأسواق</span><i>بتوقيتك · '+esc(mktClock(now))+'</i></div>'+
    '<div class="sess-gold '+(s.open?'on':'off')+'">الذهب '+(s.open?'مفتوح · يقفل '+esc(sessionWhen(s.next,1))
      :'مقفول · يفتح '+esc(sessionWhen(s.next,1)))+'</div>'+
    '<div class="sess-grid">'+rows.map(function(r){
      return '<div class="sess-row '+(r.open?'on':'off')+'"><span class="s-name">'+esc(r.name)+'</span>'+
        '<span class="s-hours">'+esc(r.hours)+'</span>'+
        '<span class="s-state">'+(r.open?('مفتوح · يقفل بعد '+esc(r.left))
          :('يفتح '+esc(r.at?mktClock(r.at):'—')))+'</span></div>';
    }).join('')+'</div>'+
    '<p class="sess-note">الجلسات بتوقيتك المحلي · بالـUTC: سيدني 21:00–06:00 · طوكيو 00:00–09:00 · '+
      'لندن 07:00–16:00 · نيويورك 12:00–21:00. البروكر بيفصل ساعة يوميًا 21:00–22:00 UTC '+
      '(الجلسات مفتوحة بس الذهب بيقف)، والأسبوع بيفتح مع سيدني ويقفل مع نيويورك الجمعة.</p>';
}
function tickSession(){
  const now=Date.now(), s=renderSession()||sessionText(now);
  renderMarketHours(s,now);
  const cur=s.open?'open':'closed';
  if(SESSION_LAST && SESSION_LAST!==cur && SESSION_ALARM) proSessionNotify(s.open,s.next);
  SESSION_LAST=cur;
  return s;
}
function toggleSessionAlarm(){
  SESSION_ALARM=!SESSION_ALARM;
  const p=proPrefs(); p.alarm={on:SESSION_ALARM}; proSavePrefs(p);
  if(SESSION_ALARM && 'Notification' in window && Notification.permission==='default'){
    try{ Notification.requestPermission(); }catch(e){}
  }
  err(SESSION_ALARM?'منبه فتح/غلق السوق شغال — هيشعرك بالفتح والغلق.':'منبه فتح/غلق السوق اتوقف.');
  tickSession();
}
async function proAutoAnalyze(){
  const sym=proEl('proSymbol')?.value||'XAUUSD', tf=proEl('proInterval')?.value||'H4';
  // Keep context fresh so AI sees latest market+news.
  if(!PRO_CTX || Date.now()-PRO_CTX_AT > 4*60*1000){
    try{ PRO_CTX=await buildProContext(); PRO_CTX_AT=Date.now(); refreshContext(); }catch(e){}
  }
  const models=proActiveModels();
  if(!models.length) return null;
  const gate=await ensureGate();
  if(!gate.pass) return null;
  // Use a single model for auto (faster, less quota); manual button uses all.
  const p=models[0];
  const q='أعطني توصية عملية مبنية على السياق المرفق فقط. أرجع JSON فقط بالحقول: bias (BUY أو SELL أو WAIT)، entry، stop، targets (مصفوفة)، rr، conditions، risk. مفيش وعود ربح.';
  const messages=[{role:'system',content:PRO_SYSTEM+' أرجع JSON فقط بالحقول المطلوبة، بدون أي نص إضافي.'},
    {role:'user',content:JSON.stringify({question:q,context:PRO_CTX})}];
  try{
    const r=await proCallChat(p,messages,null);
    if(!r.ok){ markProviderFail(p); return null; }
    markProviderOK(p);
    const o=parseJSON(r.text);
    if(!o || !o.bias) return null;
    const rec={...o,_model:p.name};
    proSaveRec(rec); renderRec(rec);
    return rec;
  }catch(e){ return null; }
}
function stopAuto(){ if(AUTO_TIMER){ clearInterval(AUTO_TIMER); AUTO_TIMER=null; } }
function startAuto(mins){
  stopAuto();
  const m=mins||5;
  const ms=m*60*1000;
  AUTO_TIMER=setInterval(proAutoAnalyze,ms);
  proAutoAnalyze();
}
async function registerPeriodic(mins){
  if(!('serviceWorker' in navigator)) return;
  try{
    const reg=await navigator.serviceWorker.ready;
    if(!reg.periodicSync?.register) return;
    try{ await reg.periodicSync.register('market-ai-check',{minInterval:mins*60*1000}); }
    catch(e){ // Android Chrome may enforce a longer minimum — retry with 12h.
      await reg.periodicSync.register('market-ai-check',{minInterval:12*60*60*1000}).catch(()=>{});
    }
  }catch(e){}
}
async function toggleAuto(){
  const box=proEl('proAuto'), on=!!box?.checked;
  const prefs=proPrefs(); prefs.auto={on,mins:5}; proSavePrefs(prefs);
  if(on){
    if('Notification' in window && Notification.permission==='default'){
      try{ await Notification.requestPermission(); }catch(e){}
    }
    startAuto(5);
    registerPeriodic(720);
    err('التحليل التلقائي شغال (كل 5 دق) — AI يحلل السوق+الأخبار ويرسل توصية عند التغير. تنبيه خلفي (خشن) كل ~12 ساعة.');
  }else{
    stopAuto(); err('التحليل التلقائي متوقف.');
  }
}

/* ---------- system health: prove every input before trusting the numbers ---------- */
async function pingProvider(p){
  const started=Date.now(), url=p.base_url.replace(/\/$/,'')+'/chat/completions';
  try{
    const ctl=new AbortController(), tm=setTimeout(()=>ctl.abort(),12000);
    const r=await fetch(url,{method:'POST',signal:ctl.signal,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+p.api_key},
      body:JSON.stringify({model:p.model,messages:[{role:'user',content:'ping'}],max_tokens:1,temperature:0,stream:false})});
    clearTimeout(tm);
    return {ok:r.ok,ms:Date.now()-started,code:r.status};
  }catch(e){ return {ok:false,ms:Date.now()-started,err:(e&&e.message)||'فشل'}; }
}
function healthRow(rows,key,val,state){ rows.push({key,val,state}); }
async function runHealth(){
  const box=proEl('healthOut'); if(!box) return;
  box.innerHTML='<p class="muted tiny">جاري الفحص…</p>';
  const rows=[];
  let now=Date.now();
  let tick=(typeof GOLD_TICK!=='undefined')?GOLD_TICK:null;
  if((!tick||!tick.price||(tick.at&&now-tick.at>5*60*1000)) && typeof refreshGoldTick==='function'){
    try{ await refreshGoldTick(); tick=(typeof GOLD_TICK!=='undefined')?GOLD_TICK:tick; }catch(e){}
  }
  now=Date.now();
  if(tick&&tick.price&&tick.at){
    const age=Math.round((now-tick.at)/1000);
    healthRow(rows,'السعر',fmt(tick.price)+' $ · '+(tick.source||'—')+' · '+age+'ث',age<=120?'ok':age<=600?'warn':'bad');
  }else healthRow(rows,'السعر','مش متاح','bad');
  if(tick&&tick.sources&&tick.sources.length>1){
    const dev=tick.deviation_pct;
    healthRow(rows,'تطابق المصادر',tick.sources.length+' مصادر · أقصى فرق '+(dev==null?'—':dev+'%'),
      tick.agree===false?'bad':(tick.agree===true?'ok':'warn'));
  }else healthRow(rows,'تطابق المصادر','مصدر واحد — مش متأكد','warn');
  const tf=proEl('proInterval')?.value||'H4';
  try{
    const got=await gateCandles('XAUUSD',tf), cs=got.candles||[], last=cs.length?cs[cs.length-1]:null;
    const age=last?Math.round((now-last.t*1000)/60000):null;
    const maxAge=(TF_MIN[tf]||60)*2+10;
    let open=true; try{ open=MarketSession.sessionStateAt(Date.now()); }catch(e){}
    const stale=open&&age!=null&&age>maxAge;
    healthRow(rows,'الشموع',cs.length+' شمعة · آخر شمعة '+(age==null?'—':age+'د')+' · '+got.source,
      cs.length>=100&&!stale?'ok':cs.length>=100?'warn':'bad');
  }catch(e){ healthRow(rows,'الشموع','فشل التحميل: '+((e&&e.message)||e),'bad'); }
  try{
    const g=await ensureGate();
    healthRow(rows,'البوابة',g?((g.pass?'مقبول':'مرفوض')+' · PF '+fmt(g.pf)+' · '+fmt(g.trades)+' صفقة'+(g.at?' · '+ageLabel(g.at):'')):'—',
      g?(g.pass?'ok':'warn'):'bad');
  }catch(e){ healthRow(rows,'البوابة','فشل','bad'); }
  const models=proEnabledModels().slice(0,6);
  if(!models.length) healthRow(rows,'نماذج AI','مفيش مفاتيح — افتح «ربط AI»','warn');
  else{
    const res=await Promise.all(models.map(async p=>({p,r:await pingProvider(p)})));
    res.forEach(function(x){
      healthRow(rows,'AI',x.p.name+' / '+x.p.model+' · '+(x.r.ok?'جاهز':'فشل')+' · '+x.r.ms+'ms'+(x.r.code?(' · HTTP '+x.r.code):''),
        x.r.ok?'ok':(x.r.ms>=12000?'warn':'bad'));
    });
  }
  let bytes=0;
  try{ for(const k in localStorage){ if(Object.prototype.hasOwnProperty.call(localStorage,k)) bytes+=(localStorage.getItem(k)||'').length+k.length; } }catch(e){}
  healthRow(rows,'التخزين',Math.round(bytes/1024)+'KB · '+providers().length+' مزود · '+journalLoad().length+' توصية','ok');
  const sw=(typeof navigator!=='undefined'&&navigator.serviceWorker)?navigator.serviceWorker.controller:null;
  healthRow(rows,'PWA',sw?'مثبّت ونشط':'مش مثبّت — أعد فتح الرابط',sw?'ok':'warn');
  const smcV=smcValidated();
  const smcDone=journalLoad().filter(i=>i.r!==null&&i.status!=='expired'&&i.smcAligned).length;
  healthRow(rows,'تحقق SMC', smcV?'متاح ✅ — '+smcDone+' صفقة متطابقة · PF≥1.5':'بيجمع بيانات ('+smcDone+'/30)',smcV?'ok':'warn');
  try{
    const r=await fetch(location.href,{method:'HEAD',cache:'no-store'});
    const d=r.headers.get('date'), diff=d?Math.abs(Date.now()-new Date(d).getTime()):null;
    healthRow(rows,'ساعة الجهاز',diff==null?'غير معروف':('فرق '+Math.round(diff/1000)+' ثانية عن الخادم'),
      diff==null?'warn':diff<120000?'ok':'bad');
  }catch(e){ healthRow(rows,'ساعة الجهاز','ما اتقاسش','warn'); }
  const bad=rows.filter(r=>r.state==='bad').length, warn=rows.filter(r=>r.state==='warn').length;
  box.innerHTML='<p class="muted tiny">'+(bad||warn
    ?'انتبه: '+bad+' مشكلة و'+warn+' تحذير — اقرأ التفاصيل قبل ما تعتمد على التوصية.'
    :'كل الأنظمة سليمة — البيانات حية والموديلات جاهزة.')+'</p>'+
    rows.map(r=>'<div class="hrow"><span class="hk">'+esc(r.key)+'</span><span class="hv">'+esc(r.val)+
      '</span><span class="hs '+r.state+'">'+(r.state==='ok'?'✓':r.state==='warn'?'!':'✕')+'</span></div>').join('');
  const stamp=proEl('healthStamp'); if(stamp) stamp.textContent=proTime();
}
function renderSkeleton(){
  const gate=proEl('ctxGate');
  if(gate && !GATE_CACHE.data){ gate.className='gate loading'; gate.innerHTML='<b>بوابة الباكتيست</b> · بتحمّل تاريخ الذهب…'; }
  const rules=proEl('rulesOut');
  if(rules && !GATE_CANDLES) rules.innerHTML='<div class="skl"></div><div class="skl w70"></div><div class="skl w50"></div>';
  const conf=proEl('confOut');
  if(conf && !CONF.rows) conf.innerHTML='<div class="skl"></div><div class="skl w70"></div>';
  const rs=proEl('rulesStamp'); if(rs) rs.textContent='بيتحمّل…';
  const cs=proEl('confStamp'); if(cs) cs.textContent='بيتحمّل…';
}
function proInit(){
  try{ localStorage.removeItem('market-ai-pro-chat-v1'); }catch(e){}
  const sel=proEl('proSymbol');
  if(sel){
    sel.innerHTML=Object.entries(SYMBOLS).map(([k,v])=>`<option value="${k}">${esc(v.label)}</option>`).join('');
    sel.value=(proPrefs().symbol)||'XAUUSD';
  }
  // Migrate old default H1 (PF 0.82, rejected) to H4 (PF 1.37, passing) once.
  const prefs0=proPrefs();
  if(!prefs0._h4default && (prefs0.interval==='H1' || !prefs0.interval)){
    prefs0.interval='H4'; prefs0._h4default=1; proSavePrefs(prefs0);
  }
  const iv=proEl('proInterval'); if(iv) iv.value=(proPrefs().interval)||'H4';
  applySimpleMode(proPrefs().simpleMode !== false);
  const md=proEl('proMode'); if(md) md.value=proMode();
  proFillModels();
  const q=proEl('quickPrompts');
  if(q) q.innerHTML=PRO_PROMPTS.map(x=>'<button onclick="proSend(this.querySelector(\'span\').textContent)">'+
    '<svg class="ico"><use href="#i-bolt"/></svg><span>'+esc(x)+'</span></button>').join('');
  proRenderChat();
  // A saved recommendation belongs to one instrument/timeframe — never show it on another.
  const savedRec=proLoadRec();
  const curSym=proEl('proSymbol')?.value||'XAUUSD', curTf=proEl('proInterval')?.value||'H4';
  if(savedRec && (savedRec.symbol!==curSym || savedRec.tf!==curTf)){
    try{ localStorage.removeItem(PRO_REC_KEY); }catch(e){}
    renderRec(null);
  }else{
    renderRec(savedRec);
  }
  const input=proEl('proInput');
  if(input) input.addEventListener('keydown',e=>{ if(e.key==='Enter'&&!e.shiftKey){ e.preventDefault(); proSend(); } });
  const harmony=proEl('proHarmony'); if(harmony){
    harmony.checked=!!proPrefs().harmony;
    harmony.addEventListener('change',()=>{
      const prefs=proPrefs(); prefs.harmony=harmony.checked; proSavePrefs(prefs);
      err(harmony.checked?'تناغم المزودين شغال — التحليل هيوزّع على كل المزودات المتاحة.':'تناغم المزودين متوقف.');
    });
  }
  const strictBox=proEl('proSmcStrict');
  if(strictBox){
    strictBox.checked=!!proPrefs().smcStrict;
    strictBox.addEventListener('change',()=>{
      const prefs=proPrefs(); prefs.smcStrict=strictBox.checked; proSavePrefs(prefs);
      err(strictBox.checked?'فلتر SMC الصارم شغال — التوصية بتظهر بس لما اتجاهها يتوافق مع SMC (صفقات أقل، PF أعلى في البحث).':'فلتر SMC الصارم متوقف.');
    });
  }
  const auto=proEl('proAuto'); if(auto){
    const ap=proPrefs().auto||{on:false,mins:5};
    auto.checked=!!ap.on;
    if(ap.on){ startAuto(ap.mins||5); registerPeriodic(720); }
  }
  // Position sizing inputs: stored on the phone, never sent anywhere.
  const pp=planPrefs();
  const balEl=proEl('planBal'), riskEl=proEl('planRisk'), openEl=proEl('planOpenRisk');
  if(balEl) balEl.value=String(pp.bal);
  if(riskEl) riskEl.value=String(pp.risk);
  if(openEl) openEl.value=String(pp.openRisk);
  const driftBox=proEl('planDriftBlock'); if(driftBox) driftBox.checked=pp.driftBlock!==false;
  [balEl,riskEl,openEl].forEach(n=>{
    if(!n) return;
    n.addEventListener('change',()=>{
      const p=planPrefs();
      p.bal=Math.max(10,+balEl.value||1000); p.risk=Math.min(20,Math.max(0.1,+riskEl.value||1));
      p.openRisk=Math.min(100,Math.max(1,+((openEl&&openEl.value)||5)));
      savePlanPrefs(p); if(balEl) balEl.value=String(p.bal); if(riskEl) riskEl.value=String(p.risk);
      if(openEl) openEl.value=String(p.openRisk);
      renderPlan(); journalRender();
    });
  });
  renderPlan();
  // Opening the app is the moment to refresh an overdue copy (silent, once every few days).
  setTimeout(autoBackup,4000);
  const alarmPref=proPrefs().alarm;
  SESSION_ALARM=!(alarmPref && alarmPref.on===false);
  tickSession();
  if(SESSION_TIMER) clearInterval(SESSION_TIMER);
  SESSION_TIMER=setInterval(tickSession,20000);
  [proEl('proSymbol'),proEl('proInterval'),proEl('proModel'),proEl('proMode')].forEach(n=>{
    if(n) n.addEventListener('change',()=>{
      const prefs=proPrefs();
      prefs.symbol=proEl('proSymbol')?.value; prefs.interval=proEl('proInterval')?.value;
      prefs.model=proEl('proModel')?.value; prefs.mode=proEl('proMode')?.value||'auto'; proSavePrefs(prefs);
      localStorage.removeItem(proSignalKey(prefs.symbol||'XAUUSD',prefs.interval||'H4'));
    });
  });
  // Changing instrument/timeframe must rebuild context and re-run the gate.
  [proEl('proSymbol'),proEl('proInterval')].forEach(n=>{
    if(n) n.addEventListener('change',()=>{
      PRO_CANDLES=null; PRO_CANDLES_RAW=null; PRO_CANDLES_TF=null; GATE_CACHE={key:'',at:0,data:null}; PRO_CTX=null; PRO_SMC=null;
      try{ localStorage.removeItem(PRO_REC_KEY); }catch(e){}
      err('');   // a background AI review of the old frame must not leave its message behind
      renderRec(null);
      refreshContext();
    });
  });
  // Paint the shell at once, then fill it: the history download starts here so it
  // overlaps the live snapshot instead of waiting for it.
  renderSkeleton();
  journalRender();
  showOnboard();
  setTimeout(()=>{ journalRefresh().catch(()=>{}); },6000);
  ensureGate();
  refreshContext();
  startLiveTicker();
  renderTickLine();
  startTickLine();
  // Auto-generate a first recommendation once per session so the user sees a
  // concrete trade without having to know which button to press.
  if(!sessionStorage.getItem('autoRecDone')){
    sessionStorage.setItem('autoRecDone','1');
    setTimeout(()=>{ proRecommend().catch(()=>{}); },7000);
  }
}
proInit();
