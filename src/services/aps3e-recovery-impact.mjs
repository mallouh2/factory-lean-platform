import {freezeCapacityStudy,verifyCapacityStudy} from './aps3c-capacity-contract.mjs';
import {compareCapacityExceedance,evaluateCapacity} from './aps3c-occupancy.mjs';
import {inventoryAdvisory} from './aps3d-financial-advisory.mjs';
import {compareLiquidity} from './aps3d-liquidity.mjs';
import {readExactDecimal,compareExact} from './aps3d-capital.mjs';
import {formatLocalInput} from '../utils/manufacturing.mjs';

const decimal=/^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/;
const eq=(a,b)=>typeof a==='string' && typeof b==='string' && decimal.test(a) && decimal.test(b) &&
  compareExact(readExactDecimal(a),readExactDecimal(b))===0n;

export function recoveryPhysical(study, legs, plan, tied) {
  const {scope,asOf,through,physical}=study;
  if (!Array.isArray(physical?.studies)||physical.studies.length<1||physical.studies.length>3||
      !tied(physical,study)||!Array.isArray(plan.movements)||plan.movements.length>6) return {state:'unknown'};
  const pools=new Map();
  for(const row of physical.studies) {
    const base=row.study;
    verifyCapacityStudy(base);
    const key=base.scope.warehouse+'/'+base.scope.zone;
    if(pools.has(key)||base.scope.factory!==scope.factory||base.evidence!=='synthetic'||base.asOf!==asOf||
      base.until!==through||!base.constraints.some(limit=>limit.mandatory)||
      row.coverage?.study!==base.id||row.coverage.authority!=='controlled'||row.coverage.through!==asOf||
      row.coverage.from!==base.opening.at||row.coverage.horizon!==through||row.coverage.gaps?.length!==0)
      return {state:'unknown'};
    pools.set(key,base);
  }
  const expected=legs.flatMap(leg=>[
    ...(leg.kind==='recovery'?[{identity:leg.inputMovement,at:leg.start,quantity:leg.input,kind:'outbound',
      warehouse:study.source.custody.warehouse,zone:study.source.custody.zone,load:study.source.custody.load}]:[]),
    ...(leg.upper!=='0'?[{identity:leg.receiptMovement,at:leg.receipt,quantity:leg.upper,kind:'inbound',
      warehouse:leg.destination.warehouse,zone:leg.destination.zone,load:leg.destination.load}]:[])
  ]);
  const byId=new Map(plan.movements.map(row=>[row.id,row]));
  if(byId.size!==expected.length||byId.size!==plan.movements.length||
      new Set(expected.map(row=>row.identity)).size!==expected.length) return {state:'unknown'};
  for(const row of expected){
    const event=byId.get(row.identity), pool=pools.get(row.warehouse+'/'+row.zone);
    if(!pool||!tied(event,study)||event.warehouse!==row.warehouse||event.zone!==row.zone||
        event.load!==row.load||!pool.loads.some(load=>load.id===row.load&&load.product===scope.product&&load.unit===scope.unit)||
        event.kind!==row.kind||event.requirement!==scope.requirement||!eq(event.quantity,row.quantity)||
        event.timing?.earliest!==row.at||event.timing?.latest!==row.at||event.classification!=='conditional'||
        pool.movements.some(prior=>prior.id===event.id||prior.movement===event.movement)) return {state:'unknown'};
  }
  const reports=[];
  let breach=false;
  for(const [key,base] of pools.entries()){
    const {id,...input}=base;
    // Conditional issue has a supported fixed time within this hypothetical
    // route. The existing engine credits departures only in that case.
    const added=plan.movements.filter(row=>row.warehouse+'/'+row.zone===key)
      .map(row=>row.kind==='outbound'?{...row,classification:'confirmed'}:row);
    const proposed=freezeCapacityStudy({...input,movements:[...input.movements,...added]});
    const evaluation=evaluateCapacity(proposed);
    const impact=compareCapacityExceedance(proposed,base.movements);
    if(!evaluation.conservative.certifiedUpperBound||!impact) return {state:'unknown'};
    breach ||= impact.some(row=>row.candidateBreach);
    reports.push({scope:key,measurements:evaluation.conservative.measurements.map(row=>({
      measure:row.id,unit:row.unit,peak:row.peak,minimumHeadroom:row.minimumHeadroom}))});
  }
  return {state:breach?'breach':'within',reports};
}

