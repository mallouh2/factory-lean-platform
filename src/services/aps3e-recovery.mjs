import {createHash} from 'node:crypto';
import {reconcileDemandCoverage} from './aps3a-coverage.mjs';
import {addExact,compareExact,formatExactDecimal,readExactDecimal,subtractExact} from './aps3d-capital.mjs';
import {capableLines,workingCalendar,workingSegments} from '../utils/planning.mjs';
import {recoveryFinancial,recoveryPhysical} from './aps3e-recovery-impact.mjs';

const version='aps3e-recovery-v1';
const identity=['factory','product','unit','order','recording','lot','group','requirement','planRevision','qualityRevision'];
const units=['meter','kg','piece'];
const exact=readExactDecimal, fmt=formatExactDecimal, zero=exact('0');
const amount=value=>typeof value==='string'&&/^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/.test(value);
const text=value=>typeof value==='string'&&value.trim().length>0;
const utc=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const quantity=(value,unit)=>amount(value)&&(unit!=='piece'||exact(value)[1]===1n);
const positive=value=>amount(value)&&exact(value)[0]>0n;
const within=(a,b)=>compareExact(a,b)<=0n;
const min=(a,b)=>within(a,b)?a:b;
const sum=values=>values.reduce((total,value)=>addExact(total,exact(value)),zero);
const multiply=([n,d],[a,b])=>[n*a,d*b];
const count=([n,d],[a,b])=>n*b/(d*a);
const stepQuantity=(steps,[n,d])=>[steps*n,d];
const bounded=(rows,size)=>Array.isArray(rows)&&rows.length<=size;
const unique=(rows,key='id')=>rows.every(row=>text(row?.[key]))&&new Set(rows.map(row=>row[key])).size===rows.length;
const same=(a,b)=>identity.every(key=>a?.[key]===b[key]);
const tied=(row,study)=>same(row,study.scope)&&text(row.source)&&text(row.revision)&&
  utc(row.availableAt)&&row.availableAt<=study.asOf;
const overlap=(a,b)=>a.start<b.finish&&b.start<a.finish;
const plans=['no-action','recovery','replacement','combined'];

function canonical(value){
  if(Array.isArray(value)) return Object.freeze(value.map(canonical));
  if(value&&Object.getPrototypeOf(value)===Object.prototype)
    return Object.freeze(Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])));
  if(value===null||typeof value==='string'||typeof value==='boolean'||Number.isSafeInteger(value)) return value;
  throw new RangeError('unsupported recovery snapshot value');
}

const hash=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

export function freezeRecoveryStudy(input) {
  const {scope,asOf,through,candidates}=input;
  if(!scope||!identity.every(key=>text(scope[key]))||!units.includes(scope.unit)||
    !utc(asOf)||!utc(through)||asOf>=through||Date.parse(through)-Date.parse(asOf)>90*86400000||
    !bounded(candidates,3)||!unique(candidates,'kind')||
    !candidates.every(row=>plans.slice(1).includes(row.kind)&&bounded(row.legs,2)))
    throw new RangeError('invalid bounded recovery scope');
  const study=canonical({...input,version,evidenceClass:'controlled-study'});
  return Object.freeze({...study,id:hash(study)});
}

