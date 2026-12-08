import {decimalCompare,decimalSubtract} from '../utils/quality-quantities.mjs';

export const demandDescriptionVersion='weekly-confirmed-demand-v1';
const dayMilliseconds=86400000;
const dateOf=day=>new Date(day*dayMilliseconds).toISOString().slice(0,10);
const dayOf=value=>typeof value==='string'?Date.parse(`${value}T00:00:00Z`)/dayMilliseconds:NaN;
const monday=day=>day-((day+3)%7+7)%7;
const add=(a,b)=>decimalSubtract(a,`-${b}`);

function localDate(asOf,zone){
  const parts=new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
    .formatToParts(new Date(asOf));
  const value=Object.fromEntries(parts.map(({type,value})=>[type,value]));
  return dayOf(`${value.year.padStart(4,'0')}-${value.month}-${value.day}`);
}

function summarize(buckets,today){
  const eligible=buckets.filter(bucket=>bucket.verified);
  const positives=eligible.filter(bucket=>decimalCompare(bucket.observed,'0')===1);
  const numeric=eligible.map(bucket=>Number(bucket.observed));
  const positiveSizes=positives.map(bucket=>Number(bucket.observed));
  const mean=sizes=>sizes.length?sizes.reduce((a,b)=>a+b,0)/sizes.length:null;
  const variability=(sizes,average)=>sizes.length>=2?
    Math.sqrt(sizes.reduce((total,size)=>total+(size-average)**2,0)/(sizes.length-1)):null;
  const average=mean(numeric),positiveAverage=mean(positiveSizes);
  const positiveSd=variability(positiveSizes,positiveAverage);
  const cv=positiveSd!==null&&positiveAverage>0?positiveSd/positiveAverage:null;
  const eligibleCount=eligible.length,positiveCount=positives.length;
  const contiguous=eligibleCount>0&&dayOf(eligible.at(-1).start)-dayOf(eligible[0].start)===7*(eligibleCount-1);
  let longestZero=0,zeroRun=0;
  for(const week of buckets){
    if(dayOf(week.start)+7>today)break;
    zeroRun=week.verified&&week.observed==='0'?zeroRun+1:0;
    longestZero=Math.max(longestZero,zeroRun);
  }
  const positions=eligible.map(bucket=>(dayOf(bucket.start)-dayOf(eligible[0].start))/7);
  const meanPosition=mean(positions);
  const slope=eligibleCount>=3&&contiguous?numeric.reduce((sum,quantity,index)=>
    sum+(positions[index]-meanPosition)*(quantity-average),0)/positions.reduce((sum,x)=>sum+(x-meanPosition)**2,0):null;

  let seasonalCorrelation=null;
  if(contiguous&&eligibleCount>=104){
    const previous=numeric.slice(0,-52),current=numeric.slice(52);
    const xMean=mean(previous),yMean=mean(current);
    let xSquares=0,ySquares=0,cross=0;
    for(let index=0;index<previous.length;index++){
      const x=previous[index]-xMean,y=current[index]-yMean;
      xSquares+=x*x;ySquares+=y*y;cross+=x*y;
    }
    if(xSquares>0&&ySquares>0)seasonalCorrelation=cross/Math.sqrt(xSquares*ySquares);
  }
  const adi=positiveCount&&contiguous?eligibleCount/positiveCount:null;
  const cvSquared=cv===null?null:cv**2;
  // Published reference cutoffs, for optional descriptive comparison only.
  const candidate=positiveCount<2||adi===null||cvSquared===null?null:
    adi<1.32?(cvSquared<0.49?'smooth':'erratic'):(cvSquared<0.49?'intermittent':'lumpy');
  const recordedPositive=buckets.filter(bucket=>decimalCompare(bucket.observed,'0')===1).map(bucket=>Number(bucket.observed));
  return {eligibleCount,positiveCount,average,positiveAverage,recordedPositiveAverage:mean(recordedPositive),
    occurrence:eligibleCount?positiveCount/eligibleCount:null,
    standardDeviation:variability(numeric,average),positiveSd,adi,cv,cvSquared,
    longestZero:eligibleCount?longestZero:null,trailingVerifiedZero:eligibleCount?zeroRun:null,
    slope,seasonalCorrelation,candidate};
}