export function recoveryFinancial(study, legs, plan, tied) {
  const {scope,asOf,through,finance,planning}=study;
  const out={capital:'unknown',cash:'unknown',reserve:'unknown',budget:'unknown',capitalChange:null,payment:null};
  if(!tied(finance,study)||!finance.settings?.active||!tied(plan.finance,study)) return out;
  const settings=finance.settings, revision=settings.active.revision;
  const {currency,budget,ceiling,end}=settings.active.input;
  if(plan.finance.settingsRevision!==revision||plan.finance.currency!==currency||
    settings.today!==formatLocalInput(asOf,planning.calendar.timezone).slice(0,10)||
    formatLocalInput(through,planning.calendar.timezone).slice(0,10)>=end) return out;
  const capitalStudy=finance.capitalStudy, candidate=plan.finance.capital;
  if(capitalStudy?.asOf===asOf&&capitalStudy.end===through&&capitalStudy.currency===currency&&
      candidate?.requirement===scope.requirement&&!candidate.replace?.length&&
      capitalStudy.ceilings?.every(row=>row.amount===ceiling)&&Array.isArray(candidate.events)&&
      candidate.events.length>0&&legs.every(leg=>leg.upper!=='0'&&candidate.events.some(row=>row.kind==='complete'&&
        row.id===leg.completionEvent&&row.at===leg.finish&&row.slice?.item===scope.product&&row.slice.unit===scope.unit&&
        eq(row.outputQuantity,leg.upper)))) {
    const recovering=legs.find(leg=>leg.kind==='recovery');
    const source=capitalStudy.events.find(row=>row.slice?.id===study.source.custody?.capitalSlice);
    const transfer=recovering&&candidate.events.find(row=>row.id===recovering.carryEvent);
    const completion=recovering&&candidate.events.find(row=>row.id===recovering.completionEvent);
    const carried=recovering&&source?.kind==='opening'&&source.slice.stage==='wip'&&source.slice.unit===scope.unit&&
      source.slice.item===scope.product&&transfer?.kind==='transfer'&&transfer.from===source.slice.id&&
      transfer.at===recovering.start&&eq(transfer.quantity,recovering.input)&&
      (completion.from===transfer.slice?.id&&eq(completion.quantity,recovering.input)||
        completion.inputs?.some(row=>row.from===transfer.slice?.id&&eq(row.quantity,recovering.input)))&&
      !candidate.events.some(row=>row.kind==='acquire'&&row.slice?.id===source.slice.id);
    const materials=legs.every(leg=>{
      const completion=candidate.events.find(row=>row.id===leg.completionEvent);
      const components=completion.inputs??[{from:completion.from,quantity:completion.quantity}];
      const applicable=leg.materials.filter(row=>row.amount[0]>0n);
      const moves=leg.materialMoves;
      return Array.isArray(moves)&&moves.length===applicable.length&&
        new Set(moves.map(row=>row.id)).size===moves.length&&
        applicable.every(row=>{
          const move=candidate.events.find(event=>event.id===moves.find(m=>m.pool===row.pool)?.id);
          const opening=capitalStudy.events.find(event=>event.slice?.id===finance.materialSlices?.[row.pool]);
          if(!move||opening?.slice.stage!=='raw'||opening.slice.unit!==row.unit||
            move.kind!=='transfer'||move.from!==opening.slice.id||move.at!==leg.start||!decimal.test(move.quantity)||
            compareExact(readExactDecimal(move.quantity),row.amount)!==0n) return false;
          return components.some(input=>input.from===move.slice?.id&&eq(input.quantity,move.quantity));
        });
    });
    if((!recovering||carried)&&materials) {
      try {
        const result=inventoryAdvisory(scope.factory,{id:scope.requirement,revision:scope.planRevision},settings,{
          revision,candidateRevision:scope.planRevision,study:capitalStudy,candidate
        },{includeDatedExposure:true});
        out.capitalChange=result.change;
        out.capitalExposure=result.maximumDatedIncrease??null;
        if(result.state==='breach') out.capital='breach';
        else if(result.change!==null&&(result.state==='within'||result.state==='unconfigured'&&ceiling===null))
          out.capital=result.state;
      } catch(error) {
        if(!(error instanceof TypeError)) throw error;
      }
    }
  }
  const {payments,budgetCharge,paymentCoverage}=plan.finance;
  if(paymentCoverage!=='all-incremental-effects'||!Array.isArray(payments)||
      !payments.every(row=>tied(row,study)&&row.origin==='additional-supported-expenditure')||
      budget!==null&&typeof budgetCharge!=='string') return out;
  const compared=compareLiquidity(settings,{revision,currency,payments,budgetCharge:budgetCharge??'0'});
  if(compared.status!=='compared') return out;
  out.cash=compared.candidate.fundingGap==='0'?'within':'breach';
  out.reserve=compared.candidate.reserveShortfall==='0'?'within':'breach';
  out.budget=budget===null?'unconfigured':compared.budgetShortfall==='0'?'within':'breach';
  out.payment={currency,incrementalCash:compared.incremental,budgetCharge:budget===null?null:budgetCharge,
    timeline:payments.filter(row=>row.coverage==='incremental').map(row=>({date:row.date,amount:row.amount}))};
  return out;
}