function sourceAvailability(study) {
  const {source,scope}=study;
  const fail=reason=>({state:'unsupported',reason,available:null});
  if(!tied(source,study)||!text(source.run)||!text(source.recordingRevision)||
    !['unfinished','rejected','scrap'].includes(source.kind)) return fail('source-lineage');
  if(source.kind==='scrap') return {state:'excluded',reason:'irrecoverable-scrap',available:'0'};
  const {custody,quality,debits}=source;
  if(!tied(custody,study)||custody.state!=='controlled-in-custody'||
    ![custody.warehouse,custody.zone,custody.load].every(text)||
    ![source.initial,custody.available].every(value=>quantity(value,scope.unit))||
    !bounded(debits,100)||!unique(debits,'physicalClaim')||!unique(debits)||
    !debits.every(row=>tied(row,study)&&quantity(row.quantity,scope.unit)&&
      ['completed','committed','protected','disposed','other'].includes(row.kind)))
    return fail('source-custody-and-quantity');
  const committed=debits.filter(row=>row.kind==='committed');
  if(!unique(committed,'work')) return fail('source-commitment-identity');
  const physicalUsed=sum(debits.filter(row=>['completed','disposed','other'].includes(row.kind)).map(row=>row.quantity));
  if(!within(physicalUsed,exact(source.initial))||
    compareExact(subtractExact(exact(source.initial),physicalUsed),exact(custody.available))!==0n)
    return fail('source-quantity-reconciliation');
  const reserved=sum(debits.filter(row=>['committed','protected'].includes(row.kind)).map(row=>row.quantity));
  if(!within(reserved,exact(custody.available))) return fail('source-quantity-reconciliation');
  const available=fmt(subtractExact(exact(custody.available),reserved));
  const physical={path:source.kind,available,custody:custody.available,
    committed:fmt(sum(committed.map(row=>row.quantity))),authorityRevision:quality?.revision??null};
  if(!tied(quality,study)||quality.revision!==scope.qualityRevision||
    !text(quality.approval)||!text(quality.route)||quality.appliedRevision!==quality.revision||
    quality.hold!==false||quality.reconciliationPending!==false||
    quality.disposition!==(source.kind==='unfinished'?'completion-eligible':'rework-authorized'))
    return {...physical,state:'unsupported',reason:'quality-disposition-or-hold'};
  if(!quantity(quality.available,scope.unit)||!within(exact(quality.available),exact(custody.available)))
    return {...physical,state:'unsupported',reason:'quality-quantity-scope'};
  const qualityFree=subtractExact(exact(quality.available),reserved);
  const free=qualityFree[0]>0n?fmt(min(exact(available),qualityFree)):'0';
  return {...physical,state:free==='0'?'excluded':'conditional',available:free,route:quality.route,
    reason:free==='0'?'no-uncommitted-source-quantity':null};
}

function sharedDemand(study) {
  const {scope,coverage}=study;
  const missing=reason=>({state:'unknown',reason,remaining:null});
  if(!tied(coverage,study)||coverage.input?.asOf!==study.asOf||coverage.input.product?.id!==scope.product||
    coverage.input.product?.unit!==scope.unit||!bounded(coverage.input.demand,100)||
    !unique(coverage.input.demand)||!bounded(coverage.input.links,500)||!bounded(coverage.incoming,100)||
    !unique(coverage.incoming,'item')||!coverage.input.stock||
    ![coverage.input.items,coverage.input.events,coverage.input.purchased].every(Array.isArray))
    return missing('requirement-coverage');
  const result=reconcileDemandCoverage(coverage.input);
  const order=result.orders?.find(row=>row.id===scope.requirement);
  if(result.status!=='ready'||!order||result.net===null||result.otherUnits||
    !tied(coverage.customer,study)||!text(coverage.customer.approval)||!utc(coverage.customer.due)||
    coverage.customer.due>study.through||!['partial','complete'].includes(coverage.customer.shipmentMode)||
    (!order.partialRelease&&coverage.customer.shipmentMode==='partial')||
    (coverage.customer.shipmentMode==='complete'&&coverage.customer.otherLines!=='ready-by-due'))
    return missing('verified-stock-first-requirement-and-delivery');
  if(result.orders.length>1&&(!text(coverage.customer.allocationAuthority)||
      compareExact(exact(result.categories.other),zero)>0n)) return missing('shared-customer-allocation');
  const linked=order.links;
  if(linked.length!==coverage.incoming.length||!linked.every(link=>{
    const row=coverage.incoming.find(value=>value.item===link.item);
    const supply=result.supply.find(value=>value.id===link.item);
    if(!tied(row,study)||row.item===scope.lot||!utc(row.receipt)||row.receipt<study.asOf||
      row.receipt>study.through||!['active','scheduled'].includes(supply?.state)||
      !quantity(row.quantity,scope.unit)||compareExact(exact(row.quantity),exact(link.quantity))!==0n||
      !within(exact(row.quantity),exact(supply.covered))) return false;
    return coverage.input.links.filter(value=>value.item===link.item).length===1;
  })) return missing('dated-existing-incoming-or-shared-allocation');
  const prior=coverage.incoming.filter(row=>study.source.debits?.some(debit=>debit.work===row.item));
  if(prior.some(row=>row.originLot!==scope.lot)||
      coverage.incoming.some(row=>row.originLot===scope.lot&&!prior.includes(row)))
    return missing('source-incoming-commitment-reconciliation');
  const free=result.orders.length===1?result.categories.other:'0';
  const onHand=sum([order.physical,free]);
  const incoming=sum(coverage.incoming.map(row=>row.quantity));
  const existing=addExact(onHand,incoming);
  if(!within(existing,exact(order.outstanding))) return missing('requirement-quantity-reconciliation');
  const beforeDue=addExact(coverage.customer.due>=study.asOf?onHand:zero,
    sum(coverage.incoming.filter(row=>row.receipt<=coverage.customer.due).map(row=>row.quantity)));
  return {state:'ready',outstanding:order.outstanding,physical:fmt(onHand),incoming:fmt(incoming),beforeDue:fmt(beforeDue),
    remaining:fmt(subtractExact(exact(order.outstanding),existing)),due:coverage.customer.due,
    shipmentMode:coverage.customer.shipmentMode};
}