export function describeDemand(input,unit,nativePolicy=null){
  const version=nativePolicy?'weekly-confirmed-bookings-v2':demandDescriptionVersion;
  if(input.status!=='complete')return {state:'incomplete',version,reason:input.reason};
  const today=localDate(input.snapshot.asOf,input.snapshot.zone);
  const weeks=new Map(),months=[];
  const sources=new Set();
  let undated=0,unitMismatch=0;
  let first=null,last=null;
  function touch(day){
    const start=monday(day);
    first=first===null?start:Math.min(first,start);
    last=last===null?start:Math.max(last,start);
    if(!weeks.has(start))weeks.set(start,{quantity:null,covered:new Set(),flags:new Set()});
    return weeks.get(start);
  }
  for(const row of input.native){
    if(!row.confirmedAt)continue;
    sources.add('native');
    if(row.unit!==unit){unitMismatch++;continue;}
    const date=dayOf(row.due);
    if(!Number.isFinite(date)){undated++;continue;}
    if(date>today)continue;
    const week=touch(date);
    if(row.demand===null)week.flags.add('unresolved');
    else if(decimalCompare(row.demand,'0')===1)week.quantity=add(week.quantity??'0',row.demand);
  }
  for(const row of input.imported){
    sources.add('imported');
    if(row.unit!==unit){unitMismatch++;continue;}
    const date=dayOf(row.grain==='event'?row.due:row.date);
    if(!Number.isFinite(date)){undated++;continue;}
    if(date>today)continue;
    if(row.grain==='month'){
      months.push({date:row.date,end:row.end,quantity:row.quantity,state:row.state,source:row.source});
      continue;
    }
    const week=touch(date);
    if(['missing','exceptional','censored','unknown','unfulfilled'].includes(row.state))
      week.flags.add(row.state==='unknown'||row.state==='unfulfilled'?'unresolved':row.state);
    if(['missing','censored','unknown','unfulfilled'].includes(row.state))continue;
    const quantity=row.state==='cancelled'?row.shipped:row.quantity;
    if(quantity!==null&&(row.state==='zero'||decimalCompare(quantity,'0')===1))week.quantity=add(week.quantity??'0',quantity);
    const end=dayOf(row.end);
    if(row.grain!=='event'&&row.evidence.completeness==='complete'&&end<=today)
      for(let day=date;day<end;day++)week.covered.add(day);
  }

  const authority=nativePolicy?.events.filter(event=>!event.incident)??[];
  const incidents=new Map();
  for(const event of nativePolicy?.events??[])if(event.incident&&!incidents.has(event.incident))incidents.set(event.incident,event);
  const authorityOn=day=>authority.find(event=>event.from<=day);
  const qualifying=event=>event?.zone===input.snapshot.zone&&['native_only','all_recorded'].includes(event.action);
  const eligibleFrom=dayOf(nativePolicy?.eligibleFrom);
  const earliest=[eligibleFrom,...authority.filter(qualifying).map(event=>dayOf(event.from))]
    .filter(day=>day>=eligibleFrom&&day<=today&&qualifying(authorityOn(dateOf(day))))
    .reduce((first,day)=>Math.min(first,day),Infinity);
  if(Number.isFinite(earliest)){
    touch(earliest);
    touch(today);
    sources.add('native');
  }
  if(first!==null&&(last-first)/7>8000)return {state:'incomplete',version,reason:'historyEvidenceLimit'};
  const buckets=[];
  for(let start=first;start!==null&&start<=last;start+=7){
    const week=weeks.get(start);
    const open=start+7>today;
    const flags=new Set(week?.flags);
    const interrupted=[...incidents.values()].some(event=>event.action!=='cleared'&&dayOf(event.from)<start+7&&
      (!event.through||dayOf(event.through)>=start));
    if(interrupted)flags.add('interrupted');
    const declared=!!nativePolicy&&start>=eligibleFrom&&Array.from({length:7},(_,day)=>dateOf(start+day))
      .every(day=>qualifying(authorityOn(day)));
    const healthy=!(nativePolicy?.unwitnessed||undated||unitMismatch)&&
      !['censored','unresolved','missing','interrupted'].some(flag=>flags.has(flag));
    const verified=!open&&healthy&&(declared||week?.covered.size===7&&week.quantity!==null);
    const observed=week?.quantity??(verified&&declared?'0':null);
    if(open)flags.add('partial');
    if(observed===null&&!flags.size)flags.add('missing');
    if(!verified&&observed!==null)flags.add('partial');
    buckets.push({start:dateOf(start),observed,verified:Boolean(verified),open,flags:[...flags],
      ...(nativePolicy&&{coverageBasis:interrupted?'interrupted':declared?'declared':'unknown'})});
  }
  // Unassigned evidence can affect any week, so preserve all bars and withhold
  // inference from those weeks until the evidence can be reconciled.
  if(undated||unitMismatch){
    for(const week of buckets)week.verified=false;
  }
  const metrics=summarize(buckets,today);
  const closed=buckets.filter(week=>dayOf(week.start)+7<=today).length;
  const evidence=sources.size===2?'combined':[...sources][0]??null;
  const state=undated||unitMismatch||nativePolicy?.unwitnessed?'incomplete':!evidence?'collecting':metrics.positiveCount<2?'insufficient':'available';
  return {state,version,unit,evidence,zone:input.snapshot.zone,
    period:{from:buckets[0]?.start??null,to:last===null?null:dateOf(Math.min(last+6,today))},
    buckets,metrics,coverage:{verified:metrics.eligibleCount,closed},months,undated,unitMismatch};
}

