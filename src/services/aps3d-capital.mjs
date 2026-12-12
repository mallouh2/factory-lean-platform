import {createHash} from 'node:crypto';

const day=86_400_000;
const stages=['transit','raw','wip','finished','other'];
const zero=[0n,1n];
const decimal=/^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/;
const ident=/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const currency=/^[A-Z]{3}$/;
const iso=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function requireThat(condition,message){
  if(!condition) throw new TypeError(message);
}
const validId=value=>typeof value==='string'&&ident.test(value);
function time(value){
  const result=typeof value==='string'&&iso.test(value)?Date.parse(value):NaN;
  requireThat(Number.isFinite(result)&&new Date(result).toISOString()===value,'explicit UTC instant required');
  return result;
}
function gcd(a,b){
  while(b) [a,b]=[b,a%b];
  return a<0n?-a:a;
}
function ratio(n,d){
  const divisor=gcd(n,d)*(d<0n?-1n:1n);
  return [n/divisor,d/divisor];
}
function value(input){
  requireThat(typeof input==='string'&&decimal.test(input),'exact decimal text required');
  const [whole,part='']=input.split('.');
  return ratio(BigInt(whole+part),10n**BigInt(part.length));
}
const add=(a,b)=>ratio(a[0]*b[1]+b[0]*a[1],a[1]*b[1]);
const sub=(a,b)=>add(a,[-b[0],b[1]]);
const mul=(a,b)=>ratio(a[0]*b[0],a[1]*b[1]);
const div=(a,b)=>ratio(a[0]*b[1],a[1]*b[0]);
const compare=(a,b)=>sub(a,b)[0];
const sum=values=>values.reduce(add,zero);
const integer=n=>[BigInt(n),1n];
const positive=a=>a[0]>0n;
const maximum=(a,b)=>compare(a,b)>0n?a:b;
const stamp=n=>new Date(n).toISOString();
function exact(a){
  if(a===null) return null;
  let denominator=a[1];
  for(const factor of [2n,5n]) while(denominator%factor===0n) denominator/=factor;
  if(denominator!==1n) return `${a[0]}/${a[1]}`;
  const negative=a[0]<0n;
  const n=negative?-a[0]:a[0];
  let remainder=n%a[1], tail='';
  while(remainder){
    remainder*=10n;
    tail+=remainder/a[1];
    remainder%=a[1];
  }
  return `${negative?'-':''}${n/a[1]}${tail?'.'+tail:''}`;
}
export {value as readExactDecimal,exact as formatExactDecimal,add as addExact,sub as subtractExact,compare as compareExact};
function canonical(input){
  if(Array.isArray(input)) return input.map(canonical);
  if(input&&typeof input==='object'){
    requireThat(Object.getPrototypeOf(input)===Object.prototype,'use plain evidence objects');
    return Object.fromEntries(Object.keys(input).sort().map(key=>[key,canonical(input[key])]));
  }
  requireThat(input===null||typeof input==='string'||typeof input==='boolean'||Number.isSafeInteger(input),'invalid evidence value');
  return input;
}
const digest=input=>createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');

