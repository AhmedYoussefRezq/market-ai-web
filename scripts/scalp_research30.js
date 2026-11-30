const fs=require('fs'), path=require('path');
const H=require('../history.js');
const file=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/history/XAUUSD_intraday.json'),'utf8'));
const cs=H.candles(file,'M30');
console.log('M30 bars:',cs.length);
function ema(arr,p){const k=2/(p+1);let e=arr[0];const out=[e];for(let i=1;i<arr.length;i++){e=arr[i]*k+e*(1-k);out.push(e);}return out;}
function rsi(arr,p){const out=new Array(arr.length).fill(null);let g=0,l=0;for(let i=1;i<=p;i++){const d=arr[i]-arr[i-1];g+=Math.max(d,0);l+=Math.max(-d,0);}g/=p;l/=p;out[p]=l===0?100:100-100/(1+g/l);for(let i=p+1;i<arr.length;i++){const d=arr[i]-arr[i-1];g=(g*(p-1)+Math.max(d,0))/p;l=(l*(p-1)+Math.max(-d,0))/p;out[i]=l===0?100:100-100/(1+g/l);}return out;}
function atr(cs,p){const out=new Array(cs.length).fill(null);let s=0;for(let i=1;i<=p;i++)s+=Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-cs[i-1].c),Math.abs(cs[i].l-cs[i-1].c));out[p]=s/p;for(let i=p+1;i<cs.length;i++){const tr=Math.max(cs[i].h-cs[i].l,Math.abs(cs[i].h-cs[i-1].c),Math.abs(cs[i].l-cs[i-1].c));out[i]=(out[i-1]*(p-1)+tr)/p;}return out;}
const closes=cs.map(c=>c.c);
const E9=ema(closes,9), E21=ema(closes,21), R=rsi(closes,14), A=atr(cs,14);
let trades=[], inTrade=null;
for(let i=21;i<cs.length;i++){
  if(inTrade){
    const t=inTrade; const hi=cs[i].h, lo=cs[i].l;
    if(t.side==='BUY'){ if(lo<=t.sl){trades.push({r:-1});inTrade=null;continue;} if(hi>=t.tp){trades.push({r:t.rr});inTrade=null;continue;} }
    else { if(hi>=t.sl){trades.push({r:-1});inTrade=null;continue;} if(lo<=t.tp){trades.push({r:t.rr});inTrade=null;continue;} }
    if(i-t.entryBar>=8){trades.push({r:0});inTrade=null;} continue;
  }
  const up=R[i-1]<=50&&R[i]>50, dn=R[i-1]>=50&&R[i]<50;
  let side=null;
  if(up && E9[i]>E21[i]) side='BUY';
  if(dn && E9[i]<E21[i]) side='SELL';
  if(side && A[i]){
    const entry=cs[i].c, sl=side==='BUY'?entry-1.5*A[i]:entry+1.5*A[i];
    const tp=side==='BUY'?entry+3*A[i]:entry-3*A[i];
    inTrade={side,sl,tp,rr:2,entryBar:i};
  }
}
const wins=trades.filter(t=>t.r>0).length, losses=trades.filter(t=>t.r<0).length;
const netR=trades.reduce((a,t)=>a+t.r,0);
const pf=losses>0?(trades.filter(t=>t.r>0).reduce((a,t)=>a+t.r,0)/Math.abs(trades.filter(t=>t.r<0).reduce((a,t)=>a+t.r,0))):Infinity;
let eq=0,mdd=0,peak2=0;
for(const t of trades){eq+=t.r; if(eq>peak2)peak2=eq; if(peak2-eq>mdd)mdd=peak2-eq;}
console.log('Trades:',trades.length,'Wins:',wins,'Losses:',losses,'NetR:',netR.toFixed(2),'PF:',pf.toFixed(2),'WinRate:',(wins/trades.length*100).toFixed(1)+'%','MaxDD:',mdd.toFixed(2)+'R');