const serviceByDue=(demand,ready)=>demand.shipmentMode==='complete'&&
  compareExact(ready,exact(demand.outstanding))<0n?'0':fmt(ready);

function planningContext(study) {
  const {scope,planning}=study;
  if(!tied(planning,study)||planning.authority!=='controlled-checked-fixed-plan'||planning.calendar?.id!==scope.factory||
    !text(planning.calendar.timezone)||!bounded(planning.fixed,100)||!bounded(planning.maintenance,100)||
    !unique([...planning.fixed,...planning.maintenance])||
    ![...planning.fixed,...planning.maintenance].every(row=>row.factory===scope.factory&&text(row.line)&&
      utc(row.start)&&utc(row.finish)&&row.start<row.finish)||
    ![planning.lines,planning.centers,planning.capabilities].every(rows=>bounded(rows,100)&&
      rows.every(row=>row.factory_id===scope.factory))) return null;
  const calendar=workingCalendar(planning.calendar);
  if(!calendar) return null;
  const issues=planning.fixed.filter(row=>['customer','required'].includes(row.kind)&&
    (!utc(row.due)||!utc(row.serviceAt)||row.serviceAt>row.due||row.serviceAt<row.finish))
    .map(row=>({id:row.id,kind:row.kind,reason:'fixed-service-late-or-unknown'}));
  for(const rows of Map.groupBy(planning.fixed,row=>row.line).values()){
    const sorted=rows.toSorted((a,b)=>a.start.localeCompare(b.start));
    if(sorted.some((row,i)=>i>0&&overlap(sorted[i-1],row))) issues.push({line:sorted[0].line,reason:'fixed-plan-overlap'});
  }
  return {calendar,issues};
}