function ref(record){
  return validId(record?.source)&&validId(record?.revision);
}
function supported(record,scope,asOf){
  return ref(record)&&record.factory===scope&&time(record.availableAt)<=asOf;
}
function recognized(cost,event,study){
  if(!cost||!supported(cost,study.factory,study.asOf)||!validId(cost.approval)) return null;
  const recognition=time(cost.recognizedAt);
  requireThat(typeof cost.currency==='string'&&currency.test(cost.currency),'invalid original currency');
  if(event.kind==='opening'?recognition>event.at:recognition!==event.at) return null;
  if(!rateStatus(cost,recognition,study.asOf)) return null;
  const amount=cost.basis==='per-stock-unit'&&event.kind==='opening'?mul(value(cost.amount),value(event.quantity)):value(cost.amount);
  if(cost.currency===study.currency){
    requireThat(!cost.fx,'unexpected FX for base currency');
    return amount;
  }
  const fx=cost.fx;
  if(!fx||!supported(fx,study.factory,study.asOf)||!validId(fx.approval)||fx.originalCurrency!==cost.currency||
    fx.baseCurrency!==study.currency||fx.direction!=='base-per-original'||time(fx.recognizedAt)!==recognition||
    !rateStatus(fx,recognition,study.asOf)) return null;
  const rate=value(fx.rate);
  requireThat(positive(rate),'positive FX rate required');
  return mul(amount,rate);
}
function rateStatus(record,recognition,asOf){
  if(record.status==='actual') return recognition<=asOf&&time(record.availableAt)>=recognition;
  if(record.status!=='estimate') return false;
  const start=time(record.validFrom),end=time(record.expiresAt);
  return start<=recognition&&recognition<end&&asOf<end;
}
function interval(input){
  requireThat(validId(input.factory)&&typeof input.currency==='string'&&currency.test(input.currency),'factory and base currency required');
  const start=time(input.start),asOf=time(input.asOf),end=time(input.end);
  requireThat(start<=asOf&&asOf<=end&&end>start&&end-start<=90*day,'invalid bounded horizon');
  return {factory:input.factory,currency:input.currency,start,asOf,end};
}
function compareTime(a,b){
  return a.at-b.at||a.order-b.order;
}
function studyEvents(events,study){
  const ids=new Set(),claims=new Set(),steps=new Set();
  return events.map(event=>{
    const at=time(event.at),key=`${at}/${event.order}`;
    requireThat(validId(event.id)&&!ids.has(event.id)&&validId(event.claim)&&!claims.has(event.claim),'duplicate or missing event identity');
    requireThat(Number.isSafeInteger(event.order)&&event.order>=0&&!steps.has(key),'ambiguous event order');
    requireThat(event.factory===study.factory&&ref(event)&&at>=study.start&&at<=study.end,'event outside factory or horizon');
    requireThat(event.state===(at<=study.asOf?'actual':'projected'),'event conflicts with availability cutoff');
    requireThat(event.kind!=='opening'||at===study.start,'opening belongs at start');
    requireThat(event.state!=='actual'||time(event.availableAt)>=at,'actual event predates its occurrence');
    ids.add(event.id);claims.add(event.claim);steps.add(key);
    return {...event,at};
  }).sort(compareTime);
}

function openPosition(event,output,book,used,quantity,cost,roots){
  requireThat(validId(output.id)&&!used.has(output.id)&&validId(output.item)&&validId(output.pool)&&validId(output.unit)&&
    stages.includes(output.stage)&&positive(quantity),'invalid or previously recognized inventory slice');
  if(output.stage==='other') requireThat(validId(output.classification),'other inventory classification required');
  if(output.stage==='wip') requireThat(validId(output.run),'WIP requires a run identity');
  used.add(output.id);
  book.set(output.id,{...output,quantity,cost,roots,ownership:event.ownership});
}
function owned(event,study){
  const record=event.ownership;
  if(!record||!supported(record,study.factory,study.asOf)||!validId(record.approval)||time(record.effectiveAt)>event.at) return 'unknown';
  return ['owned','external'].includes(record.state)?record.state:'unknown';
}
function remove(event,book,study){
  const position=book.get(event.from);
  const quantity=value(event.quantity);
  requireThat(position&&positive(quantity)&&compare(quantity,position.quantity)<=0n,'invalid available source quantity');
  let cost=position.cost;
  if(event.method==='moving-weighted-average'){
    const method=study.costing;
    requireThat(method?.method===event.method&&supported(method,study.factory,study.asOf)&&validId(method.approval)&&
      method.pools.includes(position.pool)&&position.ownership==='owned'&&['raw','finished'].includes(position.stage),
      'unsupported weighted-average authorization');
    const pool=[...book.values()].filter(slice=>slice.pool===position.pool);
    requireThat(pool.every(slice=>['stage','item','unit','ownership'].every(key=>slice[key]===position[key])),
      'incompatible weighted-average pool');
    const roots=[...new Set(pool.flatMap(slice=>slice.roots))].sort();
    const unitCost=pool.some(slice=>slice.cost===null)?null:div(sum(pool.map(slice=>slice.cost)),sum(pool.map(slice=>slice.quantity)));
    for(const slice of pool){
      slice.cost=unitCost===null?null:mul(unitCost,slice.quantity);
      slice.roots=roots;
    }
    cost=position.cost;
  }else requireThat(event.method===undefined||event.method==='specific-lineage','unsupported costing method');
  const allocated=cost===null?null:mul(cost,div(quantity,position.quantity));
  const remaining=sub(position.quantity,quantity);
  if(positive(remaining)){
    position.quantity=remaining;
    position.cost=cost===null?null:sub(cost,allocated);
  }else book.delete(event.from);
  return {...position,quantity,cost:allocated};
}

