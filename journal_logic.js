/* Pure journal logic — no DOM, no storage.
   pro.js calls it in the browser; scripts/verify_journal.js calls it from node, so the
   measurement the app is judged by can be tested instead of trusted. */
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

  return {aiLevelSource, costR, netStatus, group, judgeStep};
});
