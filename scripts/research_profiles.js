#!/usr/bin/env node
/* Research only: which entry/exit profile actually clears the gate on the saved
   gold history, per timeframe. Nothing here ships unless the numbers say so. */
const fs=require('fs'), path=require('path');
const { candles }=require('../history.js');
const { marketBars }=require('../session.js');
const file=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/history/XAUUSD.json'),'utf8'));

function series(cs,p){
  const n=cs.length, emaF=[], emaS=[], rsiA=new Array(n).fill(null), atrA=new Array(n).fill(null);
  let ef=cs[0].c, es=cs[0].c; const kf=2/(p.fast+1), ks=2/(p.slow+1);
  for(let i=0;i<n;i++){ if(i){ ef=cs[i].c*kf+ef*(1-kf); es=cs[i].c*ks+es*(1-ks);} emaF[i]=ef; emaS[i]=es; }
  const r=p.rsi;
  if(n>r){ let g=0,l=0; for(let i=1;i<=r;i++){const d=cs[i].c-cs[i-1].c; g+=Math.max(d,0); l+=Math.max(-d,0);} g/=r;l/=r;
    rsiA[r]=l===0?100:100-100/(1+g/l);
    for(let i=r+1;i<n;i++){const d=cs[i].c-cs[i-1].c; g=(g*(r-1)+Math.max(d,0))/r; l=(l*(r-1)+Math.max(-d,0))/r;
      rsiA[i]=l===0?100:100-100/(1+g/l);} }
  const ap=p.atr;
  if(n>ap){ const tr=i=>Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-cs[i-1].c),Math.abs(cs[i].l-cs[i-1].c));
    let s=0; for(let i=1;i<=ap;i++) s+=tr(i); atrA[ap]=s/ap;
    for(let i=ap+1;i<n;i++) atrA[i]=(atrA[i-1]*(ap-1)+tr(i))/ap; }
  return {emaF,emaS,rsiA,atrA};
}
function atrMapOf(full){ const m=new Map(); const {atrA}=series(full,{fast:20,slow:50,rsi:14,atr:14}); full.forEach((c,i)=>{ if(atrA[i]) m.set(c.t,atrA[i]); }); return m; }
function run(cs,atrMap,p){
  const s=series(cs,p), n=cs.length, trades=[]; let pos=null;
  const atrAt=i=>(atrMap&&atrMap.get(cs[i].t))||s.atrA[i];
  const cost=x=>x*0.00005;
  for(let i=p.slow+2;i<n-1;i++){
    if(pos&&i>=pos.i){ const b=cs[i], long=pos.side==='BUY';
      const hitSL=long?b.l<=pos.sl:b.h>=pos.sl, hitTP=long?b.h>=pos.tp:b.l<=pos.tp;
      let ex=null;
      if(hitSL||hitTP){ ex=hitSL?pos.sl:pos.tp; if(hitSL&&(long?b.o<pos.sl:b.o>pos.sl)) ex=b.o; }
      else { const fade=long?(s.rsiA[i-1]>=50&&s.rsiA[i]<50):(s.rsiA[i-1]<=50&&s.rsiA[i]>50);
             const flip=long?s.emaF[i]<s.emaS[i]:s.emaF[i]>s.emaS[i];
             if(fade||flip) ex=b.c; }
      if(ex!==null){ const risk=Math.abs(pos.entry-pos.sl); const r=long?(ex-pos.entry)/risk:(pos.entry-ex)/risk;
        trades.push({r,bars:i-pos.i}); pos=null; }
    }
    const atr=atrAt(i);
    if(pos||!atr||s.rsiA[i-1]===null||s.rsiA[i]===null) continue;
    const up=s.rsiA[i-1]<=50&&s.rsiA[i]>50, dn=s.rsiA[i-1]>=50&&s.rsiA[i]<50;
    const next=cs[i+1]; if(!next) break;
    if(up&&s.emaF[i]>s.emaS[i]){ const e=next.o+cost(next.o); pos={side:'BUY',i:i+1,entry:e,sl:e-p.sl*atr,tp:e+p.tp*atr}; }
    else if(dn&&s.emaF[i]<s.emaS[i]){ const e=next.o-cost(next.o); pos={side:'SELL',i:i+1,entry:e,sl:e+p.sl*atr,tp:e-p.tp*atr}; }
  }
  const w=trades.filter(t=>t.r>0), l=trades.filter(t=>t.r<=0);
  const gw=w.reduce((a,t)=>a+t.r,0), gl=Math.abs(l.reduce((a,t)=>a+t.r,0));
  let cum=0,peak=0,dd=0; trades.forEach(t=>{cum+=t.r;peak=Math.max(peak,cum);dd=Math.max(dd,peak-cum);});
  return {trades:trades.length, pf:gl?+(gw/gl).toFixed(2):(gw?99:0), win:trades.length?+(w.length/trades.length*100).toFixed(1):0,
    total_r:+cum.toFixed(1), dd:+dd.toFixed(1), avg_bars:trades.length?+(trades.reduce((a,t)=>a+t.bars,0)/trades.length).toFixed(1):0};
}
const PROFILES=[];
for(const [fast,slow] of [[20,50],[9,21],[12,26],[13,34]])
  for(const [sl,tp] of [[2,4],[1.5,3],[1.2,2.4],[1,2],[1,1.5],[2,3],[2.5,3.75]])
    PROFILES.push({name:`ema${fast}/${slow} ${sl}:${tp}`, fast, slow, rsi:14, atr:14, sl, tp});

for(const tf of ['H1','H4','D1']){
  const raw=candles(file,tf), cs=marketBars(raw), atrMap=atrMapOf(raw);
  console.log(`\n=== ${tf} · ${cs.length} session bars ===`);
  const rows=PROFILES.map(p=>Object.assign({name:p.name},run(cs,atrMap,p)));
  rows.filter(r=>r.trades>=20&&r.pf>=1.2).sort((a,b)=>b.pf-a.pf)
    .forEach(r=>console.log(`PASS ${r.name.padEnd(18)} trades ${String(r.trades).padStart(4)} · PF ${String(r.pf).padStart(5)} · win ${String(r.win).padStart(5)}% · R ${String(r.total_r).padStart(7)} · DD ${String(r.dd).padStart(5)}R · ${r.avg_bars} bars`));
  console.log('  -- best failing --');
  rows.filter(r=>!(r.trades>=20&&r.pf>=1.2)).sort((a,b)=>b.pf-a.pf).slice(0,3)
    .forEach(r=>console.log(`     ${r.name.padEnd(18)} trades ${String(r.trades).padStart(4)} · PF ${String(r.pf).padStart(5)} · ${r.avg_bars} bars`));
}
