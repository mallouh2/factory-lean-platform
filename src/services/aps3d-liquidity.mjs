import {readExactDecimal,formatExactDecimal,addExact,subtractExact,compareExact} from './aps3d-capital.mjs';
import {financialAmount,financialPeriodStart} from '../utils/financial-inputs.mjs';

const zero=readExactDecimal('0');
const money=text=>typeof text==='string'&&financialAmount.test(text)?readExactDecimal(text):null;
const date=text=>typeof text==='string'&&financialPeriodStart(text,'weekly',0)===text;
const min=(a,b)=>compareExact(a,b)<=0n?a:b;
const nonnegative=a=>compareExact(a,zero)<0n?zero:a;
const sum=entries=>entries.reduce(addExact,zero);
const cumulative=entries=>entries.every(x=>x!==null)?sum(entries):null;

function prepare({today,active,head}){
  if(!date(today)) return {status:'incomplete',missing:['timing']};
  if(!active){
    const input=head?.input;
    if(!input) return {status:'unconfigured',missing:[]};
    if(date(input.effective)&&input.effective>today) return {status:'future',missing:[]};
    if(date(input.end)&&input.end<=today) return {status:'expired',missing:[]};
    return {status:'incomplete',missing:['revision']};
  }
  const {input,revision}=active;
  const base={revision,today,currency:input?.currency,from:input?.effective,to:input?.end};
  if(!input||!Number.isSafeInteger(revision)||revision<1||active.effective_date!==input.effective||active.period_end!==input.end||
    !date(input.effective)||!date(input.end)||input.end<=input.effective) return {...base,status:'incomplete',missing:['revision']};
  if(input.effective>today) return {...base,status:'future',missing:[]};
  if(input.end<=today) return {...base,status:'expired',missing:[]};
  if(input.effective<today) return {...base,status:'stale',missing:['opening']};

  const opening=money(input.cash),reserve=money(input.reserve),budget=money(input.budget);
  const missing=new Set();
  if(!opening) missing.add('opening');
  if(!reserve) missing.add('reserve');
  if(!budget&&input.budget!==null) missing.add('budget');
  if(typeof input.currency!=='string'||!/^[A-Z]{3}$/.test(input.currency)) missing.add('currency');
  const periods=[];
  if(!['weekly','monthly'].includes(input.cadence)||!Array.isArray(input.periods)||input.periods.length>12){
    missing.add('timing');
  }else{
    const seen=new Set();
    const rows=new Map(input.periods.map(row=>[row?.start,row]));
    for(let i=0;i<12;i++){
      const start=financialPeriodStart(today,input.cadence,i);
      if(start>=input.end) break;
      const next=financialPeriodStart(today,input.cadence,i+1);
      const row=rows.get(start);
      seen.add(start);
      const inflows=money(row?.inflows),supplier=money(row?.supplier),operating=money(row?.operating);
      if(!row) missing.add('periods');
      else if(!inflows||!supplier||!operating) missing.add('amounts');
      periods.push({start,end:next<input.end?next:input.end,inflows,supplier,operating,obligations:[]});
    }
    if(periods.at(-1)?.end!==input.end) missing.add('periods');
    if(rows.size!==input.periods.length||[...rows.keys()].some(start=>!seen.has(start))) missing.add('timing');
  }
  if(!Array.isArray(input.obligations)||input.obligations.length>20) missing.add('timing');
  else for(const obligation of input.obligations){
    const amount=money(obligation?.amount);
    const period=periodFor(periods,obligation?.date);
    if(!period||!amount) missing.add('timing');
    else period.obligations.push({date:obligation.date,amount});
  }
  return {...base,opening,reserve,budget,periods,missing:[...missing]};
}

function periodFor(periods,day){
  return date(day)?periods.find(period=>period.start<=day&&day<period.end):undefined;
}

