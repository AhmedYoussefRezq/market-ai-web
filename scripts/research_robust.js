#!/usr/bin/env node
/* Research only: is the H1 intraday variant stable across periods, or one lucky run? */
const fs=require('fs'), path=require('path');
const { candles }=require('../history.js');
const { marketBars }=require('../session.js');
const file=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/history/XAUUSD.json'),'utf8'));
function series(cs){
  const n=cs.length, emaF=[],emaS=[],rsiA=new Array(n).fill(null),atrA=new Array(n).fill(null);
  let ef=cs[0].c,es=cs[0].c;
  for(let i=0;i<n;i++){ if(i){ ef=cs[i].c*2/21+ef*19/21; es=cs[i].c*2/51+es*49/51;} emaF[i]=ef; emaS[i]=es; }
  let g=0,l=0; for(let i=1;i<=14;i++){const d=cs[i].c-cs[i-1].c; g+=Math.max(d,0); l+=Math.max(-d,0);} g/=14;l/=14;
  rsiA[14]=l===0?100:100-100/(1+g/l);
  for(let i=15;i<n;i++){const d=cs[i].c-cs[i-1].c; g=(g*13+Math.max(d,0))/14; l=(l*13+Math.max(-d,0))/14; rsiA[i]=l===0?100:100-100/(1+g/l);}
  const tr=i=>Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-cs[i-1].c),Math.abs(cs[i].l-cs[i-1].c));
  let s=0; for(let i=1;i<=14;i++) s+=tr(i); atrA[14]=s/14;
  for(let i=15;i<n;i++) atrA[i]=(atrA[i-1]*13+tr(i))/14;
  return {emaF,emaS,rsiA,atrA};
}
function trendAt(tf){
  const bars=marketBars(candles(file,tf)), s=series(bars), step={H4:14400,D1:86400}[tf];
  return t=>{ let lo=0,hi=bars.length-1,idx=-1;
    while(lo<=hi){ const m=(lo+hi)>>1; if(bars[m].t+step<=t){idx=m;lo=m+1;} else hi=m-1; }
    if(idx<1) return 0; return s.emaF[idx]>s.emaS[idx]?1:(s.emaF[idx]<s.emaS[idx]?-1:0); };
}
const rawH1=candles(file,'H1'), cs=marketBars(rawH1), S=series(cs), atrFull=new Map();
const Sraw=series(rawH1); rawH1.forEach((c,i)=>{ if(Sraw.atrA[i]) atrFull.set(c.t,Sraw.atrA[i]); });
const tH4=trendAt('H4'), tD1=trendAt('D1');
const hourOf=t=>new Date(t*1000).getUTCHours();
function run(sl,tp,lo,hi,needH4,needD1){
  const trades=[]; let pos=null;
  for(let i=52;i<cs.length-1;i++){
    if(pos){ const b=cs[i], long=pos.side==='BUY';
      const hitSL=long?b.l<=pos.sl:b.h>=pos.sl, hitTP=long?b.h>=pos.tp:b.l<=pos.tp;
      let x_=null;
      if(hitSL||hitTP){ x_=hitSL?pos.sl:pos.tp; if(hitSL&&(long?b.o<pos.sl:b.o>pos.sl)) x_=b.o; }
      else { const flip=long?S.emaF[i]<S.emaS[i]:S.emaF[i]>S.emaS[i]; if(flip) x_=b.c; }
      if(x_!==null){ const risk=Math.abs(pos.entry-pos.sl); const r=long?(x_-pos.entry)/risk:(pos.entry-x_)/risk;
        trades.push({r,bars:i-pos.i,t:cs[i].t}); pos=null; }
      if(pos) continue;
    }
    const A=atrFull.get(cs[i].t); if(!A) continue;
    if(hourOf(cs[i].t)<lo||hourOf(cs[i].t)>=hi) continue;
    const up=S.rsiA[i-1]<=50&&S.rsiA[i]>50, dn=S.rsiA[i-1]>=50&&S.rsiA[i]<50;
    let d=0; if(up&&S.emaF[i]>S.emaS[i]) d=1; else if(dn&&S.emaF[i]<S.emaS[i]) d=-1;
    if(!d) continue;
    if(needH4&&tH4(cs[i].t)!==d) continue;
    if(needD1&&tD1(cs[i].t)!==d) continue;
    const next=cs[i+1]; if(!next) break; const e=next.o+d*next.o*0.00005;
    pos=d===1?{side:'BUY',i:i+1,entry:e,sl:e-sl*A,tp:e+tp*A}:{side:'SELL',i:i+1,entry:e,sl:e+sl*A,tp:e-tp*A};
  }
  return trades;
}
function pf(tr){ const w=tr.filter(t=>t.r>0),l=tr.filter(t=>t.r<=0);
  const gw=w.reduce((a,t)=>a+t.r,0), gl=Math.abs(l.reduce((a,t)=>a+t.r,0));
  return {n:tr.length,pf:gl?+(gw/gl).toFixed(2):(gw?99:0),r:+tr.reduce((a,t)=>a+t.r,0).toFixed(1)}; }
const VARIANTS=[
  ['2.5:3.75 lon-ny h4+d1',2.5,3.75,12,21,true,true],
  ['2.5:3.75 lon-ny h4',2.5,3.75,12,21,true,false],
  ['2.5:3.75 all h4+d1',2.5,3.75,0,24,true,true],
  ['2:4 lon-ny h4+d1',2,4,12,21,true,true],
  ['2.5:3.75 lon-ny none',2.5,3.75,12,21,false,false],
];
for(const [name,sl,tp,lo,hi,h4,d1] of VARIANTS){
  const tr=run(sl,tp,lo,hi,h4,d1);
  const all=pf(tr);
  // yearly
  const byYear={}; tr.forEach(t=>{ const y=new Date(t.t*1000).getUTCFullYear(); (byYear[y]=byYear[y]||[]).push(t); });
  const years=Object.keys(byYear).map(y=>y+':'+pf(byYear[y]).pf+'/'+pf(byYear[y]).n).join(' ');
  // 4 equal chunks by trade index
  const q=Math.floor(tr.length/4), chunks=[];
  for(let k=0;k<4;k++) chunks.push(pf(tr.slice(k*q,k===3?tr.length:(k+1)*q)).pf);
  console.log(`${name.padEnd(24)} n ${String(all.n).padStart(4)} PF ${String(all.pf).padStart(5)} R ${String(all.r).padStart(7)} | quarters ${chunks.join(' / ')} | years ${years}`);
}
