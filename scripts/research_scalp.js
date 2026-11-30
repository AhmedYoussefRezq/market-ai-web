#!/usr/bin/env node
/* Research only: can any intraday family clear PF 1.2 / 20 trades on the saved H1
   gold history? Exit styles: bracket (sl/tp x ATR), time stop, RSI exit. */
const fs=require('fs'), path=require('path');
const { candles }=require('../history.js');
const { marketBars }=require('../session.js');
const file=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/history/XAUUSD.json'),'utf8'));

function series(cs){
  const n=cs.length, ema=new Map(), rsiA=new Array(n).fill(null), atrA=new Array(n).fill(null);
  const emaAt=(p)=>{ let a=new Array(n), e=cs[0].c, k=2/(p+1);
    for(let i=0;i<n;i++){ if(i) e=cs[i].c*k+e*(1-k); a[i]=e; } return a; };
  for(const p of [9,21,20,50,100,200]) ema.set(p,emaAt(p));
  const r=14;
  let g=0,l=0; for(let i=1;i<=r;i++){const d=cs[i].c-cs[i-1].c; g+=Math.max(d,0); l+=Math.max(-d,0);} g/=r;l/=r;
  rsiA[r]=l===0?100:100-100/(1+g/l);
  for(let i=r+1;i<n;i++){const d=cs[i].c-cs[i-1].c; g=(g*(r-1)+Math.max(d,0))/r; l=(l*(r-1)+Math.max(-d,0))/r; rsiA[i]=l===0?100:100-100/(1+g/l);}
  const ap=14; const tr=i=>Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-cs[i-1].c),Math.abs(cs[i].l-cs[i-1].c));
  let s=0; for(let i=1;i<=ap;i++) s+=tr(i); atrA[ap]=s/ap;
  for(let i=ap+1;i<n;i++) atrA[i]=(atrA[i-1]*(ap-1)+tr(i))/ap;
  return {ema,rsiA,atrA};
}
const S=series(candles(file,'H1')), cs=marketBars(candles(file,'H1'));
const raw=candles(file,'H1'); const atrFull=new Map();
const Sraw=series(raw); raw.forEach((c,i)=>{ if(Sraw.atrA[i]) atrFull.set(c.t,Sraw.atrA[i]); });
const ema=S.ema, rsiA=S.rsiA;
const hourOf=t=>new Date(t*1000).getUTCHours();

/* each setup: (i)=>+1/-1/0, reading closed bar i */
const SETUPS={
  rsi50: i=>{ const up=rsiA[i-1]<=50&&rsiA[i]>50, dn=rsiA[i-1]>=50&&rsiA[i]<50;
    if(up&&ema.get(20)[i]>ema.get(50)[i]) return 1;
    if(dn&&ema.get(20)[i]<ema.get(50)[i]) return -1; return 0; },
  mr30_200: i=>{ if(i<201) return 0; // RSI comes back out of oversold/overbought against EMA200
    const up=rsiA[i-1]<=30&&rsiA[i]>30, dn=rsiA[i-1]>=70&&rsiA[i]<70;
    if(up&&cs[i].c>ema.get(200)[i]) return 1;
    if(dn&&cs[i].c<ema.get(200)[i]) return -1; return 0; },
  pull40_200: i=>{ if(i<201) return 0; // buy a dip in an uptrend, sell a rally in a downtrend
    if(ema.get(50)[i]>ema.get(200)[i]&&rsiA[i-1]<40&&rsiA[i]>=40&&rsiA[i]<55) return 1;
    if(ema.get(50)[i]<ema.get(200)[i]&&rsiA[i-1]>60&&rsiA[i]<=60&&rsiA[i]>45) return -1; return 0; },
  brk20: i=>{ if(i<21) return 0; let hi=-Infinity,lo=Infinity;
    for(let k=i-20;k<i;k++){hi=Math.max(hi,cs[k].h);lo=Math.min(lo,cs[k].l);}
    if(cs[i].c>hi&&ema.get(20)[i]>ema.get(50)[i]) return 1;
    if(cs[i].c<lo&&ema.get(20)[i]<ema.get(50)[i]) return -1; return 0; },
  mom9_21: i=>{ const up=ema.get(9)[i-1]<=ema.get(21)[i-1]&&ema.get(9)[i]>ema.get(21)[i];
    const dn=ema.get(9)[i-1]>=ema.get(21)[i-1]&&ema.get(9)[i]<ema.get(21)[i];
    if(up&&cs[i].c>ema.get(50)[i]) return 1; if(dn&&cs[i].c<ema.get(50)[i]) return -1; return 0; },
  mr30_nofilter: i=>{ const up=rsiA[i-1]<=30&&rsiA[i]>30, dn=rsiA[i-1]>=70&&rsiA[i]<70;
    return up?1:(dn?-1:0); },
};
const EXITS=[{name:'2:4',sl:2,tp:4},{name:'1.5:3',sl:1.5,tp:3},{name:'1:2',sl:1,tp:2},
  {name:'1:1.5',sl:1,tp:1.5},{name:'time8',sl:1.5,tp:3,time:8},{name:'time16',sl:1.5,tp:3,time:16},
  {name:'rsiExit',sl:1.5,tp:3,rsiExit:true}];