function apply(event,book,used,study,gaps,changes,unavailable){
  const from=event.inputs?.map(input=>input.from)??(event.from?[event.from]:[]);
  if(!supported(event,study.factory,study.asOf)){
    gaps.add(`unavailable-event:${event.id}`);
    if(event.slice) unavailable.add(event.slice.id);
    return;
  }
  if(from.some(id=>unavailable.has(id))){
    gaps.add(`unavailable-input:${event.id}`);
    if(event.slice) unavailable.add(event.slice.id);
    return;
  }
  if(event.kind==='opening'||event.kind==='acquire'){
    const ownership=owned(event,study);
    const cost=ownership==='owned'?recognized(event.cost,event,study):null;
    requireThat(cost===null||cost[0]>=0n,'negative acquisition or opening cost');
    if(event.from){
      const previous=book.get(event.from);
      requireThat(event.kind==='acquire'&&ownership==='owned'&&previous&&previous.ownership!=='owned'&&
        previous.item===event.slice.item&&previous.unit===event.slice.unit,'invalid ownership recognition transition');
      remove({...event,method:'specific-lineage'},book,study);
    }
    openPosition({ownership},event.slice,book,used,value(event.quantity),cost,[event.id]);
    changes.push({id:event.id,kind:event.kind,amount:ownership==='external'?zero:cost});
    return;
  }
  if(event.kind==='evidenceGap'){
    gaps.add(`unresolved-adjustment:${event.id}`);
    return;
  }
  if(event.kind==='custody'){
    requireThat(book.has(event.from),'unknown custody slice');
    return;
  }
  if(event.kind==='complete'){
    const inputs=event.inputs??[{from:event.from,quantity:event.quantity}];
    const target=event.slice;
    requireThat(inputs.length>0&&inputs.length<=30&&new Set(inputs.map(input=>input.from)).size===inputs.length&&
      target.stage==='finished'&&validId(target.run)&&validId(event.classification),'classified completion and distinct inputs required');
    const components=inputs.map(input=>remove({...input,method:'specific-lineage'},book,study));
    requireThat(components.every(slice=>slice.stage==='wip'&&slice.run===target.run&&slice.ownership==='owned'),
      'completion requires components owned by the same run');
    const total=components.some(slice=>slice.cost===null)?null:sum(components.map(slice=>slice.cost));
    const roots=[...new Set(components.flatMap(slice=>slice.roots))].sort();
    openPosition({ownership:'owned'},target,book,used,value(event.outputQuantity),total,roots);
    changes.push({id:event.id,kind:event.kind,amount:zero});
    return;
  }
  if(event.kind==='transfer'||event.kind==='derecognize'){
    const current=book.get(event.from);
    requireThat(current,'unknown source slice');
    if(event.kind==='derecognize'&&(current.ownership!=='owned'||owned(event,study)!=='external')){
      gaps.add(`unverified-ownership-exit:${event.id}`);
      return;
    }
    if(event.kind==='derecognize'&&!validId(event.classification)){
      gaps.add(`unclassified-exit:${event.id}`);
      return;
    }
    const slice=remove(event,book,study);
    if(event.kind==='derecognize'){
      changes.push({id:event.id,kind:event.kind,amount:slice.cost===null?null:sub(zero,slice.cost)});
      return;
    }
    const target=event.slice;
    const transition=`${slice.stage}/${target.stage}`;
    requireThat(slice.stage===target.stage||['transit/raw','transit/finished','raw/wip'].includes(transition),
      'unsupported internal transition');
    requireThat(slice.item===target.item&&slice.unit===target.unit,'transfer changes product or unit');
    if(slice.stage==='wip') requireThat(slice.run===target.run,'WIP transfer changes the run');
    openPosition({ownership:slice.ownership},target,book,used,slice.quantity,slice.cost,slice.roots);
    changes.push({id:event.id,kind:event.kind,amount:zero});
    return;
  }
  requireThat(['conversion','adjust'].includes(event.kind),'unsupported economic event');
  const slice=book.get(event.from);
  requireThat(slice&&(event.kind!=='conversion'||slice.stage==='wip'),'invalid cost target');
  const amount=validId(event.classification)&&slice.ownership==='owned'?recognized(event.cost,event,study):null;
  if(amount===null){
    gaps.add(`unsupported-cost-change:${event.id}`);
    return;
  }
  requireThat(event.kind!=='conversion'||amount[0]>=0n,'negative conversion cost');
  if(slice.cost!==null){
    const adjusted=add(slice.cost,amount);
    requireThat(adjusted[0]>=0n,'adjustment leaves negative inventory value');
    slice.cost=adjusted;
    slice.roots=[...slice.roots,event.id];
  }else if(!positive(amount)) gaps.add(`unresolved-cost-basis:${event.id}`);
  changes.push({id:event.id,kind:event.kind,amount});
}

