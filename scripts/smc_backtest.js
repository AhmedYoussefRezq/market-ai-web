const fs=require('fs'), path=require('path');
const H=require('../history.js');
const S=require('../smc.js');

function run(tf){
  const file=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/history/'+(tf==='M15'?'XAUUSD_intraday.json':'XAUUSD.json')),'utf8'));
  const cs=H.candles(file, tf==='M15'?'M15':tf);
  console.log('\n===',tf,'bars:',cs.length,'===');
  const trades=[];
  let inT=null;
  const WIN=60;
  for(let i=WIN;i<cs.length;i++){
    if(inT){
      const t=inT, hi=cs[i].h, lo=cs[i].l;
      if(t.side==='BUY'){ if(lo<=t.sl){trades.push({r:-1});inT=null;continue;} if(hi>=t.tp){trades.push({r:t.rr});inT=null;continue;} }
      else { if(hi>=t.sl){trades.push({r:-1});inT=null;continue;} if(lo<=t.tp){trades.push({r:t.rr});inT=null;continue;} }
      if(i-t.entryBar>=20){trades.push({r:0});inT=null;} continue;
    }
    const window=cs.slice(i-WIN, i+1);
    const smc=S.analyze(window);
    if(!smc) continue;
    const price=cs[i].c, atr= (function(){ // simple ATR14 on window
      const w=window; let s=0; for(let j=1;j<=14&&j<w.length;j++) s+=Math.max(w[j].h-w[j].l,Math.abs(w[j].h-w[j-1].c),Math.abs(w[j].l-w[j-1].c)); return s/14;
    })();
    if(!atr) continue;
    // SMC-aligned setup: trend + OB + discount/premium + liquidity
    let side=null;
    if(smc.trend==='up' && smc.premiumDiscount && smc.premiumDiscount.currentZone==='discount'){
      const hasBullOB = (smc.orderBlocks||[]).some(o=>o.type==='bull'&&!o.mitigated);
      const hasBullFVG = (smc.fvg||[]).some(g=>g.type==='bull'&&!g.filled);
      if(hasBullOB||hasBullFVG) side='BUY';
    }
    if(smc.trend==='down' && smc.premiumDiscount && smc.premiumDiscount.currentZone==='premium'){
      const hasBearOB = (smc.orderBlocks||[]).some(o=>o.type==='bear'&&!o.mitigated);
      const hasBearFVG = (smc.fvg||[]).some(g=>g.type==='bear'&&!g.filled);
      if(hasBearOB||hasBearFVG) side='SELL';
    }
    if(side && cs[i].t){
      const entry=price;
      const sl=side==='BUY'?entry-2*atr:entry+2*atr;
      const tp=side==='BUY'?entry+4*atr:entry-4*atr;
      inT={side,sl,tp,rr:2,entryBar:i};
    }
  }
  const wins=trades.filter(t=>t.r>0).length, losses=trades.filter(t=>t.r<0).length;
  const netR=trades.reduce((a,t)=>a+t.r,0);
  const pf=losses>0?(trades.filter(t=>t.r>0).reduce((a,t)=>a+t.r,0)/Math.abs(trades.filter(t=>t.r<0).reduce((a,t)=>a+t.r,0))):Infinity;
  let eq=0,mdd=0,peak2=0;
  for(const t of trades){eq+=t.r; if(eq>peak2)peak2=eq; if(peak2-eq>mdd)mdd=peak2-eq;}
  console.log('Trades:',trades.length,'Wins:',wins,'Losses:',losses,'NetR:',netR.toFixed(2),'PF:',isFinite(pf)?pf.toFixed(2):'Inf','WinRate:',(wins/trades.length*100).toFixed(1)+'%','MaxDD:',mdd.toFixed(2)+'R');
}

run('M15');
run('H4');
