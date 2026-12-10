import {exactOccupancy,fixed,nonphysical,requireEvidence,scale,verifyCapacityStudy} from './aps3c-capacity-contract.mjs';

const factorScale=scale*scale;
const order=(a,b)=>a<b?-1:a>b?1:0;
const effective=(row,at)=>row.from<=at&&at<row.until;
const key=(zone,load)=>JSON.stringify([zone,load]);
const max=(a,b)=>a>b?a:b;
const leg=(m,zone)=>m.kind==='atomic-transfer'?(m.toZone===zone?1:m.fromZone===zone?-1:0):
  m.zone!==zone?0:['inbound','transfer-in'].includes(m.kind)?1:-1;

function schedule(study,mode,events){
  const skipped=[], dated=new Map(), groups=new Map();
  for(const m of events){
    if(nonphysical.has(m.kind)||mode==='actual'&&m.classification!=='actual') continue;
    const sign=leg(m,study.scope.zone);
    const timing=m.timing;
    if(m.classification==='unsupported'||!timing){skipped.push({id:m.id,reason:'unresolved-movement-timing',sign});continue;}
    if(m.classification==='conditional'&&!['inbound','transfer-in'].includes(m.kind)){
      skipped.push({id:m.id,reason:'unconfirmed-physical-movement',sign});continue;
    }
    if(m.classification!=='actual'&&timing.earliest<study.asOf){
      skipped.push({id:m.id,reason:'unreconciled-movement-at-cutoff',sign});continue;
    }
    const at=mode==='upper'?(sign<0?timing.latest:timing.earliest):
      timing.expected??(timing.earliest===timing.latest?timing.earliest:null);
    if(!at){skipped.push({id:m.id,reason:'missing-expected-timing',sign});continue;}
    dated.set(m.id,{...m,at,sign});
  }
  for(const event of dated.values()){
    if(event.at>study.until) continue;
    const list=groups.get(event.at)??[];list.push(event);groups.set(event.at,list);
  }
  const result=[], processed=new Set();
  for(const [at,list] of [...groups].sort(([a],[b])=>order(a,b))){
    const signs=list.map(m=>m.sign);
    const sequenced=list.every(m=>Number.isSafeInteger(m.sequence))&&new Set(list.map(m=>m.sequence)).size===list.length&&
      list.every(m=>m.timing.earliest===m.timing.latest);
    if(mode!=='upper'&&!sequenced&&signs.includes(1)&&signs.includes(-1))
      return {result,skipped,failure:{at,reason:'unknown-same-time-order'}};
    // If a local departure can unlock a same-time inbound, a simple inbound-first
    // ordering may miss the peak. Require explicit ordering in that case.
    if(mode==='upper'&&!sequenced&&signs.includes(1)&&signs.includes(-1)&&list.some(m=>m.after.some(id=>dated.get(id)?.at===at)))
      return {result,skipped,failure:{at,reason:'unresolved-dependent-upper-bound'}};
    const pending=[...list].sort((a,b)=>(sequenced?a.sequence-b.sequence:b.sign-a.sign)||order(a.id,b.id));
    const batch=[];
    while(pending.length){
      const next=sequenced?(pending[0].after.every(id=>processed.has(id))?0:-1):pending.findIndex(m=>m.after.every(id=>processed.has(id)));
      if(next===-1) return {result,skipped,failure:{at,reason:'unresolved-event-dependency'}};
      const [event]=pending.splice(next,1);processed.add(event.id);batch.push(event);
    }
    result.push([at,batch]);
  }
  return {result,skipped};
}

