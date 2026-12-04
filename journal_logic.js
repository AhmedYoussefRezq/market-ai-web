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

  // One round turn in R: the spread rides on the stop distance and the commission on the
  // money risked. Capped at 1R so a bad setting can never invert a whole record. A live
  // trade and a backtest trade are priced by this one function, from the inputs each has.
  function costInR(cfg, spec){
    const c=cfg||{}, s=spec||{}, spread=+c.spread||0, commission=+c.commission||0;
    if(!(spread||commission)) return 0;
    const dist=+s.dist||0, riskUsd=+s.riskUsd||0;
    const cost=(dist>0?spread/dist:0)+(riskUsd>0?commission/riskUsd:0);
    return cost?Math.min(1, +cost.toFixed(3)):0;
  }

  // The price distance a stop actually risks. The money at risk is what the app really put
  // on the table (it sized the trade), so it wins when it is known; the entry/stop prices
  // are the fallback for a row that has no size. Both give the same number for a trade the
  // app produced.
  function stopDistance(it){
    const oz=Math.abs(+it.lots||0)*100, risk=+it.riskAt||0;
    if(oz>0&&risk>0) return +(risk/oz).toFixed(6);
    const d=Math.abs((+it.entry||0)-(+it.stop||0));
    return d>0?+d.toFixed(6):0;
  }

  function costR(it, cfg){
    return costInR(cfg,{dist:stopDistance(it), riskUsd:+it.riskAt||0});
  }

  // Money terms, which is not always the same as the price outcome.
  function netStatus(it, cfg){
    if(it.r==null) return {r:null,status:it.status};
    const r=+it.r-costR(it,cfg);
    return {r:+r.toFixed(3), status:(r===0)?it.status:(r>0?'win':'loss')};
  }

  // Wins, win rate, profit factor and net R from a list of R values. One definition, so
  // the record, the confidence bands and the netted backtest cannot drift apart on what
  // "PF" means.
  function pfOf(vals){
    const list=vals||[], n=list.length;
    let wins=0, gw=0, gl=0, net=0;
    list.forEach(function(v){
      const r=(v==null?0:+v);
      net+=r;
      if(r>0){ wins++; gw+=r; } else if(r<0){ gl-=r; }
    });
    return {n:n, wins:wins, rate:n?Math.round(wins/n*100):0,
      pf:gl?+(gw/gl).toFixed(2):(gw>0?Infinity:0), net:+net.toFixed(3)};
  }

  // PF, win rate and net R for a group of closed trades, after costs.
  function group(list, cfg){
    return pfOf((list||[]).map(i=>netStatus(i,cfg).r));
  }

  // The live proof behind a recommendation: how many closed trades the site has, how the
  // real performance compares to the gate average, and what the remaining samples mean for
  // the verdict. Same basis as the journal headline and the confidence bands, so the card,
  // the journal and the tests all read the same numbers.
  function proofProgress(items, opts){
    const o=opts||{}, target=+o.target||30, cost=o.cost||{spread:0,commission:0};
    const done=(items||[]).filter(function(i){ return i && i.r!=null && i.status!=='expired'; });
    const n=done.length;
    const info=n?group(done,cost):null;
    const pf=info?info.pf:null, net=info?info.net:null, wins=info?info.wins:0, rate=info?info.rate:0;
    const gatePfs=done.map(function(i){ return +i.gatePf; }).filter(function(v){ return isFinite(v)&&v>0; });
    const gateAvg=gatePfs.length?gatePfs.reduce(function(a,v){ return a+v; },0)/gatePfs.length:null;
    const enough=n>=target;
    let level='sample', note='';
    if(n===0){
      level='sample';
      note='السجل لسا فاضي — الحكم اللي فات هو على الباكتيست، والحقيقي بقى بانتظر صفقات.';
    } else if(!enough){
      level='sample';
      note='العينة لسه صغيرة — '+(target-n)+' صفقة لازم تتقفل قبل الحكم. الاقتراح الحالي بيحسب على الباكتيست، مش على السجل الحقيقي.';
    } else if(pf==null || !(+pf>0)){
      level='fail';
      note='الأداء الحقيقي بقى سال — الـPF الحقيقي بعد التكاليف '+(pf==null?'—':(+pf).toFixed(2))+', والبوابة مالتزمت بها.';
    } else if(gateAvg==null){
      level='ok';
      note='السجل وصل للحد — الـPF الحقيقي بعد التكاليف '+(+pf).toFixed(2)+'، ومن غير متوسط بوابة مسجل بزود.';
    } else if(+(pf)>=gateAvg){
      level='ok';
      note='السجل وصل للحد — الـPF الحقيقي بعد التكاليف '+(+pf).toFixed(2)+' فوق متوسط البوابة '+(+gateAvg).toFixed(2)+'R.';
    } else {
      level='watch';
      note='السجل وصل للحد — الـPF الحقيقي بعد التكاليف '+(+pf).toFixed(2)+' أقل من متوسط البوابة '+(+gateAvg).toFixed(2)+'R.';
    }
    const need=Math.max(0, target-n);
    const text=(function(){
      const need=target-n;
      const real=pf==null?'—':(+pf).toFixed(2);
      const gate=gateAvg==null?'—':(+gateAvg).toFixed(2);
      if(n===0) return 'لسا مفيش صفقات مغلقة في السجل';
      if(level==='sample') return 'عينة أولية: '+n+'/'+target+' صفقة مغلقة · '+(target-n)+' باقية — لسا مستني الحكم على السجل';
      if(level==='fail') return 'الإثبات الحي: '+n+'/'+target+' صفقة مغلقة · الـPF الحقيقي '+real+' سال';
      return 'الإثبات الحي: '+n+'/'+target+' صفقة مغلقة · PF حقيقي '+real+' · البوابة '+gate;
    })();
    return {n:n, target:target, need:need, enough:enough, level:level, wins:wins,
      rate:rate, pf:pf, net:net, gateAvg:gateAvg, note:note, text:text};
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

  // A gate is measured on the history it was chosen on. Splitting that history by entry
  // time and scoring the second half asks the only question that matters: does the edge
  // survive on trades the strategy was never tuned to?
  function oosTrades(trades, cutTime, after){
    const cut=+cutTime||0;
    return (trades||[]).filter(function(t){
      if(!t) return false;
      return after ? (+t.t>=cut) : (+t.t<cut);
    });
  }

  // Two halves can look healthy while the thirds will not, because each half averages over
  // a stretch that the strategy was lucky in. Consecutive time slices, scored separately,
  // are the check that says whether the split was enough to judge the gate.
  function wfSplit(trades, k, cfg, opts){
    const o=opts||{}, parts=Math.max(2, Math.floor(+k||3));
    const list=(trades||[]).filter(function(t){ return t && isFinite(+t.t); })
      .sort(function(a,b){ return +a.t - +b.t; });
    if(!list.length) return [];
    const minN=o.minTrades||10, minPF=o.minPF==null?1.2:o.minPF;
    const size=Math.ceil(list.length/parts), out=[];
    for(let i=0;i<list.length;i+=size){
      const seg=list.slice(i,i+size), g=netPf(seg,cfg,{riskUsd:o.riskUsd});
      out.push({i:out.length, from:seg[0].t, to:seg[seg.length-1].t,
        n:g.n, wins:g.wins, rate:g.rate, pf:g.pf, net:g.net,
        pass:(g.n>=minN)?(g.pf===Infinity||(isFinite(g.pf)&&g.pf>=minPF)):null});
    }
    return out;
  }

  function wfVerdict(segs, opts){
    const o=opts||{}, list=segs||[], minN=o.minTrades||10;
    const usable=list.filter(function(s){ return s && s.n>=minN; });
    const pfs=usable.map(function(s){ return (isFinite(+s.pf)?(+s.pf).toFixed(2):'∞'); });
    if(usable.length<2) return {level:'sample', passed:0, total:usable.length, worst:null, pfs:pfs,
      note:'شريحة واحدة مش كفاية — النصّين مش كافيين لتقييم البوابة.'};
    const passed=usable.filter(function(s){ return s.pass===true; }).length;
    const low=Math.min.apply(null, usable.map(function(s){ return isFinite(+s.pf)?+s.pf:0; }));
    const worst=isFinite(low)?+low.toFixed(2):null, worstTxt=worst==null?'∞':worst.toFixed(2);
    const note=passed===usable.length
      ? 'البوابة عدّت '+passed+'/'+usable.length+' شرائح متتالية (أضعف شريحة PF '+worstTxt+').'
      : (passed===0
        ? 'البوابة فشلت في كل الشرائح ('+usable.length+') — أضعف شريحة PF '+worstTxt+'.'
        : 'البوابة عدّت في '+passed+' من '+usable.length+' شرائح بس (أضعف شريحة PF '+worstTxt+') — النصّين كانوا بيخبّوا عدم الاستقرار.');
    return {level:passed===usable.length?'ok':(passed===0?'fail':'mixed'),
      passed:passed, total:usable.length, worst:worst, pfs:pfs, note:note};
  }

  function oosVerdict(m, opts){
    const o=opts||{}, minN=o.minTrades||20, minPF=o.minPF==null?1.2:o.minPF;
    const decay=o.decay==null?0.6:o.decay;
    const num=function(v){ return (v==null||!isFinite(+v))?'—':(+v).toFixed(2); };
    const src=m||{}, oosN=+src.oosN||0, isPf=+src.isPf;
    if(oosN<minN) return {level:'sample', spread:null,
      note:'النص اللي الاستراتيجية ماشفتهوش فيه '+oosN+' صفقة بس — محتاج '+minN+' قبل أي حكم.'};
    if(!isFinite(+src.oosPf) || +src.oosPf<minPF) return {level:'fail', spread:null,
      note:'خارج العيّنة PF '+num(src.oosPf)+' أقل من '+minPF+' — البوابة دي مش دليل على شغل حقيقي.'};
    if(isFinite(isPf) && isPf>0 && +src.oosPf<isPf*decay) return {level:'decay', spread:null,
      note:'خارج العيّنة PF '+num(src.oosPf)+' مقابل '+num(isPf)+' في النص الأول — تدهور واضح، خد الرقم التاني كتوقّع.'};
    return {level:'ok', spread:null,
      note:'خارج العيّنة PF '+num(src.oosPf)+' (داخل العيّنة '+num(isPf)+') — الأداء متماسك برة النافذة اللي اتظبط عليها.'};
  }

  // A backtest PF is gross: it pays no spread and no commission, while every journal trade
  // does. Comparing the two numbers without this makes a healthy frame look broken. Spread
  // is charged in R against the stop distance (a tight stop costs more R), commission
  // against the money risked.
  function netPf(trades, cfg, opts){
    const riskUsd=+((opts||{}).riskUsd)||0;
    return pfOf((trades||[]).map(function(t){
      const dist=Math.abs((+t.entry||0)-(+t.sl||0));
      return +((+t.r||0)-costInR(cfg,{dist:dist, riskUsd:riskUsd})).toFixed(3);
    }));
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
    // The record's PF is already after costs, so the gate it is measured against must be
    // too. A row logged before the net gate existed has no comparable number: rather than
    // compare net against gross, that row is left out (and counted, so it can be said).
    const netGates=part.map(i=>+i.gatePfNet).filter(v=>isFinite(v)&&v>0);
    const gatePf=netGates.length?+(netGates.reduce((a,v)=>a+v,0)/netGates.length).toFixed(2):null;
    const pf=isFinite(g.pf)?+g.pf.toFixed(2):g.pf;
    const ratio=(gatePf&&isFinite(pf))?+(pf/gatePf).toFixed(2):null;
    const level=(!gatePf||g.n<minN)?'sample':(ratio<0.7?'warn':(ratio<0.9?'watch':'ok'));
    return {tf:tf,n:g.n,wins:g.wins,rate:g.rate,pf:pf,gatePf:gatePf,ratio:ratio,level:level,
      gateN:netGates.length, gateMissing:part.length-netGates.length,
      window:win,minTrades:minN};
  }

  // The verdict the app acts on: a frame far behind its gate must not produce trades while
  // the user keeps that guard on.
  function driftBlocks(drift, on){ return !!on && !!drift && drift.level==='warn'; }

  // The card prints a confidence number. A number nobody checks is decoration, so the
  // journal records it and these two functions ask the only question that matters: do the
  // trades it called strong actually pay better than the ones it called weak?
  const CONF_BANDS=[{key:'low',label:'أقل من 45',test:function(v){ return v<45; }},
    {key:'mid',label:'45 – 69',test:function(v){ return v>=45 && v<70; }},
    {key:'high',label:'70 وطالع',test:function(v){ return v>=70; }}];

  function confBands(items, cfg, opts){
    const o=opts||{}, min=o.minTrade||8;
    const done=(items||[]).filter(function(i){
      return i && i.r!=null && i.status!=='expired' && isFinite(+i.conf);
    });
    return CONF_BANDS.map(function(b){
      const list=done.filter(function(i){ return b.test(+i.conf); });
      const g=group(list,cfg);
      return {key:b.key, label:b.label, n:g.n, wins:g.wins, rate:g.rate, pf:g.pf, net:g.net,
        avg:g.n?+(g.net/g.n).toFixed(2):0, thin:g.n<min};
    });
  }

  // Only two bands with enough closed trades can answer anything. Anything less is a
  // sample, and is labelled as one instead of being turned into a claim.
  function confVerdict(bands, opts){
    const o=opts||{}, min=o.minTrade||8, edge=o.edge==null?0.1:o.edge;
    const list=(bands||[]);
    const scored=list.filter(function(b){ return b.n>0; });
    if(!scored.length) return {usable:false, spread:null,
      note:'مفيش صفقات مغلقة مسجّلة بدرجة ثقة — الرقم هيتقاس من الصفقة الجاية.'};
    const enough=list.filter(function(b){ return b.n>=min; });
    if(enough.length<2){
      const total=scored.reduce(function(a,b){ return a+b.n; },0);
      return {usable:false, spread:null,
        note:'العيّنة صغيرة ('+total+' صفقة مغلقة بدرجة ثقة) — محتاج '+min+' صفقة على الأقل في شريحتين قبل أي حكم.'};
    }
    const hi=enough[enough.length-1], lo=enough[0];
    const spread=+(hi.avg-lo.avg).toFixed(2);
    return {usable:true, spread:spread, hi:hi.key, lo:lo.key,
      note:spread>=edge
        ? 'أعلى شريحة أحسن بـ '+spread+'R للصفقة — الرقم بيفرّق في السجل.'
        : 'أعلى شريحة مش أحسن من أقلها ('+spread+'R للصفقة) — الرقم مش بيفرّق في السجل لحد دلوقتي.'};
  }

  // A skipped frame is only honest if the card says which one and why.
  // One answer to "why is there no trade": which reason wins, what the card shows, what
  // the user can do. The renderers paint this and decide nothing.
  function refusal(t, opts){
    if(!t || t.entry!=null) return null;
    const o=opts||{};
    const num=function(v){ return (v==null||!isFinite(+v))?'—':(+v).toFixed(2); };
    const sideAr=function(s){ return s==='BUY'?'شراء':(s==='SELL'?'بيع':'انتظار'); };
    const out=function(x){
      return Object.assign({kind:'wait', title:'', reason:'', rows:[], hint:'', actions:[], simple:''}, x);
    };

    if(t.dataBlock) return out({
      kind:'data',
      title:'التحليل متوقف لحماية القرار',
      reason:(t.dataMsg||'بيانات السوق مش مؤكدة')+'.',
      hint:'صفقة على بيانات مش مؤكدة مش بتتسجل.',
      actions:['health'],
      simple:(t.dataMsg||'بيانات السوق مش مؤكدة — مفيش توصية.')
    });

    if(t.strictBlock) return out({
      kind:'smc',
      title:'فلتر SMC الصارم رفض الإشارة',
      reason:'اتجاه القواعد ('+sideAr(t.blockedSide)+') مش متوافق مع SMC ('+(t.smcTrend||'—')+').',
      rows:[{label:'اتجاه القواعد',value:sideAr(t.blockedSide)},
            {label:'اتجاه SMC',value:t.smcTrend||'—'},
            {label:'RSI / ATR',value:num(t.rsi)+' / '+num(t.atr)}],
      hint:'بحث على الذهب: الفلتر رفع PF من 1.42→1.59 (H4 قصير) و1.37→1.69 (H4 سوينج) و2.18→2.46 (D1 سوينج)، لكنه بيقلّل عدد الصفقات للنص. تقدر توقفه من «SMC صارم» في الشريط العلوي.',
      simple:'فلتر SMC الصارم: اتجاه '+sideAr(t.blockedSide)+' مش متوافق مع SMC ('+(t.smcTrend||'—')+') — مفيش توصية.'
    });

    if(t.driftBlock){
      const d=t.drift||{}, rows=[{label:'انحراف الأداء', value:'مرفوضة — الفريم تحت بوابته', tone:'bad'}];
      if(d.n) rows.push({label:'أرقام الفريم',
        value:'آخر '+d.n+' صفقة · PF صافي '+num(d.pf)+' مقابل بوابة صافية '+num(d.gatePf)+' ('+Math.round((d.ratio||0)*100)+'%)'});
      if(t.driftSkipped && t.driftSkipped.length){
        rows.push({label:'فريمات متوقفة',
          value:t.driftSkipped.map(function(x){ return (x && x.tf) ? x.tf : String(x); }).join(', ')});
      }
      return out({
        kind:'drift',
        title:'الصفقة مرفوضة — فريم منحرف عن البوابة',
        reason:(t.driftMsg||'الأداء الحقيقي أقل بكتير من الباكتيست')+'.',
        rows:rows,
        hint:'عايز تتداول عليه رغم كده؟ أوقف «منع الصفقة على فريم منحرف» في خطة الصفقة.',
        simple:'الصفقة مرفوضة: '+(t.driftMsg||'الفريم منحرف عن البوابة.')
      });
    }

    if(t.riskBlock){
      if(t.riskCap) return out({
        kind:'riskcap',
        title:'الصفقة مرفوضة — حد المخاطرة المفتوحة',
        reason:(t.riskMsg||'مجموع المخاطرة المفتوحة يعدّي الحد')+'.',
        rows:[{label:'المخاطرة', value:'مرفوضة — حد المخاطرة المفتوحة', tone:'bad'},
              {label:'المفتوح الآن', tone:'bad',
               value:num(t.capOpen)+'% + '+num(t.capAdd)+'% = '+num(t.capTotal)+'% > حد '+num(t.capCap)+'%'}],
        hint:'اقفل صفقة مفتوحة أو ارفع «حد المخاطرة المفتوحة» في خطة الصفقة.',
        simple:'الصفقة مرفوضة: '+(t.riskMsg||'حد المخاطرة المفتوحة.')
      });
      return out({
        kind:'risk',
        title:'الصفقة مرفوضة — المخاطرة أعلى من الخطة',
        reason:(t.riskMsg||'أقل حجم على الوسيط بيعمل مخاطرة أعلى من الخطة')+'.',
        rows:[{label:'المخاطرة', value:'مرفوضة — أعلى من نسبة الخطة', tone:'bad'},
              {label:'أقل حجم', value:(+t.lots||0).toFixed(2)+' لوت → '+num(t.riskAt)+'$ ('+num(t.riskPct)+'%)'},
              {label:'المطلوب', value:num(t.wantPct)+'% · محتاج رأس مال '+num(t.needBal)+'$ على الأقل'}],
        hint:'قلّل «مخاطرة %» أو ارفع «رأس المال» في خطة الصفقة، أو استخدم حساب cent بلوت أصغر.',
        simple:'الصفقة مرفوضة: '+(t.riskMsg||'المخاطرة أعلى من الخطة.')
      });
    }

    if(t.aiNoLevels) return out({
      kind:'ailevels',
      title:'الـAI اقترح '+sideAr(t.aiSide)+' لكن مستوياته مش صالحة',
      reason:(t.aiReject||'الأرقام مش متسقة مع هندسة المخاطرة بتاعة الباكتيست')+'. مفيش صفقة مسجّلة.',
      simple:'الـAI اقترح '+sideAr(t.aiSide)+' لكن مستوياته مش صالحة'+(t.aiReject?(' — '+t.aiReject):'')+' فمفيش صفقة.'
    });

    const gateWhy=(t.gate&&t.gate.reasons&&t.gate.reasons.length)
      ?(' — '+t.gate.reasons.slice(0,2).join(' · ')):'';
    const gatePf=(t.gate&&t.gate.pfNet!=null)
      ?('PF صافي '+num(t.gate.pfNet)):('PF '+num(t.gate && t.gate.pf));
    if(t.gatePass===false) return out({
      kind:'gate',
      title:'لا توجد فرصة على '+(t.tf||''),
      reason:'البوابة رفضت ('+gatePf+')'+gateWhy+'. المطلوب PF '+(o.minPF==null?'—':o.minPF)+'.',
      actions:[t.modeUsed==='scalp'?'auto':'h4'],
      simple:'لا توجد فرصة على '+(t.tf||'')+' — البوابة رفضت ('+gatePf+').'
    });

    return out({
      kind:'wait',
      title:'مفيش مستوى دخول صالح على '+(t.tf||''),
      reason:'آخر شمعة مقفولة مش مكوّنة مستوى دخول — مفيش صفقة أسجّلها دلوقتي.',
      rows:[{label:'الاتجاه', tone:(t.side==='BUY'?'buy':t.side==='SELL'?'sell':'wait'),
             value:(t.side==='WAIT'||!t.side)?'انتظار':(sideAr(t.side)+' (اتجاه فقط)')},
            {label:'شرط الدخول', value:t.nextLevel?('السعر يلمس '+num(t.nextLevel)+' فيتكسّر RSI خط 50'):'—'},
            {label:'RSI / ATR', value:num(t.rsi)+' / '+num(t.atr)}]
    });
  }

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
    const risk=Math.abs((+it.entry||0)-(+it.stop||0));
    let changed=false, seen=0;
    for(const b of bars){
      if(!b || !(b.t>(it.lastBarT||it.barT))) continue;
      seen++;
      const hi=b.h*bf, lo=b.l*bf;
      let enteredNow=false;
      if(!it.entered){
        const touch=(it.side==='BUY')?hi>=it.entry:lo<=it.entry;
        if(!touch){ it.lastBarT=b.t; changed=true; continue; }
        it.entered=true; it.status='open'; it.enteredAt=b.t;
        it.mae=0; it.mfe=0; enteredNow=true;
      }
      // Stop first: one bar that hits both is a loss, not a win.
      const stopHit=(it.side==='BUY')?lo<=it.stop:hi>=it.stop;
      const tpHit=(it.side==='BUY')?hi>=it.tp:lo<=it.tp;
      // How far price travelled against and in favour of the trade, in R from the entry.
      // The entry bar is skipped: its high/low can predate the fill, so counting it would
      // invent excursions that never happened after the trade existed.
      if(!enteredNow && risk>0){
        const adv=it.side==='BUY'?(lo-(+it.entry))/risk:((+it.entry)-hi)/risk;
        const fav=it.side==='BUY'?((hi-(+it.entry))/risk):((+it.entry)-lo)/risk;
        it.mae=Math.min(isFinite(it.mae)?it.mae:0, adv, 0);
        // A bar that hit the stop could have touched both levels in either order, so the
        // favourable side of that bar is not counted. The target is the only clean win.
        if(!stopHit) it.mfe=Math.max(isFinite(it.mfe)?it.mfe:0, fav, 0);
      }
      if(stopHit){
        it.status='loss'; it.r=-1; it.pnl=-(it.riskAt||0); it.closedAt=b.t;
        it.mae=Math.min(isFinite(it.mae)?it.mae:-1,-1);
        it.mfe=Math.max(isFinite(it.mfe)?it.mfe:0,0);
        changed=true; break;
      }
      if(tpHit){
        it.status='win'; it.r=+(it.rr||2); it.pnl=(it.rr||2)*(it.riskAt||0); it.closedAt=b.t;
        // A winner's best excursion is the target it actually paid: the bar's high can be
        // beyond it, but the trade was closed at the target.
        it.mfe=+(it.rr||2);
        it.mae=Math.min(isFinite(it.mae)?it.mae:0,0);
        changed=true; break;
      }
      it.lastBarT=b.t; changed=true;
    }
    if(!it.entered && it.status==='pending' && seen>=(expire[it.tf]||24)){
      it.status='expired'; it.r=0; it.closedAt=it.lastBarT||it.barT; changed=true;
    }
    if(it.entered){
      if(isFinite(it.mae)) it.mae=+it.mae.toFixed(3);
      if(isFinite(it.mfe)) it.mfe=+it.mfe.toFixed(3);
    }
    return changed;
  }

  function median(list){
    if(!list.length) return null;
    const s=list.slice().sort(function(a,b){ return a-b; }), m=Math.floor(s.length/2);
    return s.length%2?s[m]:+((s[m-1]+s[m])/2).toFixed(3);
  }

  // What happened inside the trades, not just how they ended: how far each one went
  // against the entry (MAE) and in favour (MFE), in R. A losing trade that first reached
  // +1R says the target was too far or the stop should have moved; a winner that dipped
  // -0.5R says the entry or the stop is too tight for the noise it has to survive.
  function excursionStats(items){
    const done=(items||[]).filter(function(i){
      return i && i.r!=null && i.status!=='expired' && i.status!=='pending' &&
        i.status!=='open' && isFinite(+i.mae) && isFinite(+i.mfe);
    });
    const n=done.length;
    if(!n) return {n:0, enough:false, mfe:null, mae:null, mfeMed:null, maeMed:null,
      losers:0, losersTo1R:0, losersTo1RPct:0, winners:0, winnersDipped:0, winnersDippedPct:0,
      note:'مفيش صفقات مغلقة فيها قياس انحراف لسه.'};
    const mfes=done.map(function(i){ return +i.mfe; });
    const maes=done.map(function(i){ return +i.mae; });
    const avg=function(a){ return a.reduce(function(x,y){ return x+y; },0)/a.length; };
    const losers=done.filter(function(i){ return +i.r<0; });
    const winners=done.filter(function(i){ return +i.r>0; });
    const to1R=losers.filter(function(i){ return +i.mfe>=1; });
    const dipped=winners.filter(function(i){ return +i.mae<=-0.5; });
    const pct=function(a,b){ return b?Math.round(a/b*100):0; };
    const enough=n>=20;
    let note='محتاج 20 صفقة مغلقة قبل ما نقرأ الأرقام دي كدليل.';
    if(enough){
      const lp=pct(to1R.length,losers.length), wp=pct(dipped.length,winners.length);
      note = lp>=40
        ? ('الهدف بعيد: '+lp+'% من الخسائر وصلت +1R قبل ما تنقلب — أول حاجة تختبر هي نقل الوقف للتعادل عند 1R.')
        : (wp>=60
          ? (wp+'% من الكسبانين رجعوا -0.5R قبل الربح — الدخول أو الوقف محتاج مساحة أكبر.')
          : 'الوقف والهدف متوازنين على العينة دي — مفيش دليل على تغييرهم.');
    }
    return {n:n, enough:enough,
      mfe:+avg(mfes).toFixed(2), mae:+avg(maes).toFixed(2),
      mfeMed:median(mfes), maeMed:median(maes),
      losers:losers.length, losersTo1R:to1R.length, losersTo1RPct:pct(to1R.length,losers.length),
      winners:winners.length, winnersDipped:dipped.length, winnersDippedPct:pct(dipped.length,winners.length),
      note:note};
  }

  // Do the AI's levels actually beat the rules on the trades that closed? PF alone hides a
  // difference in position size, so this compares net R per trade — the one number that can
  // be averaged across trades of different risk.
  function levelVerdict(ai, rules, opts){
    const o=opts||{}, minN=o.minTrades||10;
    const a=ai||{}, r=rules||{};
    if((+a.n||0)<minN || (+r.n||0)<minN) return {enough:false, better:null, aiPer:null, rulesPer:null,
      note:'مقارنة مستويات الـAI محتاجة '+minN+' صفقة مغلقة في كل مجموعة على الأقل.'};
    const aPer=(+a.net||0)/a.n, rPer=(+r.net||0)/r.n;
    const diff=+(aPer-rPer).toFixed(3);
    const better=Math.abs(diff)<0.05?null:(diff>0?'ai':'rules');
    const note=better===null
      ? ('مفيش فرق يستاهل — مستويات الـAI والقواعد شبه بعض ('+aPer.toFixed(2)+' مقابل '+rPer.toFixed(2)+'R/صفقة).')
      : (better==='ai'
        ? ('مستويات الـAI أحسن: '+aPer.toFixed(2)+' مقابل '+rPer.toFixed(2)+'R/صفقة على العينة دي.')
        : ('مستويات القواعد أحسن: '+rPer.toFixed(2)+' مقابل '+aPer.toFixed(2)+'R/صفقة — مراجعة الـAI مش بتضيف على العينة دي.'));
    return {enough:true, better:better, aiPer:+aPer.toFixed(3), rulesPer:+rPer.toFixed(3),
      diff:diff, note:note};
  }

  // Costs a gate must survive, not the costs the user happens to have typed in: double the
  // spread but never less than $0.60/oz, so a tight stop still has to pay a real spread.
  function stressCost(cfg){
    const c=cfg||{};
    return {spread:+Math.max(0.6, (+c.spread||0)*2).toFixed(4),
      commission:+Math.max(0, (+c.commission||0)*2).toFixed(4)};
  }

  // The whole gate in one verdict: the base rules (trades/PF/DD/recent window) plus what
  // the journal panel already measured — net PF after costs, PF under a doubled spread, the
  // second half of history, and consecutive slices. A frame passes only when every check
  // passes, and the reasons come back with the verdict so the card and the cloud alert say
  // the same thing instead of each re-deriving why a frame was refused.
  function gateFull(input){
    const i=input||{}, b=i.base||{}, trades=(i.trades||[]).filter(Boolean);
    const minPF=b.minPF==null?1.2:+b.minPF, minTrades=b.minTrades==null?20:+b.minTrades;
    const maxDD=b.maxDD==null?12:+b.maxDD, minStress=i.minStressPf==null?1.1:+i.minStressPf;
    const cfg=i.cfg||{}, riskUsd=+i.riskUsd||0;
    const net=netPf(trades,cfg,{riskUsd});
    const stress=netPf(trades,i.stressCfg||stressCost(cfg),{riskUsd});
    const bars=i.bars||[], cut=bars.length?+bars[Math.floor(bars.length/2)].t:0;
    const early=netPf(oosTrades(trades,cut,false),cfg,{riskUsd});
    const late=netPf(oosTrades(trades,cut,true),cfg,{riskUsd});
    const oos=Object.assign({cut:cut,isPf:early.pf,isN:early.n,oosPf:late.pf,oosN:late.n},
      oosVerdict({isPf:early.pf,isN:early.n,oosPf:late.pf,oosN:late.n},
        {minTrades:i.oosMinTrades||20,minPF:minPF}));
    const segs=wfSplit(trades,i.segments||3,cfg,
      {minTrades:i.wfMinTrades||10,minPF:minPF,riskUsd:riskUsd});
    const wf=Object.assign({segs:segs},wfVerdict(segs,{minTrades:i.wfMinTrades||10}));
    oos.wf=wf;
    const num=function(v){ return (v==null||!isFinite(+v))?'—':(+v).toFixed(2); };
    const recentOk=b.recent?b.recent.ok!==false:true;
    const dd=b.max_dd!=null?+b.max_dd:+b.dd;
    const checks=[
      {id:'trades', ok:(+b.trades||0)>=minTrades,
        label:'عدد الصفقات '+(+b.trades||0)+' ≥ '+minTrades},
      {id:'pf', ok:(+b.pf)>=minPF, label:'PF خام '+num(b.pf)+' ≥ '+minPF},
      {id:'dd', ok:dd<=maxDD, label:'أقصى سحب '+num(dd)+'R ≤ '+maxDD+'R'},
      {id:'recent', ok:recentOk, label:'النافذة الأخيرة PF '+num(b.recent&&b.recent.pf)+' ≥ 1.05'},
      {id:'net', ok:net.pf>=minPF, label:'PF صافي '+num(net.pf)+' ≥ '+minPF},
      {id:'stress', ok:stress.pf>=minStress,
        label:'PF تحت تكلفة مضاعفة '+num(stress.pf)+' ≥ '+minStress},
      {id:'oos', ok:oos.level==='ok',
        label:'خارج العيّنة PF '+num(oos.oosPf)+' ('+oos.oosN+' صفقة)', detail:oos.note},
      {id:'wf', ok:wf.level==='ok',
        label:'شرائح متتالية '+wf.passed+'/'+wf.total, detail:wf.note}
    ];
    const reasons=checks.filter(function(c){ return !c.ok; }).map(function(c){ return c.label; });
    return {pass:reasons.length===0, checks:checks, reasons:reasons, net:net, stress:stress,
      oos:oos, wf:wf, pfNet:net.pf, stressPf:stress.pf, oosNet:late.net,
      pf:b.pf, trades:b.trades, max_dd:dd, dd:dd, recent:b.recent,
      minPF:minPF, minTrades:minTrades, maxDD:maxDD, minStressPf:minStress};
  }

  return {aiLevelSource, costR, netStatus, group, proofProgress, judgeStep, riskPlan, riskBlocked, chooseTrade,
    openRisk, riskCapHit, frameDrift, driftByFrame, driftBlocks, driftSkipNote, driftSkipRow,
    refusal, confBands, confVerdict, netPf, costInR, stopDistance, pfOf, oosTrades, oosVerdict,
    wfSplit, wfVerdict, gateFull, stressCost, excursionStats, levelVerdict, median};
});