function legOutcome(study, leg, route, source, context) {
  const {scope,planning,asOf,through}=study;
  const missing=reason=>({state:'unsupported',reason});
  const blocked=reason=>({state:'infeasible',reason});
  if(!tied(route,study)||!text(route.id)||route.kind!==leg.kind||route.outputUnit!==scope.unit||
    !bounded(route.operations,12)||!route.operations.length||!route.operations.every(text)||
    new Set(route.operations).size!==route.operations.length||
    !positive(route.rate)||!quantity(route.increment,scope.unit)||!positive(route.increment)||
    !quantity(route.outputIncrement,scope.unit)||!positive(route.outputIncrement)||
    ![route.setupMs,route.qualityMs,route.receiptMs].every(n=>Number.isSafeInteger(n)&&n>=0)||
    !text(route.qualityProtocol)||!text(route.receiptProtocol)||!bounded(route.materials,20)||
    !utc(leg.start)||leg.start<asOf||leg.start>=through||!text(route.line)||!text(route.processRevision))
    return missing(leg.kind==='recovery'?'finishing-route-rate-setup-or-timing':'replacement-route-rate-setup-or-timing');
  if(leg.kind==='recovery'&&(route.id!==source.route||
    !bounded(study.source.quality.requiredOperations,12)||
    [ ...study.source.quality.requiredOperations ].sort().join('|')!==[ ...route.operations ].sort().join('|')))
    return missing('quality-approved-operations');
  if(!quantity(leg.input,scope.unit)||!positive(leg.input)||
    compareExact(exact(leg.input),stepQuantity(count(exact(leg.input),exact(route.increment)),exact(route.increment)))!==0n)
    return blocked('production-increment');
  const {lower,upper,expected}=route.yield??{};
  if(!amount(lower)||!amount(upper)||!within(exact(lower),exact(upper))||!within(exact(upper),exact('1'))||
    (expected!==null&&(!amount(expected)||!within(exact(lower),exact(expected))||!within(exact(expected),exact(upper)))))
    return missing('supported-yield-range');
  if(!capableLines({product_id:scope.product,unit:scope.unit},planning.lines,planning.centers,planning.capabilities)
    .some(line=>line.id===route.line)||!planning.centers.some(row=>row.id===route.workCenter&&row.line_id===route.line&&
      !row.archived)) return blocked('line-or-operation-capability');
  const [n,d]=multiply(exact(leg.input),[3600000n*exact(route.rate)[1],exact(route.rate)[0]]);
  const processingMs=Number((n+d-1n)/d);
  const durationMs=processingMs+route.setupMs;
  const finishMs=Date.parse(leg.start)+durationMs;
  if(!Number.isSafeInteger(finishMs)||finishMs>Date.parse(through)) return blocked('available-time');
  let open;
  try {
    open=workingSegments(Date.parse(leg.start),finishMs,context.calendar,planning.calendar.timezone)
      .some(row=>row.start===Date.parse(leg.start)&&row.finish===finishMs);
  } catch(error) {
    if(error instanceof RangeError) return missing('working-calendar');
    throw error;
  }
  if(!open) return blocked('working-calendar');
  const finish=new Date(finishMs).toISOString();
  if([...planning.fixed,...planning.maintenance].some(row=>row.line===route.line&&overlap({start:leg.start,finish},row)))
    return blocked('protected-work-or-maintenance');
  const {qualityAt,receipt}=leg;
  if(!utc(qualityAt)||!utc(receipt)||Date.parse(qualityAt)<finishMs+route.qualityMs||
    Date.parse(receipt)<Date.parse(qualityAt)+route.receiptMs||receipt>through||
    !tied(leg.timing,study)||leg.timing.qualityProtocol!==route.qualityProtocol||
    leg.timing.receiptProtocol!==route.receiptProtocol||!text(leg.destination?.warehouse)||
    !text(leg.destination?.zone)||!text(leg.destination?.load))
    return missing('dated-quality-release-and-physical-receipt');
  if(leg.kind==='recovery'&&!text(leg.timing.custodyIssueAuthority)) return missing('dated-authorized-custody-issue');
  const out=value=>fmt(stepQuantity(count(multiply(exact(leg.input),exact(value)),exact(route.outputIncrement)),exact(route.outputIncrement)));
  const materials=[];
  if(!unique(route.materials,'pool')||!route.materials.every(row=>units.includes(row.unit)&&amount(row.perInput)&&amount(row.fixed)))
    return missing('route-material-requirements');
  for(const row of route.materials){
    const used=addExact(multiply(exact(leg.input),exact(row.perInput)),exact(row.fixed));
    if(row.unit==='piece'&&used[0]%used[1]!==0n) return blocked('material-unit-increment');
    materials.push({pool:row.pool,unit:row.unit,amount:used,start:leg.start});
  }
  return {state:'checked',...leg,line:route.line,finish,processingMs,durationMs,setupMs:route.setupMs,materials,
    lower:out(lower),expected:expected===null?null:out(expected),upper:out(upper),
    expectedScrapKg:amount(route.expectedScrapKgPerInput)?fmt(multiply(exact(leg.input),exact(route.expectedScrapKgPerInput))):null};
}