function evaluateTimeline(study,mode,events){
  const {scope,opening,until}=study;
  const position=new Map(opening.positions.map(p=>[key(p.zone,p.load),fixed(p.quantity)]));
  const selected=schedule(study,mode,events);
  let failure=selected.failure??null;
  const frames=[];
  const boundary=new Set([opening.at,until]);
  for(const row of [...study.limits,...study.conversions]) for(const time of [row.from,row.until])
    if(time>opening.at&&time<=until) boundary.add(time);
  for(const point of study.recovery?.points??[]) boundary.add(point.at);
  if(study.recovery) boundary.add(study.recovery.deadline);
  const batches=new Map(selected.result);
  function record(at,event){
    const measurements=study.constraints.map(c=>{
      const limit=study.limits.find(r=>r.constraint===c.id&&effective(r,at));
      const missing=[];
      if(!limit) missing.push('missing-capacity-revision');
      if(limit?.coverage==='partial') missing.push('partial-capacity-coverage');
      if(opening.coverage!=='complete') missing.push('opening-incomplete');
      let subtotal=0n;
      for(const load of study.loads){
        if(c.product&&c.product!==load.product) continue;
        const quantity=position.get(key(scope.zone,load.id))??0n;
        if(quantity===0n) continue;
        const rule=study.conversions.find(r=>r.constraint===c.id&&r.product===load.product&&r.stockUnit===load.unit&&
          r.packaging===load.packaging&&effective(r,at));
        if(!rule){missing.push(`conversion:${load.id}`);continue;}
        if(rule.method==='linear') subtotal+=quantity*fixed(rule.factor);
        else {
          const pack=fixed(rule.unitsPerPackage);
          subtotal+=(quantity+pack-1n)/pack*fixed(rule.positionsPerPackage)*scale;
        }
      }
      return {constraint:c.id,revision:limit?.revision??null,subtotal,limit:limit?fixed(limit.value)*scale:null,missing};
    });
    frames.push({at,event,measurements});
  }
  function apply(event){
    const q=fixed(event.quantity);
    const isAtomic=event.kind==='atomic-transfer';
    const from=isAtomic?event.fromZone:['outbound','transfer-out'].includes(event.kind)?event.zone:null;
    const to=isAtomic?event.toZone:['inbound','transfer-in'].includes(event.kind)?event.zone:null;
    const old=from?(position.get(key(from,event.load))??0n):null;
    if(old!==null&&old<q) return false;
    if(from) position.set(key(from,event.load),old-q);
    if(to) position.set(key(to,event.load),(position.get(key(to,event.load))??0n)+q);
    return true;
  }
  for(const at of [...new Set([...boundary,...batches.keys()])].sort()){
    if(failure&&at>=failure.at) break;
    if(boundary.has(at)) record(at,null);
    for(const event of batches.get(at)??[]){
      if(!apply(event)){failure={at,event:event.id,reason:'negative-physical-balance'};break;}
      record(at,event.id);
    }
    if(failure&&at>=failure.at) break;
  }
  // A boundary is evaluated before events at that instant. Ending is the state
  // after the last included event, including events exactly at the horizon.
  const measurements=study.constraints.map(c=>summarize(c,frames,failure,selected.skipped,study));
  return {measurements,frames,skipped:selected.skipped,failure,
    complete:!failure&&selected.skipped.length===0&&measurements.length>0&&measurements.every(m=>m.complete)};
}