const WINDOWS=[{name:'all',lo:0,hi:24},{name:'lon-ny',lo:12,hi:21},{name:'ny',lo:13,hi:21}];

function run(pick,ex,win){
  const trades=[]; let pos=null;
  for(let i=52;i<cs.length-1;i++){
    if(pos){
      const b=cs[i], long=pos.side==='BUY';
      const hitSL=long?b.l<=pos.sl:b.h>=pos.sl, hitTP=long?b.h>=pos.tp:b.l<=pos.tp;
      let ex_=null;
      if(hitSL||hitTP){ ex_=hitSL?pos.sl:pos.tp; if(hitSL&&(long?b.o<pos.sl:b.o>pos.sl)) ex_=b.o; }
      else if(ex.time && i-pos.i>=ex.time) ex_=b.c;
      else if(ex.rsiExit && (long?rsiA[i]>=55:rsiA[i]<=45)) ex_=b.c;
      else { const flip=long?ema.get(20)[i]<ema.get(50)[i]:ema.get(20)[i]>ema.get(50)[i]; if(flip) ex_=b.c; }
      if(ex_!==null){ const risk=Math.abs(pos.entry-pos.sl); const r=long?(ex_-pos.entry)/risk:(pos.entry-ex_)/risk;
        trades.push({r,bars:i-pos.i}); pos=null; }
      if(pos) continue;
    }
    const A=atrFull.get(cs[i].t); if(!A) continue;
    if(hourOf(cs[i].t)<win.lo||hourOf(cs[i].t)>=win.hi) continue;
    const d=pick(i); if(!d) continue;
    const next=cs[i+1]; if(!next) break; const e=next.o+d*next.o*0.00005;
    pos=d===1?{side:'BUY',i:i+1,entry:e,sl:e-ex.sl*A,tp:e+ex.tp*A}:{side:'SELL',i:i+1,entry:e,sl:e+ex.sl*A,tp:e-ex.tp*A};
  }
  const w=trades.filter(t=>t.r>0), l=trades.filter(t=>t.r<=0);
  const gw=w.reduce((a,t)=>a+t.r,0), gl=Math.abs(l.reduce((a,t)=>a+t.r,0));
  let cum=0,peak=0,dd=0; trades.forEach(t=>{cum+=t.r;peak=Math.max(peak,cum);dd=Math.max(dd,peak-cum);});
  return {trades:trades.length, pf:gl?+(gw/gl).toFixed(2):(gw?99:0), win:trades.length?+(w.length/trades.length*100).toFixed(1):0,
    total_r:+cum.toFixed(1), dd:+dd.toFixed(1), avg_bars:trades.length?+(trades.reduce((a,t)=>a+t.bars,0)/trades.length).toFixed(1):0};
}
const rows=[];
for(const [sn,pick] of Object.entries(SETUPS)) for(const ex of EXITS) for(const win of WINDOWS){
  const r=run(pick,ex,win);
  rows.push(Object.assign({name:`${sn} ${ex.name} ${win.name}`},r));
}
const pass=rows.filter(r=>r.trades>=20&&r.pf>=1.2).sort((a,b)=>b.pf-a.pf);
console.log(`H1 session bars ${cs.length} · setups ${rows.length} · passing ${pass.length}`);
pass.forEach(r=>console.log(`PASS ${r.name.padEnd(28)} trades ${String(r.trades).padStart(4)} · PF ${String(r.pf).padStart(5)} · win ${String(r.win).padStart(5)}% · R ${String(r.total_r).padStart(7)} · DD ${String(r.dd).padStart(5)}R · ${r.avg_bars} bars`));
console.log('-- best failing --');
rows.filter(r=>!(r.trades>=20&&r.pf>=1.2)).sort((a,b)=>b.pf-a.pf).slice(0,6)
  .forEach(r=>console.log(`     ${r.name.padEnd(28)} trades ${String(r.trades).padStart(4)} · PF ${String(r.pf).padStart(5)} · ${r.avg_bars} bars`));
