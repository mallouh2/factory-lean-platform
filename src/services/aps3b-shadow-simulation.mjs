import {checked,consumeForecast,deliveryTarget,reconciledShadowVersion,shadowVersion,verifyShadowExperiment} from './aps3b-shadow-contract.mjs';
import {freeGaps} from '../utils/planning.mjs';

const sum=(rows,fn)=>rows.reduce((n,row)=>n+fn(row),0);
const lexical=(a,b)=>a<b?-1:a>b?1:0;
const open=(row,t)=>row.from<=t&&t<row.until;
const remaining=line=>line.total-line.shipped;
const short=(a,b)=>Math.max(0,a-b);
const equal=(a,b)=>Math.abs(a-b)<=1e-9*Math.max(1,Math.abs(a),Math.abs(b));
const ratio=(a,b)=>b===0?null:a/b;

function simulate(s,forecasts){
  const enhanced=s.version!==shadowVersion;
  const reconciled=s.version===reconciledShadowVersion;
  const stock=new Map([...s.products,...s.materials].map(p=>[p.id,{...p,opening:p.onHand,added:0,used:0,
    area:0,freeArea:0,reservedArea:0,peak:p.onHand,peakBackorder:0,backorderHours:0,shortageHours:0}]));
  const lines=s.lines.map(l=>({...l,blocks:[...l.blocks],active:null,productive:0,setup:0,capacity:0})).sort((a,b)=>lexical(a.id,b.id));
  const orders=new Map(s.orders.map(o=>[o.id,{...o,knownAtOrigin:o.total,shipped:o.fulfilled,onTime:0,late:0}]));
  const problems=[], starts=[], outcomes=[], pendingReceipts=[], usage=new Map(), scrap=new Map();
  const openingCustody=new Map();
  if(reconciled){
    for(const job of s.protectedJobs.filter(j=>j.from<0))
      openingCustody.set(job.id,job.openingExecution.custody.map(row=>({...row,used:0})));
    for(const row of s.openingOutputs.filter(o=>o.recognition==='deferred-credit'&&o.accepted>o.received))
      pendingReceipts.push({id:row.id,product:row.product,quantity:row.accepted-row.received,at:row.receiptAt,protected:true});
  }
  const unknownReceipt=new Set(pendingReceipts.filter(r=>r.at===null).map(r=>r.product));
  let setupCost=0, lotCost=0, scrapCost=0;
  const capacityUnknown=s.protectedJobs.length>0;
  let setupCostKnown=true, lotCostKnown=true, scrapCostKnown=true;
  const finished=s.products.map(p=>stock.get(p.id));
  const metricsTotals={volume:0,value:0,peakVolume:0,peakValue:0};
  const canAggregate=field=>finished.every(p=>p[field]!=null);
  const audit=(kind,t)=>{
    for(const p of stock.values()) checked(p.onHand>=-1e-9&&equal(p.opening+p.added-p.used,p.onHand), `stock conservation failed at ${kind}:${t}`);
    for(const p of finished) checked(reserved(p.id)+p.held<=p.onHand+1e-9,`allocation conservation failed at ${kind}:${t}`);
    for(const o of orders.values()) checked(o.shipped>=o.fulfilled&&o.shipped<=o.total+1e-9&&o.reserved>=0&&o.reserved<=remaining(o)+1e-9,
      `demand conservation failed at ${kind}:${t}`);
    for(const custody of openingCustody.values()) checked(custody.every(r=>r.used>=0&&r.used<=r.quantity), `opening custody conservation failed at ${kind}:${t}`);
    const volume=sum(finished,p=>p.onHand*(p.volumePerUnit??0)), value=sum(finished,p=>p.onHand*(p.valuePerUnit??0));
    metricsTotals.peakVolume=Math.max(metricsTotals.peakVolume,volume); metricsTotals.peakValue=Math.max(metricsTotals.peakValue,value);
  };
  function reserved(product){return sum([...orders.values()].filter(o=>o.product===product),o=>o.reserved);}
  function free(p){return short(p.onHand,p.held+reserved(p.id));}
  function move(id,delta){
    const p=stock.get(id);
    p.onHand+=delta;
    if(delta>=0) p.added+=delta; else p.used-=delta;
    p.peak=Math.max(p.peak,p.onHand);
  }
  const timeline=[...s.events].sort((a,b)=>a.at-b.at||lexical(a.id,b.id));
  function reveal(t){
    for(const e of timeline.filter(row=>row.at===t)){
      if(e.kind==='demand'){
        checked(!orders.has(e.id),'duplicate revealed demand line');
        orders.set(e.id,{...e,knownAtOrigin:0,shipped:0,fulfilled:0,reserved:0,onTime:0,late:0});
      }else if(e.kind==='revision'){
        const o=orders.get(e.lineId);
        checked(o&&e.total>=o.shipped,'revision precedes order or reverses a shipment');
        o.total=e.total; o.reserved=Math.min(o.reserved,remaining(o));
      }else{
        const line=lines.find(l=>l.id===e.line);
        line.blocks.push({from:t,until:e.until});
        if(line.active&&line.active.until>t){
          outcomes.push({id:line.active.id,at:t,state:'interrupted',protected:line.active.protected});
          problems.push({id:line.active.id,reason:'interruptedProduction'});
          line.active=null;line.lastProduct=null;
        }
      }
      audit(e.kind,t);
    }
  }
  function receive(t){
    for(const r of s.receipts.filter(row=>row.at===t).sort((a,b)=>lexical(a.id,b.id))){
      move(r.stock,r.quantity);
      const o=orders.get(r.lineId);
      if(o) o.reserved+=Math.min(r.quantity,short(remaining(o),o.reserved));
      audit('receipt',t);
    }
    for(const receipt of pendingReceipts.filter(r=>r.at===t)){
      move(receipt.product,receipt.quantity);
      outcomes.push({id:receipt.id,at:t,state:'production-receipt',quantity:receipt.quantity,protected:receipt.protected});
      audit('production receipt',t);
    }
  }
  function ship(t){
    const priority=[...orders.values()].sort((a,b)=>(a.due??Infinity)-(b.due??Infinity)||lexical(a.id,b.id));
    for(const o of priority){
      if(enhanced&&(o.dispatchAt===null||o.dispatchAt>t)) continue;
      const p=stock.get(o.product);
      const allocated=o.reserved;
      const delivered=Math.min(remaining(o),allocated+free(p));
      if(!delivered) continue;
      o.reserved-=Math.min(allocated,delivered);o.shipped+=delivered;
      if(o.due!==null){if(t<=o.due) o.onTime+=delivered;else o.late+=delivered;}
      move(p.id,-delivered);outcomes.push({id:o.id,at:t,state:'fulfilled',quantity:delivered});audit('shipment',t);
    }
  }
  function finishRuns(t){
    for(const l of lines){
      const job=l.active;
      if(job?.until!==t) continue;
      l.active=null;l.lastProduct=job.product;
      for(const row of openingCustody.get(job.id)??[]) row.used=row.usedOnCompletion;
      if(enhanced) pendingReceipts.push({id:job.id,product:job.product,quantity:job.quantity,at:job.receiptAt,protected:job.protected});
      else move(job.product,job.quantity);
      outcomes.push({id:job.id,at:t,state:'completed',quantity:job.quantity,protected:job.protected});
      audit('completion',t);
    }
  }
  const available=(l,t)=>l.open.some(r=>open(r,t))&&!l.blocks.some(r=>open(r,t));
  const contiguous=(l,from,until)=>Array.from({length:until-from},(_,i)=>from+i).every(t=>available(l,t));
  for(const job of s.protectedJobs.filter(j=>j.from<0)){
    const line=lines.find(l=>l.id===job.line);
    checked(contiguous(line,0,job.until),'opening work has unverified continuous capacity');
    line.active={...job,protected:true};
  }
  const hasMaterials=rows=>rows.every(r=>r.quantity<=free(stock.get(r.id))+1e-9);
  function useMaterials(rows){
    for(const r of rows){move(r.id,-r.quantity);usage.set(r.id,(usage.get(r.id)??0)+r.quantity);}
  }
  function protectedStart(t){
    for(const job of s.protectedJobs.filter(j=>j.from===t).sort((a,b)=>lexical(a.id,b.id))){
      const l=lines.find(line=>line.id===job.line);
      if(l.active||!contiguous(l,t,job.until)||!hasMaterials(job.materials)){
        problems.push({id:job.id,reason:'protectedScheduleInfeasible'});continue;
      }
      l.active={...job,protected:true};
      useMaterials(job.materials);audit('protected start',t);
    }
  }
  function projectProtected(t){
    const jobs=s.protectedJobs.filter(j=>j.from>t).sort((a,b)=>a.from-b.from||lexical(a.id,b.id));
    const availableNow=new Map(s.materials.map(m=>[m.id,free(stock.get(m.id))]));
    const earmarked=new Map(), completion=[];
    const incoming=s.receipts.filter(r=>r.at>t&&availableNow.has(r.stock)).map(r=>({...r,left:r.quantity}));
    for(const job of jobs){
      if(!contiguous(lines.find(l=>l.id===job.line),job.from,job.until)) continue;
      let feasible=true;
      for(const m of job.materials){
        let needed=m.quantity;
        for(const r of incoming.filter(row=>row.stock===m.id&&row.at<=job.from)){
          const quantity=Math.min(needed,r.left);
          needed-=quantity;r.left-=quantity;
        }
        const quantity=Math.min(needed,availableNow.get(m.id));
        availableNow.set(m.id,availableNow.get(m.id)-quantity);
        earmarked.set(m.id,(earmarked.get(m.id)??0)+quantity);
        feasible &&= equal(quantity,needed);
      }
      if(feasible) completion.push({product:job.product,left:job.quantity,at:enhanced?job.receiptAt:job.until});
    }
    return {earmarked,completion};
  }
  function requirements(t,protectedSupply=projectProtected(t).completion){
    const demand=[...orders.values()].filter(o=>remaining(o)>o.reserved).map(o=>({id:o.id,product:o.product,
      due:o.due??s.horizon,quantity:remaining(o)-o.reserved,owner:o.id,rank:0}));
    const required=s.replenishment.map(r=>({...r,rank:1}));
    const optional=forecasts.filter(f=>f.until>t).map(f=>{
      const compatible=[...orders.values()].filter(o=>o.product===f.product&&o.population===f.population&&o.due!==null&&open(f,o.due))
        .map(o=>({...o,from:f.from,until:f.until,target:deliveryTarget,reservation:o.reserved}));
      return {id:f.id,product:f.product,due:f.until,quantity:consumeForecast(f,compatible).residual,rank:2};
    });
    const supply=[...finished.map(p=>({product:p.id,left:free(p),at:t})),
      ...s.receipts.filter(r=>r.at>t&&finished.some(p=>p.id===r.stock)).map(r=>({product:r.stock,left:r.quantity,at:r.at,owner:r.lineId})),
      ...protectedSupply,
      ...lines.filter(l=>l.active).map(({active:j})=>({product:j.product,left:j.quantity,at:enhanced?j.receiptAt:j.until})),
      ...pendingReceipts.filter(r=>r.at!==null&&r.at>t).map(r=>({product:r.product,left:r.quantity,at:r.at}))];
    return [...demand,...required,...optional].sort((a,b)=>a.rank-b.rank||a.due-b.due||lexical(a.id,b.id)).map(r=>{
      let need=r.quantity;
      // Use dedicated supply first. Unused dedicated supply stays with its original commitment.
      const eligible=supply.filter(p=>p.product===r.product&&p.at<=Math.max(t,r.due)&&(!p.owner||p.owner===r.owner))
        .sort((a,b)=>Number(Boolean(b.owner))-Number(Boolean(a.owner))||a.at-b.at);
      for(const p of eligible){const allocated=Math.min(p.left,need);p.left-=allocated;need-=allocated;}
      // Existing hypothetical work may finish late. Avoid creating a duplicate replacement.
      for(const p of supply.filter(p=>p.product===r.product&&p.at>Math.max(t,r.due)&&(enhanced||p.at<=s.horizon)&&(!p.owner||p.owner===r.owner))){
        const allocated=Math.min(p.left,need);p.left-=allocated;need-=allocated;
      }
      return {...r,quantity:need};
    }).filter(r=>r.quantity>1e-9);
  }
  function propose(l,t,rank){
    if(l.active||!available(l,t)) return;
    const protectedSlots=s.protectedJobs.filter(j=>j.line===l.id)
      .map(j=>({start:j.from,finish:j.until})).sort((a,b)=>a.start-b.start);
    const [gap]=freeGaps(protectedSlots,t,s.horizon).gaps;
    if(gap?.start!==t) return;
    let end=t;
    while(end<gap.finish&&available(l,end)) end++;
    const {earmarked,completion}=projectProtected(t);
    const availableMaterial=id=>short(free(stock.get(id)),earmarked.get(id)??0);
    const outstanding=requirements(t,completion);
    // A conservative global gate protects known firm work even when its feasible
    // line or material opening occurs later than the optional line's opening.
    if(enhanced&&outstanding.some(req=>req.rank<rank)) return;
    for(const req of outstanding.filter(req=>rank==null||req.rank===rank)){
      if(unknownReceipt.has(req.product)) continue;
      const cap=l.capabilities.find(c=>c.product===req.product);
      const setup=cap?.transitions.find(rule=>rule.from===l.lastProduct);
      const receiptLag=enhanced?(cap?.receiptLag??0):0;
      const limit=req.rank===2?Math.min(end,req.due-receiptLag):end;
      if(!setup||setup.scrap===null||t+cap.lead>limit||setup.scrap.some(r=>r.quantity>availableMaterial(r.id))) continue;
      const materialLimit=cap.recipe.reduce((limit,r)=>r.quantity===0?limit:
        Math.min(limit,short(availableMaterial(r.id),setup.scrap.find(m=>m.id===r.id)?.quantity??0)/r.quantity),Infinity);
      const maximum=Math.min(req.quantity,short(limit-t,setup.hours)*cap.rate,materialLimit);
      const quantity=enhanced?Math.floor(maximum/cap.increment)*cap.increment:maximum;
      if(quantity<=1e-9) continue;
      const productive=Math.max(1,Math.ceil(quantity/cap.rate-1e-10));
      const until=t+Math.max(cap.lead,setup.hours+productive);
      if(until>limit) continue;
      const used=new Map(cap.recipe.map(r=>[r.id,r.quantity*quantity]));
      for(const m of setup.scrap){
        used.set(m.id,(used.get(m.id)??0)+m.quantity);scrap.set(m.id,(scrap.get(m.id)??0)+m.quantity);
        scrapCostKnown &&= stock.get(m.id).scrapCostPerUnit!=null||m.quantity===0;
        scrapCost+=m.quantity*(stock.get(m.id).scrapCostPerUnit??0);
      }
      const materials=[...used].map(([id,quantity])=>({id,quantity}));
      checked(materials.every(r=>r.quantity<=availableMaterial(r.id)+1e-9),'production exceeds unallocated material');
      useMaterials(materials);
      setupCostKnown &&= setup.cost!=null;setupCost+=setup.cost??0;
      const lot=stock.get(req.product).productionCostPerLot;
      lotCostKnown &&= lot!=null;lotCost+=lot??0;
      const job={id:`proposal-${starts.length+1}`,product:req.product,quantity,line:l.id,from:t,until,setup:setup.hours,
        productive,reason:['customer','approved-replenishment','forecast-preparation'][req.rank],requirement:req.id,protected:false,
        ...enhanced&&{receiptAt:until+receiptLag}};
      starts.push(job);l.active=job;audit('simulated start',t);return;
    }
  }
  audit('opening',0);
  for(let t=0;t<=s.horizon;t++){
    finishRuns(t);reveal(t);receive(t);ship(t);protectedStart(t);
    if(t===s.horizon) break;
    if(enhanced) for(const rank of [0,1,2]) for(const l of lines) propose(l,t,rank);
    for(const l of lines){
      if(!enhanced) propose(l,t);
      if(available(l,t)) l.capacity++;
      if(l.active&&!l.active.protected){
        const elapsed=t-l.active.from;
        if(elapsed<l.active.setup) l.setup++;
        else if(elapsed<l.active.setup+l.active.productive) l.productive++;
      }
    }
    for(const p of finished){
      p.area+=p.onHand;p.reservedArea+=reserved(p.id);p.freeArea+=free(p);
      const backlog=sum([...orders.values()].filter(o=>o.product===p.id&&o.due!==null&&o.due<=t),remaining);
      p.backorderHours+=backlog;p.peakBackorder=Math.max(backlog,p.peakBackorder);p.shortageHours+=Number(backlog>1e-9);
    }
    metricsTotals.volume+=sum(finished,p=>p.onHand*(p.volumePerUnit??0));
    metricsTotals.value+=sum(finished,p=>p.onHand*(p.valuePerUnit??0));
    audit('hour close',t);
  }
  audit('terminal',s.horizon);
  const activeOrders=[...orders.values()].filter(o=>o.total>o.fulfilled);
  const fulfilled=o=>equal(o.shipped,o.total);
  const elapsed=o=>o.due!==null&&(!enhanced||o.due<=s.horizon);
  const assessTiming=o=>elapsed(o)&&!unknownReceipt.has(o.product);
  const dated=activeOrders.filter(assessTiming);
  const orderGroups=[...new Map(activeOrders.map(o=>[o.order,activeOrders.filter(item=>item.order===o.order)])).values()];
  const datedOrders=orderGroups.filter(items=>items.every(assessTiming));
  const costsSupported=Boolean(s.policy.currency);
  const metrics={service:{lines:activeOrders.length,fulfilledLines:activeOrders.filter(fulfilled).length,orders:orderGroups.length,
    fulfilledOrders:orderGroups.filter(items=>items.every(fulfilled)).length,
    datedLines:dated.length,onTimeLines:dated.filter(o=>equal(o.onTime,o.total-o.fulfilled)).length,
    datedOrders:datedOrders.length,onTimeOrders:datedOrders.filter(items=>items.every(o=>equal(o.onTime,o.total-o.fulfilled))).length},
  products:finished.map(p=>{
    const demand=activeOrders.filter(o=>o.product===p.id), due=demand.filter(elapsed);
    const requested=sum(demand,o=>o.total-o.fulfilled), delivered=sum(demand,o=>o.shipped-o.fulfilled);
    return {product:p.id,unit:p.unit,requested,delivered,outstanding:short(requested,delivered),fillRate:ratio(delivered,requested),
      datedRequested:sum(due,o=>o.total-o.fulfilled),onTimeRate:unknownReceipt.has(p.id)?null:ratio(sum(due,o=>o.onTime),sum(due,o=>o.total-o.fulfilled)),
      ...reconciled&&{timingAssessment:unknownReceipt.has(p.id)?'unavailable-pending-receipt':'controlled'},
      late:sum(due,o=>o.late),undatedOutstanding:sum(demand.filter(o=>o.due===null),remaining),
      ...enhanced&&{lateOutstanding:sum(due.filter(o=>o.due<s.horizon),remaining),dueAtCloseOutstanding:sum(due.filter(o=>o.due===s.horizon),remaining),
        notYetDueOutstanding:sum(demand.filter(o=>o.due!==null&&o.due>s.horizon),remaining)},
      backorderQuantityHours:p.backorderHours,peakBackorder:p.peakBackorder,shortageHours:p.shortageHours,
      average:p.area/s.horizon,peak:p.peak,ending:p.onHand,free:free(p),reserved:reserved(p.id),held:p.held,
      averageFree:p.freeArea/s.horizon,averageReserved:p.reservedArea/s.horizon};
  }),production:{productiveHours:sum(lines,l=>l.productive),setupHours:sum(lines,l=>l.setup),availableHours:sum(lines,l=>l.capacity),
    utilization:capacityUnknown?null:ratio(sum(lines,l=>l.productive),sum(lines,l=>l.capacity)),
    material:[...usage].map(([id,quantity])=>({stock:id,unit:stock.get(id).unit,quantity})),
    scrap:capacityUnknown?null:[...scrap].map(([id,quantity])=>({stock:id,unit:stock.get(id).unit,quantity})),
    unresolved:requirements(s.horizon),problems},
  warehouse:{volumeUnit:s.policy.volumeUnit??null,average:s.policy.volumeUnit&&canAggregate('volumePerUnit')?metricsTotals.volume/s.horizon:null,
    peak:s.policy.volumeUnit&&canAggregate('volumePerUnit')?metricsTotals.peakVolume:null},
  finance:{currency:s.policy.currency??null,averageInventoryValue:costsSupported&&canAggregate('valuePerUnit')?metricsTotals.value/s.horizon:null,
    peakInventoryValue:costsSupported&&canAggregate('valuePerUnit')?metricsTotals.peakValue:null,
    holdingCost:costsSupported&&canAggregate('holdingPerUnitHour')?sum(finished,p=>p.area*p.holdingPerUnitHour):null,
    setupCost:costsSupported&&setupCostKnown&&!capacityUnknown?setupCost:null,
    replenishmentCost:costsSupported&&lotCostKnown&&!capacityUnknown?lotCost:null,
    scrapCost:costsSupported&&scrapCostKnown&&!capacityUnknown?scrapCost:null}};
  return {metrics,proposed:starts,outcomes,...enhanced&&{terminal:{
    work:lines.flatMap(l=>l.active?[{...l.active,line:l.id}]:[]),
    protectedStarts:s.protectedJobs.filter(j=>j.from>s.horizon),receipts:s.receipts.filter(r=>r.at>s.horizon),
    pendingProductionReceipts:pendingReceipts.filter(r=>r.at===null||r.at>s.horizon),
    ...reconciled&&{openingCustody:[...openingCustody].flatMap(([item,rows])=>rows.map(row=>({item,material:row.id,unit:row.unit,
      issued:row.quantity,used:row.used,remaining:row.quantity-row.used})))}}}};
}

