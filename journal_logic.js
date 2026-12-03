/* Pure logic — no DOM, no storage.
   pro.js calls it in the browser; scripts/verify_journal.js calls it from node, so the
   measurement the app is judged by (and the risk veto that guards it) can be tested
   instead of trusted. */
(function(root, factory){
  if(typeof module==='object' && module.exports) module.exports=factory();
  else root.JL=factory();
})(typeof self!=='undefined'?self:this, function(){
  'use strict';

  // Where the levels a trade was executed on actually came from.
  function aiLevelSource(draft, final){
    if(!draft || !final) return 'rules';
    if(final===draft || final.entry==null) return 'rules';
    if(draft.entry==null) return 'ai_adjust';
    const near=(a,b)=>Math.abs(+a-+b)<0.005;
    const kept = final.side===draft.side && near(final.entry,draft.entry)
      && near(final.stop,draft.stop) && near(final.tp,draft.tp);
    return kept ? 'ai_accept' : 'ai_adjust';
  }

  // One round turn: spread on every ounce of the position plus a flat commission, in R.
  // Capped at 1R so a bad setting can never invert a whole record.
  function costR(it, cfg){
    const c=cfg||{}, oz=Math.abs(+it.lots||0)*100, risk=+it.riskAt||0;
    const spread=+c.spread||0, commission=+c.commission||0;
    if(!risk || !(spread||commission)) return 0;
    return Math.min(1, +((spread*oz+commission)/risk).toFixed(3));
  }

  // Money terms, which is not always the same as the price outcome.
  function netStatus(it, cfg){
    if(it.r==null) return {r:null,status:it.status};
    const r=+it.r-costR(it,cfg);
    return {r:+r.toFixed(3), status:(r===0)?it.status:(r>0?'win':'loss')};
  }

  // PF, win rate and net R for a group of closed trades, after costs.
  function group(list, cfg){
    const items=list||[], vals=items.map(i=>netStatus(i,cfg).r);
    const w=vals.filter(v=>v!=null&&v>0).length;
    const gw=vals.filter(v=>v!=null&&v>0).reduce((a,v)=>a+v,0);
    const gl=Math.abs(vals.filter(v=>v!=null&&v<0).reduce((a,v)=>a+v,0));
    return {n:items.length,wins:w,rate:items.length?Math.round(w/items.length*100):0,
      pf:gl?+(gw/gl).toFixed(2):(gw>0?Infinity:0),
      net:+vals.reduce((a,v)=>a+(v||0),0).toFixed(3)};
  }

  // Position sizing and the risk verdict. The rules draft and the AI's answer both call
  // this, so "the smallest lot risks more than the plan" is one calculation, not two.
  function riskPlan(dist, prefs, opts){
    const o=opts||{}, minLot=o.minLot||0.01, oz=o.ozPerLot||100;
    const bal=+((prefs||{}).bal)||0, rp=+((prefs||{}).risk)||0;
    const d=Math.abs(+dist||0), money=bal*rp/100;
    const raw=(d>0)?money/(d*oz):0;
    const lots=Math.max(minLot, Math.floor(raw*100)/100);
    const riskAt=d>0?+(d*lots*oz).toFixed(2):0;
    const wantPct=+rp.toFixed(2);
    const riskPct=bal>0?+(riskAt/bal*100).toFixed(2):0;
    const needBal=rp>0?+(riskAt/(rp/100)).toFixed(2):0;
    return {bal:bal,lots:lots,riskAt:riskAt,riskPct:riskPct,wantPct:wantPct,needBal:needBal,
      overRisk:bal>0&&rp>0&&riskPct>wantPct+0.02};
  }

  // The gate judges the backtest; the journal records what actually happened. When the last
  // N closed trades on a frame fall far behind the gate that approved it, say so.
  function frameDrift(items, tf, cfg, opts){
    const o=opts||{}, win=o.window||20, minN=o.minTrades||10;
    const closed=(items||[]).filter(i=>i.tf===tf && i.r!=null && i.status!=='expired')
      .sort((a,b)=>((+b.closedAt||+b.at||0)-(+a.closedAt||+a.at||0)));
    const part=closed.slice(0,win);
    if(!part.length) return null;
    const g=group(part,cfg);
    const gates=part.map(i=>+i.gatePf).filter(v=>isFinite(v)&&v>0);
    const gatePf=gates.length?+(gates.reduce((a,v)=>a+v,0)/gates.length).toFixed(2):null;
    const pf=isFinite(g.pf)?+g.pf.toFixed(2):g.pf;
    const ratio=(gatePf&&isFinite(pf))?+(pf/gatePf).toFixed(2):null;
    const level=(!gatePf||g.n<minN)?'sample':(ratio<0.7?'warn':(ratio<0.9?'watch':'ok'));
    return {tf:tf,n:g.n,wins:g.wins,rate:g.rate,pf:pf,gatePf:gatePf,ratio:ratio,level:level,
      window:win,minTrades:minN};
  }

  // The verdict the app acts on: a frame far behind its gate must not produce trades while
  // the user keeps that guard on.
  function driftBlocks(drift, on){ return !!on && !!drift && drift.level==='warn'; }

  // A skipped frame is only honest if the card says which one and why.
  function driftSkipNote(skipped){
    const list=(skipped||[]).filter(function(s){ return s && s.tf; });
    if(!list.length) return '';
    return list.map(function(s){
      const has=isFinite(+s.pf)&&isFinite(+s.gatePf);
      return s.tf+(has?(' (PF '+(+s.pf).toFixed(2)+' مقابل بوابة '+(+s.gatePf).toFixed(2)+')'):'');
    }).join(' · ');
  }

  function driftSkipRow(skipped){
    const note=driftSkipNote(skipped);
    return note?{label:'فريم متخطّى', text:note+' — أداؤه الحقيقي أقل من بوابته'}:null;
  }

  function driftByFrame(items, cfg, opts){
    const tfs=[...new Set((items||[]).map(i=>i.tf))].filter(Boolean);
    return tfs.map(tf=>frameDrift(items,tf,cfg,opts)).filter(Boolean);
  }

  // How much of the account is already at risk in trades that are still live.
  function openRisk(items){
    return (items||[]).reduce(function(a,i){
      if(i.status!=='open'&&i.status!=='pending') return a;
      const p=+i.riskPct||0;
      return a + (p>0?p:0);
    },0);
  }

  // Adding one more trade must not push the account past its open-risk cap.
  function riskCapHit(items, newPct, cap){
    const c=+cap; if(!(c>0)) return null;
    const open=+openRisk(items).toFixed(2), add=+((+newPct)||0).toFixed(2);
    if(open+add<=c+1e-9) return null;
    return {open:open,add:add,cap:c,total:+(open+add).toFixed(2)};
  }

  // A setup the plan cannot afford must never be executed.
  function riskBlocked(t){ return !!(t && t.entry!=null && t.overRisk); }

  // Take the best setup that fits the risk plan; when none fits, return the best one anyway
  // so the card can say why nothing was tradeable.
  function chooseTrade(ranked, fits){
    const list=ranked||[], ok=fits||function(d){ return !riskBlocked(d); };
    return list.filter(d=>d.entry!=null&&ok(d))[0] || list.filter(ok)[0] || list[0] || null;
  }

  // Judge one stored trade against the bars that closed after it was written.
  function judgeStep(it, bars, expire){
    expire=expire||{};
    if(!bars||!bars.length) return false;
    const bf=(isFinite(it.bf)&&it.bf>0)?it.bf:1;
    let changed=false, seen=0;
    for(const b of bars){
      if(!b || !(b.t>(it.lastBarT||it.barT))) continue;
      seen++;
      const hi=b.h*bf, lo=b.l*bf;
      if(!it.entered){
        const touch=(it.side==='BUY')?hi>=it.entry:lo<=it.entry;
        if(!touch){ it.lastBarT=b.t; changed=true; continue; }
        it.entered=true; it.status='open'; it.enteredAt=b.t;
      }
      // Stop first: one bar that hits both is a loss, not a win.
      const stopHit=(it.side==='BUY')?lo<=it.stop:hi>=it.stop;
      const tpHit=(it.side==='BUY')?hi>=it.tp:lo<=it.tp;
      if(stopHit){ it.status='loss'; it.r=-1; it.pnl=-(it.riskAt||0); it.closedAt=b.t; changed=true; break; }
      if(tpHit){ it.status='win'; it.r=+(it.rr||2); it.pnl=(it.rr||2)*(it.riskAt||0); it.closedAt=b.t; changed=true; break; }
      it.lastBarT=b.t; changed=true;
    }
    if(!it.entered && it.status==='pending' && seen>=(expire[it.tf]||24)){
      it.status='expired'; it.r=0; it.closedAt=it.lastBarT||it.barT; changed=true;
    }
    return changed;
  }

  return {aiLevelSource, costR, netStatus, group, judgeStep, riskPlan, riskBlocked, chooseTrade,
    openRisk, riskCapHit, frameDrift, driftByFrame, driftBlocks, driftSkipNote, driftSkipRow};
});