function materialFit(study, rows) {
  const {material}=study;
  if(!tied(material,study)||!bounded(material.pools,30)||!unique(material.pools)) return null;
  for(const [id,used] of Map.groupBy(rows, row=>row.pool)){
    const pool=material.pools.find(row=>row.id===id);
    if(!pool||!bounded(pool.supply,100)||!bounded(pool.protected,100)||!unique([...pool.supply,...pool.protected])||
      ![...pool.supply,...pool.protected].every(row=>tied(row,study)&&row.pool===id&&row.materialUnit===pool.unit&&
        quantity(row.quantity,pool.unit)&&utc(row.at))||used.some(row=>row.unit!==pool.unit)) return null;
    for(const at of new Set(used.map(row=>row.start))){
      const supply=sum(pool.supply.filter(row=>row.at<=at&&row.state==='usable').map(row=>row.quantity));
      const protectedQty=sum(pool.protected.map(row=>row.quantity));
      const consumption=used.filter(row=>row.start<=at).reduce((total,row)=>addExact(total,row.amount),zero);
      if(!within(addExact(protectedQty,consumption),supply)) return false;
    }
  }
  return true;
}

function scenario(study, plan, demand, source, context) {
  const failed=(state,reason)=>({kind:plan.kind,state,reason,conditionalRecovery:null});
  const shape={recovery:'recovery',replacement:'replacement',combined:'recovery,replacement'}[plan.kind];
  if(!tied(plan,study)||!unique(plan.legs)||plan.legs.map(row=>row.kind).sort().join(',')!==shape)
    return failed('unsupported','candidate-scope');
  if(plan.kind!=='replacement'&&source.state!=='conditional') return failed(source.state==='excluded'?'infeasible':'unsupported',source.reason);
  const legs=plan.legs.map(leg=>legOutcome(study,leg,study.routes.find(row=>row.id===leg.route),source,context));
  const unavailable=legs.find(row=>row.state!=='checked');
  if(unavailable) return failed(unavailable.state,unavailable.reason);
  const recovery=legs.find(row=>row.kind==='recovery');
  if(recovery&&!within(exact(recovery.input),exact(source.available))) return failed('infeasible','source-available-quantity');
  if(legs.length===2&&legs[0].line===legs[1].line&&overlap(legs[0],legs[1])) return failed('infeasible','candidate-resource-overlap');
  if(!within(sum(legs.map(row=>row.lower)),exact(demand.remaining))) return failed('infeasible','existing-coverage-double-count-or-excess');
  if(context.issues.length) return failed('infeasible','fixed-service-baseline');
  const rows=legs.flatMap(row=>row.materials);
  const fit=materialFit(study,rows);
  if(fit!==true) return failed(fit===null?'unsupported':'infeasible','protected-material-availability');
  let physical;
  try {
    physical=recoveryPhysical(study,legs,plan,tied);
  } catch(error) {
    if(!(error instanceof RangeError)) throw error;
    physical={state:'unknown'};
  }
  const finance=recoveryFinancial(study,legs,plan,tied);
  const states={warehouse:physical.state,capacityCapital:finance.capital,cash:finance.cash,reserve:finance.reserve,budget:finance.budget};
  const blockers=Object.keys(states).filter(key=>states[key]==='breach');
  const gaps=Object.keys(states).filter(key=>states[key]==='unknown');
  const upper=sum(legs.map(row=>row.upper));
  const excess=subtractExact(upper,exact(demand.remaining));
  if(excess[0]>0n) gaps.push('possible-surplus-without-approved-use');
  const readyByDue=addExact(exact(demand.beforeDue),sum(legs.filter(row=>row.receipt<=demand.due).map(row=>row.lower)));
  const onTime=serviceByDue(demand,readyByDue);
  const remainder=fmt(subtractExact(exact(demand.remaining),sum(legs.map(row=>row.lower))));
  const estimatedCost=tied(plan.economics,study)&&plan.economics.coverage==='complete-future-incremental-cost'&&
    plan.economics.currency===finance.payment?.currency&&text(plan.economics.model)&&
    [plan.economics.newMaterials,plan.economics.conversion,plan.economics.handling,plan.economics.other].every(amount)?
    fmt(sum([plan.economics.newMaterials,plan.economics.conversion,plan.economics.handling,plan.economics.other])):null;
  const quantities=Map.groupBy(rows,row=>row.unit);
  return {kind:plan.kind,state:blockers.length?'infeasible':gaps.length?'unsupported':'feasible',blockers,gaps,
    scope:study.scope.requirement,conditionalRecovery:recovery?.lower??'0',expectedRecovered:recovery?recovery.expected:'0',
    possibleRecovered:recovery?.upper??'0',possibleSurplus:excess[0]>0n?fmt(excess):'0',
    replacementInput:legs.find(row=>row.kind==='replacement')?.input??'0',
    remainingSource:recovery?fmt(subtractExact(exact(source.available),exact(recovery.input))):source.available,
    onTimeCoverage:onTime,remainingRequirement:remainder,productiveAndSetupMs:legs.reduce((n,row)=>n+row.durationMs,0),
    setupMs:legs.reduce((n,row)=>n+row.setupMs,0),newMaterials:Object.fromEntries([...quantities].sort().map(([unit,values])=>
      [unit,fmt(values.reduce((total,row)=>addExact(total,row.amount),zero))])),
    expectedScrapKg:legs.every(row=>row.expectedScrapKg!==null)?fmt(sum(legs.map(row=>row.expectedScrapKg))):null,
    estimatedCost,costModel:estimatedCost!==null?plan.economics.model:null,finance,physical,
    stages:legs.map(({kind,line,start,finish,qualityAt,receipt,lower,expected,upper})=>(
      {kind,line,start,finish,qualityAt,receipt,lower,expected,upper}))};
}