function ceilings(input,study){
  const times=new Set();
  return input.map(record=>{
    const at=time(record.at);
    const amount=value(record.amount);
    const transitionDays=record.transitionDays??7;
    requireThat(supported(record,study.factory,study.asOf)&&validId(record.approval)&&record.currency===study.currency&&
      amount[0]>=0n&&Number.isInteger(transitionDays)&&transitionDays>=0&&transitionDays<=365&&at<=study.end&&!times.has(at),
      'unsupported or conflicting capital ceiling');
    times.add(at);
    return {...record,at,amount,transitionDays};
  }).sort(compareTime);
}

function positionValues(book,gaps,at,order,ceiling){
  const valuesByStage=Object.fromEntries(stages.map(stage=>[stage,zero]));
  const incomplete=new Set();
  const missing=new Set(gaps);
  for(const slice of book.values()){
    if(slice.ownership==='external') continue;
    if(slice.cost===null){
      missing.add(`${slice.ownership==='owned'?'unknown-cost':'unknown-ownership'}:${slice.id}`);
      incomplete.add(slice.stage);
    }else valuesByStage[slice.stage]=add(valuesByStage[slice.stage],slice.cost);
  }
  const known=sum(Object.values(valuesByStage));
  const total=missing.size===0?known:null;
  const headroom=ceiling&&total!==null?sub(ceiling.amount,total):null;
  const knownExcess=ceiling&&gaps.size===0?maximum(zero,sub(known,ceiling.amount)):null;
  const status=!ceiling?'unconfigured':knownExcess&&positive(knownExcess)?'breach':headroom===null?'unknown':'within';
  return {at,order,known,total,headroom,knownExcess,status,missing:[...missing].sort(),
    byStage:Object.fromEntries(stages.map(stage=>[stage,gaps.size||incomplete.has(stage)?null:exact(valuesByStage[stage])])),
    ceiling:ceiling?{amount:exact(ceiling.amount),effectiveAt:stamp(ceiling.at),revision:ceiling.revision,
      transitionDays:ceiling.transitionDays,transitionUntil:stamp(ceiling.at+ceiling.transitionDays*day)}:null};
}

function showPoint(point){
  return {...point,at:stamp(point.at),known:exact(point.known),total:exact(point.total),headroom:exact(point.headroom),knownExcess:exact(point.knownExcess)};
}
function summarize(points,study){
  let peak=points[0],area=zero,firstBreach=null,maximumExcess=null,breachMs=0,complete=true,conclusive=true,minimumHeadroom=null;
  for(const [index,point] of points.entries()){
    const elapsed=(points[index+1]?.at??point.at)-point.at;
    complete&&=point.total!==null;
    conclusive&&=point.headroom!==null;
    if(point.total!==null){
      if(peak.total===null||compare(point.total,peak.total)>0n) peak=point;
      area=add(area,mul(point.total,integer(elapsed)));
    }
    if(point.status==='breach'){
      firstBreach??=point.at;
      breachMs+=elapsed;
    }
    if(point.knownExcess!==null) maximumExcess=maximum(maximumExcess??zero,point.knownExcess);
    if(point.headroom!==null&&(minimumHeadroom===null||compare(point.headroom,minimumHeadroom)<0n)) minimumHeadroom=point.headroom;
  }
  const current=points.findLast(point=>point.at===study.asOf);
  const opening=points[0];
  const last=points.at(-1);
  return {advisoryOnly:true,currency:study.currency,opening:showPoint(opening),current:showPoint(current),ending:showPoint(last),
    peak:complete?{value:exact(peak.total),at:stamp(peak.at)}:null,
    average:complete?exact(div(area,integer(study.end-study.start))):null,
    status:firstBreach!==null?'breach':conclusive?'within':points.some(point=>point.ceiling)?'unknown':'unconfigured',
    minimumHeadroom:conclusive?exact(minimumHeadroom):null,
    firstBreach:firstBreach===null?null:stamp(firstBreach),openingBreach:opening.status==='breach',
    maximumExcess:conclusive?exact(maximumExcess):null,supportedExcessLowerBound:exact(maximumExcess),
    breachMs:conclusive?breachMs:null,supportedBreachMs:breachMs,
    missing:[...new Set(points.flatMap(point=>point.missing))].sort(),points:points.map(showPoint)};
}