function summarize(data,datedInflows=[],payments=[]){
  const {opening,reserve,budget,missing,periods,...meta}=data;
  if(meta.status) return {...meta,missing,opening:null,reserve:null,budget:null,periods:[]};
  let balance=opening,lowest=opening,firstReserve=null,firstNegative=null;
  const complete=missing.length===0;
  const rows=periods.map(period=>{
    const {start,end}=period;
    const obligations=cumulative([period.supplier,period.operating,...period.obligations.map(row=>row.amount)]);
    const payment=sum(payments.filter(event=>start<=event.date&&event.date<end).map(event=>event.amount));
    const row={start,end,inflows:formatExactDecimal(period.inflows),obligations:formatExactDecimal(obligations),
      candidatePayments:formatExactDecimal(payment),opening:null,closing:null,minimum:null,reserveShortfall:null,fundingGap:null};
    if(!complete) return row;
    row.opening=formatExactDecimal(balance);
    // Undated obligations may occur at the period start. Undated inflows may
    // arrive after all obligations. At a shared date, expenses precede receipts.
    const incoming=datedInflows.filter(event=>start<=event.date&&event.date<end);
    const outgoing=[...period.obligations,...payments.filter(event=>start<=event.date&&event.date<end)];
    const events=[...outgoing.map(event=>({...event,credit:false})),...incoming.map(event=>({...event,credit:true}))]
      .sort((a,b)=>a.date.localeCompare(b.date)||Number(a.credit)-Number(b.credit));
    let minimum=balance;
    balance=subtractExact(balance,addExact(period.supplier,period.operating));
    minimum=min(minimum,balance);
    for(const event of events){
      balance=event.credit?addExact(balance,event.amount):subtractExact(balance,event.amount);
      minimum=min(minimum,balance);
    }
    balance=addExact(balance,subtractExact(period.inflows,sum(incoming.map(event=>event.amount))));
    lowest=min(lowest,minimum);
    const shortfall=nonnegative(subtractExact(reserve,minimum));
    const gap=nonnegative(subtractExact(zero,minimum));
    if(compareExact(shortfall,zero)>0n) firstReserve??=start;
    if(compareExact(gap,zero)>0n) firstNegative??=start;
    return {...row,closing:formatExactDecimal(balance),minimum:formatExactDecimal(minimum),
      reserveShortfall:formatExactDecimal(shortfall),fundingGap:formatExactDecimal(gap)};
  });
  const headroom=complete?nonnegative(subtractExact(lowest,reserve)):null;
  return {...meta,missing,periods:rows,opening:formatExactDecimal(opening),reserve:formatExactDecimal(reserve),
    budget:formatExactDecimal(budget),budgetConfigured:budget!==null,
    status:!complete?'incomplete':firstNegative?'negative':firstReserve?'below-reserve':'within-reserve',
    lowest:complete?formatExactDecimal(lowest):null,
    reserveShortfall:complete?formatExactDecimal(nonnegative(subtractExact(reserve,lowest))):null,
    fundingGap:complete?formatExactDecimal(nonnegative(subtractExact(zero,lowest))):null,
    firstReserve,firstNegative,cashHeadroom:formatExactDecimal(headroom),
    affordability:formatExactDecimal(headroom&&budget?min(headroom,budget):headroom)};
}

export function projectLiquidity(snapshot){
  return summarize(prepare(snapshot));
}

// Dated inflow portions require independent evidence. The advisory endpoint
// supplies hypothetical outgoing payments only.
export function compareLiquidity(snapshot,candidate,datedInflows=[]){
  const data=prepare(snapshot);
  const unavailable=(reason,baseline=summarize(data))=>({status:'unavailable',reason,baseline,candidate:null});
  if(data.status||data.missing.length) return unavailable('baseline');
  if(!Array.isArray(datedInflows)||datedInflows.length>24) return unavailable('timing');
  const incoming=[];
  const inflowIds=new Set();
  for(const entry of datedInflows){
    const amount=money(entry?.amount);
    if(typeof entry?.id!=='string'||!entry.id||inflowIds.has(entry.id)||entry.currency!==data.currency||!amount||!periodFor(data.periods,entry.date))
      return unavailable('timing');
    inflowIds.add(entry.id);
    incoming.push({...entry,amount});
  }
  if(data.periods.some(p=>compareExact(sum(incoming.filter(e=>p.start<=e.date&&e.date<p.end).map(e=>e.amount)),p.inflows)>0n))
    return unavailable('timing');
  const baseline=summarize(data,incoming);
  if(!candidate||candidate.revision!==data.revision||candidate.currency!==data.currency||!Array.isArray(candidate.payments)||candidate.payments.length>12)
    return unavailable('candidate',baseline);
  const payments=[];
  const ids=new Set();
  for(const entry of candidate.payments){
    const amount=money(entry?.amount);
    if(typeof entry?.id!=='string'||!entry.id||ids.has(entry.id)||!amount||!periodFor(data.periods,entry.date)||
      !['incremental','included'].includes(entry.coverage)) return unavailable('payment-evidence',baseline);
    ids.add(entry.id);
    if(entry.coverage==='incremental') payments.push({...entry,amount});
  }
  const incremental=sum(payments.map(event=>event.amount));
  const budgetCharge=candidate.budgetCharge===undefined?incremental:money(candidate.budgetCharge);
  if(!budgetCharge) return unavailable('candidate',baseline);
  const remainder=data.budget&&subtractExact(data.budget,budgetCharge);
  return {status:'compared',baseline,candidate:summarize({...data,budget:remainder&&nonnegative(remainder)},incoming,payments),
    incremental:formatExactDecimal(incremental),budgetShortfall:formatExactDecimal(remainder&&nonnegative(subtractExact(zero,remainder)))};
}