function rank(study,options) {
  const feasible=options.filter(row=>row.state==='feasible');
  if(!feasible.length) return [];
  const highest=feasible.reduce((best,row)=>fmt(within(exact(best),exact(row.onTimeCoverage))?exact(row.onTimeCoverage):exact(best)),'0');
  const timely=feasible.filter(row=>row.onTimeCoverage===highest);
  const policy=study.ranking;
  if(!tied(policy,study)||policy.authority!=='controlled-comparison-policy') return timely;
  if(policy.mode==='economic'&&timely.every(row=>row.estimatedCost!==null&&
    (row.kind==='no-action'||row.costModel===policy.model))) {
    const lowest=timely.reduce((best,row)=>fmt(min(exact(best),exact(row.estimatedCost))),timely[0].estimatedCost);
    return timely.filter(row=>row.estimatedCost===lowest);
  }
  if(policy.mode!=='operational') return timely;
  const selectors={time:row=>String(row.productiveAndSetupMs),scrap:row=>row.expectedScrapKg,
    materialKg:row=>row.newMaterials.kg??'0',setup:row=>String(row.setupMs),
    remaining:row=>row.remainingRequirement};
  const keys=policy.dimensions;
  if(!bounded(keys,Object.keys(selectors).length)||!keys.length||new Set(keys).size!==keys.length||
    !keys.every(key=>Object.hasOwn(selectors,key))) return timely;
  const dominates=(a,b)=>{
    const pairs=keys.map(key=>[selectors[key](a),selectors[key](b)]);
    return pairs.every(([x,y])=>amount(x)&&amount(y)&&within(exact(x),exact(y)))&&
      pairs.some(([x,y])=>compareExact(exact(x),exact(y))<0n);
  };
  return timely.filter(row=>!timely.some(other=>dominates(other,row)));
}