function summarize(c,frames,failure,skipped,study){
  const series=frames.map(frame=>({...frame.measurements.find(m=>m.constraint===c.id),at:frame.at,event:frame.event}));
  const opening=series[0],last=series.at(-1);
  const excess=row=>row.limit===null?0n:max(0n,row.subtotal-row.limit);
  let duration=0,maximum=0n,peak=opening,highestRatio=null,minHeadroom=null;
  const breach=series.find(r=>excess(r)>0n);
  for(const [index,row] of series.entries()){
    if(row.subtotal>peak.subtotal) peak=row;
    maximum=max(maximum,excess(row));
    if(row.limit!==null&&(minHeadroom===null||row.limit-row.subtotal<minHeadroom)) minHeadroom=row.limit-row.subtotal;
    if(row.limit!==null&&(!highestRatio||row.limit===0n&&row.subtotal>0n||
      highestRatio.limit!==0n&&row.limit!==0n&&row.subtotal*highestRatio.limit>highestRatio.subtotal*row.limit)) highestRatio=row;
    if(excess(row)>0n&&series[index+1]) duration+=Date.parse(series[index+1].at)-Date.parse(row.at);
  }
  const missing=[...new Set(series.flatMap(row=>row.missing))];
  const complete=!failure&&!missing.length&&!skipped.length&&last.at===study.until;
  return {id:c.id,resource:c.resource,dimension:c.dimension,unit:c.unit,mandatory:c.mandatory,complete,missing,
    opening:formatFrame(opening),peak:formatFrame(peak),current:formatFrame(series.findLast(row=>row.at<=study.asOf)),
    ending:last.at===study.until?formatFrame(last):null,firstBreach:breach?formatFrame(breach):null,
    maxExceedance:series.some(r=>r.limit!==null)?exactOccupancy(maximum):null,durationAboveMs:complete?duration:null,
    knownHeadroom:last.limit!==null?exactOccupancy(last.limit-last.subtotal):null,
    remainingCapacity:complete?exactOccupancy(last.limit-last.subtotal):null,
    minimumHeadroom:complete&&minHeadroom!==null?exactOccupancy(minHeadroom):null,highestRatio};
}

function formatFrame(row){return {at:row.at,event:row.event,occupancy:exactOccupancy(row.subtotal),
  revision:row.revision,limit:row.limit===null?null:exactOccupancy(row.limit),subtotal:row.missing.length>0};}

function recovery(study,timeline){
  const r=study.recovery;
  if(!r) return null;
  const c=timeline.measurements.find(item=>item.id===r.constraint);
  if(!c.complete||c.opening.limit===null||!c.firstBreach||c.firstBreach.at!==study.opening.at) return {state:'unavailable',revision:r.revision};
  const frames=timeline.frames.map(frame=>({at:frame.at,...frame.measurements.find(m=>m.constraint===r.constraint)}));
  const opening=frames[0];
  const openingExcess=max(0n,opening.subtotal-opening.limit);
  const violations=frames.filter(row=>{
    if(row.at>=r.deadline) return row.subtotal>row.limit;
    const point=r.points.findLast(p=>p.at<=row.at);
    return row.subtotal>fixed(point.maximum)*scale||max(0n,row.subtotal-row.limit)>openingExcess;
  });
  return {state:violations.length?'violates-trajectory':'within-supplied-trajectory',revision:r.revision,deadline:r.deadline,
    firstViolation:violations[0]?.at??null,operational:false};
}

function bindingConstraint(measurements){
  const valid=measurements.filter(m=>m.mandatory&&m.highestRatio);
  const best=valid.reduce((best,row)=>{
    if(!best) return row;
    const a=row.highestRatio,b=best.highestRatio;
    if(a.limit===0n&&a.subtotal>0n) return b.limit===0n&&b.subtotal>0n?best:row;
    if(b.limit===0n&&b.subtotal>0n) return best;
    return a.subtotal*(b.limit||1n)>b.subtotal*(a.limit||1n)?row:best;
  },null);
  return best?{id:best.id,dimension:best.dimension,unit:best.unit,at:best.highestRatio.at}:null;
}

