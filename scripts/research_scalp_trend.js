#!/usr/bin/env node
/* Research only: an H1 entry that must agree with the higher timeframe (H4 and/or D1)
   EMA20/50 trend. Exits stay the shipped bracket, so only the filter is new. */
const fs=require('fs'), path=require('path');
const { candles }=require('../history.js');
const { marketBars }=require('../session.js');
const file=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/history/XAUUSD.json'),'utf8'));

function series(cs){
  const n=cs.length, emaF=[],emaS=[],rsiA=new Array(n).fill(null),atrA=new Array(n).fill(null);
  let ef=cs[0].c,es=cs[0].c; const kf=2/21, ks=2/51;
  for(let i=0;i<n;i++){ if(i){ ef=cs[i].c*kf+ef*(1-kf); es=cs[i].c*ks+es*(1-ks);} emaF[i]=ef; emaS[i]=es; }
  let g=0,l=0; for(let i=1;i<=14;i++){const d=cs[i].c-cs[i-1].c; g+=Math.max(d,0); l+=Math.max(-d,0);} g/=14;l/=14;
  rsiA[14]=l===0?100:100-100/(1+g/l);
  for(let i=15;i<n;i++){const d=cs[i].c-cs[i-1].c; g=(g*13+Math.max(d,0))/14; l=(l*13+Math.max(-d,0))/14; rsiA[i]=l===0?100:100-100/(1+g/l);}
  const tr=i=>Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-cs[i-1].c),Math.abs(cs[i].l-cs[i-1].c));
  let s=0; for(let i=1;i<=14;i++) s+=tr(i); atrA[14]=s/14;
  for(let i=15;i<n;i++) atrA[i]=(atrA[i-1]*13+tr(i))/14;
  return {emaF,emaS,rsiA,atrA};
}
/* higher-timeframe trend as of time t: the last H4/D1 bar that had closed (t-1 bar offset) */
function trendAt(tf){
  const raw=candles(file,tf), bars=marketBars(raw), s=series(bars), step={H4:14400,D1:86400}[tf];
  return function(t){
    // find last bar with bar.t + step <= t  (fully closed before this H1 bar)
    let lo=0,hi=bars.length-1,idx=-1;
    while(lo<=hi){ const m=(lo+hi)>>1; if(bars[m].t+step<=t){ idx=m; lo=m+1; } else hi=m-1; }
    if(idx<1) return 0;
    return s.emaF[idx]>s.emaS[idx]?1:s.emaF[idx]<s.emaS[idx]?-1:0;
  };
}
const rawH1=candles(file,'H1'), cs=marketBars(rawH1), S=series(cs), atrFull=new Map();
const Sraw=series(rawH1); rawH1.forEach((c,i)=>{ if(Sraw.atrA[i]) atrFull.set(c.t,Sraw.atrA[i]); });
const tH4=trendAt('H4'), tD1=trendAt('D1');
const hourOf=t=>new Date(t*1000).getUTCHours();

function run(ex,win,filters){
  const trades=[]; let pos=null;
  for(let i=52;i<cs.length-1;i++){
    if(pos){
      const b=cs[i], long=pos.side==='BUY';
      const hitSL=long?b.l<=pos.sl:b.h>=pos.sl, hitTP=long?b.h>=pos.tp:b.l<=pos.tp;
      let x_=null;
      if(hitSL||hitTP){ x_=hitSL?pos.sl:pos.tp; if(hitSL&&(long?b.o<pos.sl:b.o>pos.sl)) x_=b.o; }
      else { const flip=long?S.emaF[i]<S.emaS[i]:S.emaF[i]>S.emaS[i]; if(flip) x_=b.c; }
      if(x_!==null){ const risk=Math.abs(pos.entry-pos.sl); const r=long?(x_-pos.entry)/risk:(pos.entry-x_)/risk;
        trades.push({r,bars:i-pos.i}); pos=null; }
      if(pos) continue;
    }
    const A=atrFull.get(cs[i].t); if(!A) continue;
    if(hourOf(cs[i].t)<win.lo||hourOf(cs[i].t)>=win.hi) continue;
    const up=S.rsiA[i-1]<=50&&S.rsiA[i]>50, dn=S.rsiA[i-1]>=50&&S.rsiA[i]<50;
    let d=0;
    if(up&&S.emaF[i]>S.emaS[i]) d=1; else if(dn&&S.emaF[i]<S.emaS[i]) d=-1;
    if(!d) continue;
    for(const f of filters) if(f(cs[i].t)!==d){ d=0; break; }
    if(!d) continue;
    const next=cs[i+1]; if(!next) break; const e=next.o+d*next.o*0.00005;
    pos=d===1?{side:'BUY',i:i+1,entry:e,sl:e-ex.sl*A,tp:e+ex.tp*A}:{side:'SELL',i:i+1,entry:e,sl:e+ex.sl*A,tp:e-ex.tp*A};
  }
  const w=trades.filter(t=>t.r>0), l=trades.filter(t=>t.r<=0);
  const gw=w.reduce((a,t)=>a+t.r,0), gl=Math.abs(l.reduce((a,t)=>a+t.r,0));
  let cum=0,peak=0,dd=0; trades.forEach(t=>{cum+=t.r;peak=Math.max(peak,cum);dd=Math.max(dd,peak-cum);});
  return {trades:trades.length, pf:gl?+(gw/gl).toFixed(2):(gw?99:0), win:trades.length?+(w.length/trades.length*100).toFixed(1):0,
    total_r:+cum.toFixed(1), dd:+dd.toFixed(1), avg_bars:trades.length?+(trades.reduce((a,t)=>a+t.bars,0)/trades.length).toFixed(1):0};
}
const EXITS=[{name:'2:4',sl:2,tp:4},{name:'1.5:3',sl:1.5,tp:3},{name:'2.5:3.75',sl:2.5,tp:3.75},{name:'1:2',sl:1,tp:2}];
const WINDOWS=[{name:'all',lo:0,hi:24},{name:'lon-ny',lo:12,hi:21}];
const FILTERS=[['none',[]],['h4',[tH4]],['d1',[tD1]],['h4+d1',[tH4,tD1]]];
const rows=[];
for(const ex of EXITS) for(const win of WINDOWS) for(const [fn,filters] of FILTERS)
  rows.push(Object.assign({name:`${ex.name} ${win.name} ${fn}`},run(ex,win,filters)));
console.log(`H1 bars ${cs.length}`);
rows.filter(r=>r.trades>=20&&r.pf>=1.2).sort((a,b)=>b.pf-a.pf)
  .forEach(r=>console.log(`PASS ${r.name.padEnd(22)} trades ${String(r.trades).padStart(4)} · PF ${String(r.pf).padStart(5)} · win ${String(r.win).padStart(5)}% · R ${String(r.total_r).padStart(7)} · DD ${String(r.dd).padStart(5)}R · ${r.avg_bars} bars`));
console.log('-- best failing --');
rows.filter(r=>!(r.trades>=20&&r.pf>=1.2)).sort((a,b)=>b.pf-a.pf).slice(0,5)
  .forEach(r=>console.log(`     ${r.name.padEnd(22)} trades ${String(r.trades).padStart(4)} · PF ${String(r.pf).padStart(5)} · ${r.avg_bars} bars`));