export function compareRecovery(study,{scope,currentSnapshot}) {
  const {id,...input}=study;
  const base={version,advisoryOnly:true,operational:false,snapshot:id,preferred:null,actualRecovery:'0',realizedSavings:null,alternatives:[]};
  if(!same(scope,input.scope)) return {...base,state:'outside-source-scope'};
  if(currentSnapshot!==id||hash(input)!==id) return {...base,state:'stale'};
  const source=sourceAvailability(study);
  const demand=sharedDemand(study);
  const result={...base,source,demand,currentFinishedRecovery:'0'};
  if(demand.state!=='ready') return {...result,state:'evidence-incomplete',reason:demand.reason};
  const context=planningContext(study);
  if(!context||!bounded(study.routes,8)||!unique(study.routes))
    return {...result,state:'evidence-incomplete',reason:'protected-plan-or-route-scope'};
  const noAction={kind:'no-action',state:context.issues.length?'infeasible':'feasible',
    onTimeCoverage:serviceByDue(demand,exact(demand.beforeDue)),
    remainingRequirement:demand.remaining,estimatedCost:'0',productiveAndSetupMs:0,setupMs:0,newMaterials:{},
    expectedScrapKg:'0',conditionalRecovery:'0',expectedRecovered:'0',replacementInput:'0'};
  const alternatives=[noAction,...study.candidates.toSorted((a,b)=>plans.indexOf(a.kind)-plans.indexOf(b.kind))
    .map(plan=>scenario(study,plan,demand,source,context))];
  const replacement=alternatives.find(row=>row.kind==='replacement'&&row.state==='feasible');
  const money=(a,b)=>a.estimatedCost!==null&&b.estimatedCost!==null&&a.costModel===b.costModel&&
    a.finance.payment?.currency===b.finance.payment?.currency;
  for(const row of alternatives.filter(row=>row.kind==='recovery'||row.kind==='combined')){
    if(!replacement||row.state!=='feasible') continue;
    const equivalent=row.onTimeCoverage===replacement.onTimeCoverage&&row.remainingRequirement===replacement.remainingRequirement;
    row.tradeoff=compareExact(exact(row.onTimeCoverage),exact(replacement.onTimeCoverage))<0n?'replacement-better-for-delivery':null;
    row.expectedSavings=equivalent?{
      replacementManufacturingAvoided:fmt(subtractExact(exact(replacement.replacementInput),exact(row.replacementInput))),
      timeMs:replacement.productiveAndSetupMs-row.productiveAndSetupMs,setupMs:replacement.setupMs-row.setupMs,
      material:Object.fromEntries([...new Set([...Object.keys(replacement.newMaterials),...Object.keys(row.newMaterials)])].sort()
        .map(unit=>[unit,fmt(subtractExact(exact(replacement.newMaterials[unit]??'0'),exact(row.newMaterials[unit]??'0')))])),
      scrapKg:replacement.expectedScrapKg!==null&&row.expectedScrapKg!==null?
        fmt(subtractExact(exact(replacement.expectedScrapKg),exact(row.expectedScrapKg))):null,
      amount:money(row,replacement)?fmt(subtractExact(exact(replacement.estimatedCost),exact(row.estimatedCost))):null}:null;
  }
  const frontier=rank(study,alternatives);
  const best=frontier.length===1?frontier[0]:null;
  // A service shortfall remains visible. Doing nothing is a valid comparator
  // even when an unsupported path prevents a preferred action.
  const prefer=best&&(best.kind!=='no-action'||demand.remaining==='0')?best.kind:null;
  return {...result,baselineIssues:context.issues,alternatives,frontier:frontier.map(row=>row.kind),
    state:context.issues.length?'baseline-unresolved':prefer?'supported-advisory':frontier.length>1?
      'unresolved-trade-off':'evidence-incomplete',preferred:prefer,
    summary:best&&prefer?{outstanding:demand.outstanding,sourceQuantity:source.available,
      conditionalRecovered:best.conditionalRecovery,expectedRecovered:best.expectedRecovered,
      additionalNewInput:best.replacementInput,remainingRequirement:best.remainingRequirement,
      timeSavedMs:best.expectedSavings?.timeMs??null,materialAvoided:best.expectedSavings?.material??null}:null};
}
