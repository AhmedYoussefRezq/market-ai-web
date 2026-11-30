#!/usr/bin/env node
/* Research only: per-year/per-quarter stability of the swing profiles. */
const fs=require('fs'), path=require('path');
const { candles }=require('../history.js');
const { marketBars }=require('../session.js');
const file=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/history/XAUUSD.json'),'utf8'));
function series(cs,p){
  const n=cs.length, emaF=[],emaS=[],rsiA=new Array(n).fill(null),atrA=new Array(n).fill(null);
  let ef=cs[0].c,es=cs[0].c; const kf=2/(p.fast+1), ks=2/(p.slow+1);
  for(let i=0;i<n;i++){ if(i){ ef=cs[i].c*kf+ef*(1-kf); es=cs[i].c*ks+es*(1-ks);} emaF[i]=ef; emaS[i]=es; }
  let g=0,l=0; for(let i=1;i<=14;i++){const d=cs[i].c-cs[i-1].c; g+=Math.max(d,0); l+=Math.max(-d,0);} g/=14;l/=14;
  rsiA[14]=l===0?100:100-100/(1+g/l);
  for(let i=15;i<n;i++){const d=cs[i].c-cs[i-1].c; g=(g*13+Math.max(d,0))/14; l=(l*13+Math.max(-d,0))/14; rsiA[i]=l===0?100:100-100/(1+g/l);}
  const tr=i=>Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-cs[i-1].c),Math.abs(cs[i].l-cs[i-1].c));
  let s=0; for(let i=1;i<=14;i++) s+=tr(i); atrA[14]=s/14;
  for(let i=15;i<n;i++) atrA[i]=(atrA[i-1]*13+tr(i))/14;
  return {emaF,emaS,rsiA,atrA};
}
function run(tf,p){
  const raw=candles(file,tf), cs=marketBars(raw), S=series(cs,p), atrFull=new Map();
  const SR=series(raw,p); raw.forEach((c,i)=>{ if(SR.atrA[i]) atrFull.set(c.t,SR.atrA[i]); });
  const trades=[]; let pos=null;
  for(let i=p.slow+2;i<cs.length-1;i++){
    if(pos){ const b=cs[i], long=pos.side==='BUY';
      const hitSL=long?b.l<=pos.sl:b.h>=pos.sl, hitTP=long?b.h>=pos.tp:b.l<=pos.tp;
      let x_=null;
      if(hitSL||hitTP){ x_=hitSL?pos.sl:pos.tp; if(hitSL&&(long?b.o<pos.sl:b.o>pos.sl)) x_=b.o; }
      else { const fade=long?(S.rsiA[i-1]>=50&&S.rsiA[i]<50):(S.rsiA[i-1]<=50&&S.rsiA[i]>50);
             const flip=long?S.emaF[i]<S.emaS[i]:S.emaF[i]>S.emaS[i]; if(fade||flip) x_=b.c; }
      if(x_!==null){ const risk=Math.abs(pos.entry-pos.sl); const r=long?(x_-pos.entry)/risk:(pos.entry-x_)/risk;
        trades.push({r,bars:i-pos.i,t:cs[i].t}); pos=null; }
      if(pos) continue;
    }
    const A=atrFull.get(cs[i].t); if(!A) continue;
    const up=S.rsiA[i-1]<=50&&S.rsiA[i]>50, dn=S.rsiA[i-1]>=50&&S.rsiA[i]<50;
    const next=cs[i+1]; if(!next) break;
    if(up&&S.emaF[i]>S.emaS[i]){ const e=next.o+next.o*0.00005; pos={side:'BUY',i:i+1,entry:e,sl:e-p.sl*A,tp:e+p.tp*A}; }
    else if(dn&&S.emaF[i]<S.emaS[i]){ const e=next.o-next.o*0.00005; pos={side:'SELL',i:i+1,entry:e,sl:e+p.sl*A,tp:e-p.tp*A}; }
  }
  return trades;
}
function pf(tr){ const w=tr.filter(t=>t.r>0),l=tr.filter(t=>t.r<=0);
  const gw=w.reduce((a,t)=>a+t.r,0), gl=Math.abs(l.reduce((a,t)=>a+t.r,0));
  return {n:tr.length,pf:gl?+(gw/gl).toFixed(2):(gw?99:0)}; }
const CASES=[
  ['H4 20/50 2:4',   'H4',{fast:20,slow:50,sl:2,tp:4}],
  ['H4 13/34 2.5:3.75','H4',{fast:13,slow:34,sl:2.5,tp:3.75}],
  ['D1 20/50 2:4',   'D1',{fast:20,slow:50,sl:2,tp:4}],
];
for(const [name,tf,p] of CASES){
  const tr=run(tf,p), all=pf(tr);
  const byYear={}; tr.forEach(t=>{ const y=new Date(t.t*1000).getUTCFullYear(); (byYear[y]=byYear[y]||[]).push(t); });
  const years=Object.keys(byYear).map(y=>y+':'+pf(byYear[y]).pf+'/'+pf(byYear[y]).n).join(' ');
  const q=Math.floor(tr.length/4), chunks=[];
  for(let k=0;k<4;k++) chunks.push(pf(tr.slice(k*q,k===3?tr.length:(k+1)*q)).pf);
  console.log(`${name.padEnd(20)} n ${String(all.n).padStart(4)} PF ${String(all.pf).padStart(5)} | quarters ${chunks.join(' / ')} | ${years}`);
}