export function evaluateCapacity(study,{candidateMovementIds=[]}={}){
  verifyCapacityStudy(study);
  requireEvidence(Array.isArray(candidateMovementIds)&&new Set(candidateMovementIds).size===candidateMovementIds.length&&
    candidateMovementIds.every(id=>study.movements.some(m=>m.id===id&&m.classification!=='actual'&&
      !nonphysical.has(m.kind)&&leg(m,study.scope.zone)===1)),
    'invalid candidate receipt identity');
  const actual=evaluateTimeline({...study,until:study.asOf},'actual',study.movements);
  const expected=evaluateTimeline(study,'expected',study.movements);
  const upper=evaluateTimeline(study,'upper',study.movements);
  const mandatory=timeline=>timeline.measurements.filter(m=>m.mandatory);
  const actualBreaches=mandatory(actual).filter(m=>m.firstBreach);
  const openingBreach=actualBreaches.some(m=>m.firstBreach.at===study.opening.at);
  const currentFrame=actual.frames.at(-1);
  const currentBreaches=!actual.failure&&currentFrame?.at===study.asOf?mandatory(actual).filter(m=>{
    const row=currentFrame.measurements.find(r=>r.constraint===m.id);
    return row.limit!==null&&row.subtotal>row.limit;
  }).map(m=>m.id):[];
  const projectedBreach=[...mandatory(expected),...mandatory(upper)].some(m=>m.firstBreach);
  const missing=[...new Set([...(study.constraints.length?[]:['missing-capacity-configuration']),
    ...mandatory(upper).flatMap(m=>m.missing),...upper.skipped.map(m=>m.reason),
    ...[actual.failure,expected.failure,upper.failure].filter(Boolean).map(f=>f.reason)])];
  const upperBound=!upper.failure&&mandatory(upper).length>0&&mandatory(upper).every(m=>m.ending&&!m.missing.length)&&
    upper.skipped.every(m=>m.sign<0);
  const status=openingBreach?'opening-breach':actualBreaches.length?'known-actual-breach':
    projectedBreach?'projected-breach':!study.constraints.length?'missing-capacity-configuration':
      (!mandatory(upper).length||missing.length||!upperBound)?'incomplete':'within-supported-scope';
  const comparison=candidateMovementIds.length?evaluateTimeline(study,'upper',study.movements.filter(m=>!candidateMovementIds.includes(m.id))):null;
  const candidateEffect=comparison&&upper.complete&&comparison.complete?upper.measurements.map(m=>{
    const a=comparison.measurements.find(row=>row.id===m.id);
    const worsens=increaseExceedance(upper,comparison,m.id);
    return {constraint:m.id,baselinePeak:a.peak.occupancy,candidatePeak:m.peak.occupancy,
      introducesBreach:!a.firstBreach&&Boolean(m.firstBreach),worsensBreach:Boolean(a.firstBreach)&&worsens};
  }):null;
  const present=({measurements,skipped,failure,complete})=>({measurements:measurements.map(({highestRatio,...row})=>row),skipped,failure,complete});
  return {version:study.version,evidenceRevision:study.id,scope:study.scope,evidence:study.evidence,status,advisoryOnly:true,
    missing,known:present(actual),expected:present(expected),conservative:{...present(upper),certifiedUpperBound:upperBound},
    currentBreaches,bindingConstraint:upperBound?bindingConstraint(upper.measurements):null,candidateReceiptImpact:candidateEffect,
    recovery:recovery(study,upper),alternatives:[]};
}

function increaseExceedance(candidate,baseline,id){
  for(const frame of candidate.frames){
    const current=frame.measurements.find(m=>m.constraint===id);
    const sameTime=baseline.frames.filter(row=>row.at===frame.at);
    const matching=sameTime.length?sameTime:[baseline.frames.findLast(row=>row.at<frame.at)].filter(Boolean);
    const peak=matching.reduce((n,row)=>{
      const m=row.measurements.find(value=>value.constraint===id);
      return m.limit===null?n:max(n,m.subtotal-m.limit);
    },0n);
    if(current.limit!==null&&max(0n,current.subtotal-current.limit)>peak) return true;
  }
  return false;
}

export function compareCapacityExceedance(study, baselineMovements) {
  verifyCapacityStudy(study);
  const baseline=evaluateTimeline(study,'upper',baselineMovements);
  const candidate=evaluateTimeline(study,'upper',study.movements);
  if(!baseline.complete||!candidate.complete) return null;
  return study.constraints.filter(c=>c.mandatory).map(c=>{
    const past=baseline.measurements.find(m=>m.id===c.id);
    const proposed=candidate.measurements.find(m=>m.id===c.id);
    return {id:c.id, baselineBreach:Boolean(past.firstBreach), candidateBreach:Boolean(proposed.firstBreach),
      worsens:increaseExceedance(candidate,baseline,c.id)};
  });
}