function differences(a,b){
  const rows=[];
  function add(metric,x,y,direction,unit){
    const comparable=x!==null&&y!==null;
    rows.push({metric,baseline:x,forecast:y,unit,direction,delta:comparable?y-x:null,
      relative:comparable&&x!==0&&unit!=='fraction'?(y-x)/x:null,
      percentagePoints:comparable&&unit==='fraction'?(y-x)*100:null});
  }
  for(const key of ['fulfilledLines','fulfilledOrders','onTimeLines','onTimeOrders']) add(key,a.service[key],b.service[key],'higher','count');
  add('onTimeOrderRate',ratio(a.service.onTimeOrders,a.service.datedOrders),ratio(b.service.onTimeOrders,b.service.datedOrders),'higher','fraction');
  for(const [i,p] of a.products.entries()){
    const q=b.products[i];
    for(const key of ['fillRate','onTimeRate']) add(`${p.product}.${key}`,p[key],q[key],'higher','fraction');
    for(const key of ['outstanding','late','average','peak','ending','free']) add(`${p.product}.${key}`,p[key],q[key],
      ['outstanding','late'].includes(key)?'lower':'context',p.unit);
    add(`${p.product}.backorderQuantityHours`,p.backorderQuantityHours,q.backorderQuantityHours,'lower',`${p.unit}·h`);
  }
  for(const key of ['productiveHours','setupHours']) add(key,a.production[key],b.production[key],key==='setupHours'?'lower':'context','h');
  add('utilization',a.production.utilization,b.production.utilization,'context','fraction');
  for(const key of ['material','scrap']){
    if(a.production[key]===null||b.production[key]===null) continue;
    const control=new Map(a.production[key].map(row=>[row.stock,row]));
    const informed=new Map(b.production[key].map(row=>[row.stock,row]));
    for(const [id,row] of new Map([...control,...informed])) add(`${key}.${id}`,control.get(id)?.quantity??0,
      informed.get(id)?.quantity??0,key==='scrap'?'lower':'context',row.unit);
  }
  for(const key of ['average','peak']) add(`occupancy.${key}`,a.warehouse[key],b.warehouse[key],'context',a.warehouse.volumeUnit);
  for(const key of ['averageInventoryValue','peakInventoryValue','holdingCost','setupCost','replenishmentCost','scrapCost'])
    add(key,a.finance[key],b.finance[key],key.endsWith('Cost')?'lower':'context',a.finance.currency);
  return rows;
}

export function compareShadowScenarios(experiment){
  verifyShadowExperiment(experiment);
  const baseline=simulate(experiment,[]);
  const forecast=simulate(experiment,experiment.forecasts);
  const comparison=differences(baseline.metrics,forecast.metrics);
  const directional=comparison.filter(row=>row.delta!==null&&row.direction!=='context');
  const favorable=directional.filter(row=>row.direction==='higher'?row.delta>0:row.delta<0).map(row=>row.metric);
  const unfavorable=directional.filter(row=>row.direction==='higher'?row.delta<0:row.delta>0).map(row=>row.metric);
  return {experiment:experiment.id,version:experiment.version,state:'simulated',evidence:experiment.evidence,
    scope:experiment.scope,origin:experiment.origin,horizon:experiment.horizon,snapshot:experiment.snapshot,
    baselineKind:experiment.baseline,assumptions:experiment.assumptions,operational:false,
    baseline,forecast,comparison,tradeOffs:{favorable,unfavorable}};
}