export function describeRecordedDemand(input,unit,policy){
  if(input.status!=='complete'||policy.status==='incomplete')
    return describeDemand(input.status!=='complete'?input:policy,unit,policy);
  const bookings=describeDemand({...input,imported:[],native:input.native.map(row=>({...row,due:row.booked,
    demand:row.firstConfirmed??null}))},unit,policy);
  const requirements=new Map();
  let undated='0',undatedCount=0,unresolved=0;
  for(const row of input.native){
    if(!row.confirmedAt||row.cancelled)continue;
    if(row.unit!==unit||row.ordered==null){unresolved++;continue;}
    if(!row.due){undated=add(undated,row.ordered);undatedCount++;continue;}
    requirements.set(row.due,add(requirements.get(row.due)??'0',row.ordered));
  }
  return {...bookings,basis:'registered_then_confirmed',unwitnessed:policy.unwitnessed,
    sourceState:policy.events.find(event=>!event.incident&&dayOf(event.from)<=localDate(input.snapshot.asOf,input.snapshot.zone))?.action??null,
    delivery:{dated:[...requirements].sort(([a],[b])=>a.localeCompare(b)),undated,undatedCount,unresolved},
    revisions:bookingRevisionSeries(input,unit,policy.unwitnessed),
    imports:describeImportedBookings(input,unit)};
}

function bookingRevisionSeries(input,unit,unwitnessed=0){
  const net=new Map(),events=new Map();
  const {asOf,zone}=input.snapshot;
  const cutoff=Date.parse(asOf);
  let unresolved=unwitnessed;
  function movement(day,key,amount){
    const week=events.get(day)??{start:day,confirmed:'0',increased:'0',decreased:'0',cancelled:'0'};
    week[key]=add(week[key],amount);
    events.set(day,week);
  }
  for(const row of input.native){
    if(!row.confirmedAt||Date.parse(row.confirmedAt)>cutoff)continue;
    const registration=dayOf(row.booked),confirmed=Date.parse(row.confirmedAt);
    let quantity=String(row.firstConfirmed??'');
    if(row.unit!==unit||!Number.isFinite(registration)||!Number.isFinite(confirmed)||decimalCompare(quantity,'0')!==1){unresolved++;continue;}
    const changes=[];
    let ambiguous=false,previous=confirmed;
    for(const revision of row.revisions??[]){
      if(!revision.cancel&&revision.quantity==null)continue;
      const at=Date.parse(revision.knownAt);
      if(at<confirmed||at>cutoff)continue;
      if(!Number.isFinite(at)||at<=previous){ambiguous=true;break;}
      previous=at;
      const next=revision.cancel?(row.shipments??[]).filter(ship=>Date.parse(ship.knownAt)<=at)
        .reduce((total,ship)=>add(total,ship.quantity),'0'):String(revision.quantity);
      const difference=decimalSubtract(next,quantity);
      if(difference===null||decimalCompare(next,'0')===-1||revision.cancel&&decimalCompare(next,quantity)===1){ambiguous=true;break;}
      if(difference!=='0')changes.push([dateOf(monday(localDate(at,zone))),
        revision.cancel?'cancelled':difference.startsWith('-')?'decreased':'increased',difference.replace(/^-/,'')]);
      quantity=next;
      if(revision.cancel)break;
    }
    if(ambiguous){unresolved++;continue;}
    movement(dateOf(monday(localDate(confirmed,zone))),'confirmed',String(row.firstConfirmed));
    for(const change of changes)movement(...change);
    const week=dateOf(monday(registration));
    net.set(week,add(net.get(week)??'0',quantity));
  }
  return {net:[...net].sort(([a],[b])=>a.localeCompare(b)),events:[...events.values()].sort((a,b)=>a.start.localeCompare(b.start)),unresolved};
}

function describeImportedBookings(input,unit){
  if(input.importedIncomplete)return {unresolved:null,registrations:null};
  const all=input.imported??[];
  const imports=all.filter(row=>row.dateBasis==='registration'&&
    !['amended','cancelled','fulfilled','unfulfilled'].includes(row.state));
  if(!imports.length)return {unresolved:all.length,registrations:null};
  const result=describeDemand({...input,native:[],imported:imports.map(row=>({...row,due:row.date}))},unit);
  return {unresolved:all.length-imports.length,registrations:result.coverage?
    {coverage:result.coverage,metrics:result.metrics,buckets:result.buckets,months:result.months}:null};
}