function evaluate(input){
  const study={...interval(input),costing:input.costing};
  requireThat(Array.isArray(input.events)&&input.events.length<=300&&Array.isArray(input.ceilings)&&input.ceilings.length<=30,
    'invalid valuation event bounds');
  const events=studyEvents(input.events,study);
  const limits=ceilings(input.ceilings,study);
  const complete=supported(input.coverage,study.factory,study.asOf)&&validId(input.coverage.approval)&&
    input.coverage.scope==='whole-factory'&&input.coverage.complete===true&&time(input.coverage.start)<=study.start&&
    time(input.coverage.end)>=study.end;
  const gaps=new Set(complete?[]:['incomplete-factory-coverage']);
  const book=new Map(),used=new Set(),unavailable=new Set(),changes=[],points=[];
  let ceiling=null,i=0,j=0;
  const times=[...new Set([study.start,study.asOf,study.end,...events.map(event=>event.at),
    ...limits.filter(limit=>limit.at>=study.start).map(limit=>limit.at)])].sort((a,b)=>a-b);
  for(const at of times){
    while(j<limits.length&&limits[j].at<=at) ceiling=limits[j++];
    // All openings describe one opening balance. Later events at a common instant
    // use the supplied order and can breach a ceiling even for zero elapsed time.
    while(at===study.start&&events[i]?.at===at&&events[i]?.kind==='opening') apply(events[i++],book,used,study,gaps,changes,unavailable);
    requireThat(at!==study.start||!events.slice(i).some(event=>event.kind==='opening'),'openings must precede other events');
    const firstPoint=points.length, previousGaps=gaps.size;
    points.push(positionValues(book,gaps,at,-1,ceiling));
    while(events[i]?.at===at){
      const event=events[i++];
      apply(event,book,used,study,gaps,changes,unavailable);
      points.push(positionValues(book,gaps,at,event.order,ceiling));
    }
    if(gaps.size>previousGaps){
      // An unresolved same-instant event may offset an apparent policy breach.
      // Earlier instants keep their supported status and elapsed duration.
      for(const point of points.slice(firstPoint,-1)){
        point.total=null;
        point.headroom=null;
        point.knownExcess=null;
        point.status=ceiling?'unknown':'unconfigured';
        point.missing=[...new Set([...point.missing,...gaps])].sort();
        point.byStage=Object.fromEntries(stages.map(stage=>[stage,null]));
      }
    }
  }
  return {points,summary:{...summarize(points,study),
    changes:changes.map(change=>({...change,amount:exact(change.amount)})),
    positions:[...book.values()].map(slice=>({...slice,quantity:exact(slice.quantity),cost:exact(slice.cost)}))}};
}

function canonicalStudy(input){
  requireThat(Array.isArray(input.events)&&input.events.length<=300&&Array.isArray(input.ceilings)&&input.ceilings.length<=30,
    'invalid valuation event bounds');
  const byTime=(a,b)=>a.at.localeCompare(b.at)||(a.order??0)-(b.order??0);
  return {...input,events:input.events.toSorted(byTime),ceilings:input.ceilings.toSorted(byTime)};
}

export function assessInventoryCapital(input){
  const study=canonicalStudy(input);
  return {...evaluate(study).summary,version:'aps3d-capital-v1',studyId:digest(study)};
}

function stateAt(points,at,order=Infinity){
  return points.findLast(point=>point.at<at||(point.at===at&&point.order<=order));
}

function boundaries(base,candidate){
  return [...new Map([...base,...candidate].map(({at,order})=>[`${at}/${order}`,{at,order}])).values()].sort(compareTime);
}

function recoveryResult(recovery,base,candidate,study,path){
  if(!recovery) return {state:'inactive'};
  const deadline=time(recovery.deadline);
  requireThat(recovery.kind==='controlled-non-worsening'&&supported(recovery,study.factory,study.asOf)&&validId(recovery.approval)&&
    deadline>study.asOf&&deadline<=study.end,'invalid controlled recovery');
  let unknown=false;
  for(const {at,order} of [...path,{at:deadline,order:Infinity}].filter(point=>point.at>=study.asOf).sort(compareTime)){
    const baseline=stateAt(base,at,order);
    const projected=stateAt(candidate,at,order);
    // The deadline applies after all events at its instant, and at each later boundary.
    if((at>deadline||(at===deadline&&order===Infinity))&&projected.status==='breach')
      return {state:'fails',at:stamp(at),reason:'overage-at-deadline'};
    if(projected.headroom===null||baseline.headroom===null){unknown=true;continue;}
    if(compare(projected.knownExcess,baseline.knownExcess)>0n)
      return {state:'fails',at:stamp(at),reason:'worsens-recovery'};
  }
  return {state:unknown?'unknown':'passes',deadline:stamp(deadline)};
}

export function compareInventoryCapital(input,candidate){
  const study=canonicalStudy(input);
  const scope=interval(study);
  const {requirement,events:added,replace=[]}=candidate;
  requireThat(candidate.factory===scope.factory&&supported(candidate,scope.factory,scope.asOf)&&validId(requirement)&&
    Array.isArray(added)&&added.length<=50&&Array.isArray(replace)&&replace.length<=50&&new Set(replace).size===replace.length,
    'invalid candidate scope or evidence');
  const targets=replace.map(id=>study.events.find(event=>event.id===id));
  requireThat(targets.every(event=>event?.state==='projected'&&event.requirement===requirement&&time(event.at)>scope.asOf),
    'candidate can replace only its own independently supported projected events');
  requireThat(targets.every(event=>added.some(next=>next.claim===event.claim)||
    (validId(candidate.withdrawalApproval)&&candidate.withdrawals?.includes(event.claim))),
    'removing a projected claim requires an evidenced replacement or approved withdrawal');
  requireThat(added.every(event=>event?.state==='projected'&&event.requirement===requirement&&time(event.at)>scope.asOf&&
    event.kind!=='opening'&&supported(event,scope.factory,scope.asOf)),'unattributed candidate events');
  const base=evaluate(study);
  const candidateStudy=canonicalStudy({...study,events:[...study.events.filter(event=>!replace.includes(event.id)),...added]});
  const trial=evaluate(candidateStudy);
  const baselinePeak=base.summary.peak, candidatePeak=trial.summary.peak;
  const peak=points=>points.reduce((largest,point)=>maximum(largest,point.total),zero);
  const ending=baselinePeak&&candidatePeak?sub(trial.points.at(-1).total,base.points.at(-1).total):null;
  const exposure=baselinePeak&&candidatePeak?sub(peak(trial.points),peak(base.points)):null;
  const path=boundaries(base.points,trial.points);
  const maxIncrease=exposure===null?null:path.reduce((current,{at,order})=>maximum(current,
    sub(stateAt(trial.points,at,order).total,stateAt(base.points,at,order).total)),zero);
  return {version:'aps3d-capital-comparison-v1',id:digest({study,candidate:{...candidate,events:added.toSorted((a,b)=>a.id.localeCompare(b.id)),replace:[...replace].sort()}}),
    advisoryOnly:true,currency:scope.currency,baseline:base.summary,candidate:trial.summary,peakChange:exact(exposure),
    maximumDatedIncrease:exact(maxIncrease),endingChange:exact(ending),recovery:recoveryResult(candidate.recovery,base.points,trial.points,scope,path)};
}
