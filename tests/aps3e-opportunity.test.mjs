import assert from 'node:assert/strict';
import {test} from 'node:test';
import {freezeCapacityStudy} from '../src/services/aps3c-capacity-contract.mjs';
import {evaluateControlledOpportunity, evaluateOpportunityContinuity, freezeControlledOpportunity,
  idOfTrial} from '../src/services/aps3e-opportunity.mjs';
import {bindControlledContinuity,fixedWorkRevision,replayControlledContinuity} from '../src/services/aps3e-continuity.mjs';
import {compareControlledOpportunity} from '../src/services/aps3e-comparison.mjs';

const time = hour => new Date(Date.UTC(2026,11,12,hour)).toISOString();
const day = '2026-12-12';
const financeEnd = '2026-12-19';
const scope = {factory:'factory',product:'pipe',unit:'meter',line:'line',run:'run',order:'required',
  specification:'pipe-32',recipe:'recipe-1',configuration:'configuration-1',basis:'case-v1'};
const reference = {...scope,source:'controlled-evidence',revision:'1',availableAt:time(0)};
const external = {factory:scope.factory,source:'controlled-evidence',revision:'1',authority:'controlled',
  approval:'controlled',availableAt:time(0)};
const warehouseRow = {factory:scope.factory,warehouse:'warehouse'};
const requirement = 'optional:run';
const fixed = (id,kind,from,until,due) => ({...reference,id,kind,from:time(from),until:time(until),due:time(due),
  serviceAt:time(until)});
const capitalEvent = (id,kind,at,extra) => ({...external,id,claim:id,kind,at,order:0,state:'projected',requirement,...extra});

function fixture({quantities=['8'], warehouseLimit='1000', openingOccupancy='0', stockMax='18', demand='11',
  rate='4', increment='4', available='500', limitHours=4, cash='200000', capitalLimit='100000', budget='60000',
  quote=()=> '0', conversion=()=> '10', start=4, cutoff=0, expiresAt=start+limitHours}={}) {
  const asOf = time(cutoff), from = time(start), expires = time(expiresAt), through = time(20);
  const physical = freezeCapacityStudy({
    evidence:'synthetic',scope:{...warehouseRow,zone:'zone'},asOf,until:through,locations:[{...warehouseRow,id:'zone'}],
    constraints:[{...warehouseRow,id:'positions',resource:'zone',dimension:'positions',unit:'position',mandatory:true}],
    limits:[{...warehouseRow,...external,id:'limit',zone:'zone',constraint:'positions',value:warehouseLimit,
      precision:0,coverage:'complete',from:asOf,until:time(21)}],
    loads:[{...warehouseRow,id:'storage',product:scope.product,unit:scope.unit,packaging:'rack',source:'controlled-evidence'}],
    conversions:[{...warehouseRow,...external,id:'packing',zone:'zone',constraint:'positions',product:scope.product,
      stockUnit:scope.unit,packaging:'rack',method:'packing',unitsPerPackage:'1',positionsPerPackage:'1',
      stackingRule:'one-layer',from:asOf,until:time(21)}],
    opening:{at:asOf,coverage:'complete',reference:'controlled-opening',positions:openingOccupancy==='0'?[]:[
      {...warehouseRow,...external,id:'opening-physical',zone:'zone',load:'storage',unit:scope.unit,
        quantity:openingOccupancy,physicallyPresent:true}]},
    movements:[]
  });
  const settings = {today:day, positions:[],active:{revision:1,effective_date:day,period_end:financeEnd,input:{
    effective:day,end:financeEnd,currency:'QAR',cash,reserve:'50000',budget,ceiling:capitalLimit,
    ownedBalances:false,cadence:'weekly',obligations:[],periods:[{start:day,inflows:'0',supplier:'0',operating:'0'}]
  }}};
  const rawSlice = {id:'raw-stock',stage:'raw',item:'plastic',unit:'kg',pool:'raw'};
  const capitalStudy = {factory:scope.factory,currency:'QAR',start:asOf,asOf,end:through,
    coverage:{...external,scope:'whole-factory',complete:true,start:asOf,end:through},
    events:[{...external,id:'opening-raw',claim:'owned-opening',state:'actual',kind:'opening',at:asOf,availableAt:asOf,order:0,
      slice:rawSlice,quantity:'1000',ownership:{...external,state:'owned',effectiveAt:asOf},
      cost:{...external,status:'actual',currency:'QAR',amount:'100',recognizedAt:asOf,availableAt:asOf}}],
    ceilings:capitalLimit===null?[]:[{...external,currency:'QAR',at:asOf,amount:capitalLimit}]
  };
  const trials = quantities.map(quantity => {
    const finishMs = Date.parse(from) + Math.ceil(Number(quantity)/Number(rate)*3600000);
    const finish = new Date(finishMs).toISOString();
    const cost = {...external,status:'estimate',currency:'QAR',amount:conversion(quantity),recognizedAt:finish,
      validFrom:asOf,expiresAt:through};
    return {quantity,receipt:{...reference,warehouse:'warehouse',zone:'zone',candidate:requirement,study:physical.id,
      revision:idOfTrial(scope.basis,quantity),id:'optional-receipt',group:'storage',packaging:'rack',quantity,
      authority:'controlled',sourceRevision:'receipt-v1',timing:{earliest:finish,latest:finish}},
    capital:{...reference,quantity,candidate:{...external,requirement,events:[
      capitalEvent('issue','transfer',new Date(Date.parse(from)+1).toISOString(),{from:rawSlice.id,
        slice:{...rawSlice,id:'optional-wip',stage:'wip',run:scope.run},quantity}),
      capitalEvent('conversion','conversion',finish,{from:'optional-wip',classification:'eligible-conversion',cost}),
      capitalEvent('completion','complete',finish,{order:1,from:'optional-wip',classification:'finished-run',quantity,
        outputQuantity:quantity,slice:{id:'optional-output',stage:'finished',item:scope.product,unit:scope.unit,
          pool:'finished',run:scope.run}})
    ]}},payment:{...reference,coverage:'all-candidate-cash-effects',quantity,total:quote(quantity),date:day,
      inclusion:'additional',budgetTreatment:'additional',additional:'',alternative:''}};
  });
  return {scope,asOf,from,expires,through,trials,
    continuity:{...reference,mode:'projected',state:'conditional',at:asOf,produced:'0'},
    risk:{...reference,policy:'controlled-holding',consumeBy:through},
    benefit:{...reference,future:{...reference,id:'future-optional-setup',role:'matched-discretionary-baseline',
      demandRevision:'1',from:time(18),until:time(19),setupSource:'future-transition',setupRevision:'2',
      setupMinutes:'25',startupScrapKg:'3.5',quantity:quantities.at(-1)??'0'}},
    demand:{...reference,kind:'controlled-consumption',quantity:demand,consumeAt:through,confirmedIds:[]},
    coverage:{...reference,datedThrough:through,input:{product:{id:scope.product,unit:scope.unit},asOf,
      stock:{onHand:'0',reserved:'0',free:'0',consistent:true},demand:[],links:[],items:[],events:[],purchased:[]},
      required:[],remainingSupply:[]},
    production:{...reference,increment,rate,calendar:{id:scope.factory,timezone:'UTC',working_days_mask:127,
      workday_start:'00:00',workday_end:'23:59'},lines:[{id:scope.line,archived:false,factory_id:scope.factory}],
      centers:[{id:'extruder',line_id:scope.line,archived:false,factory_id:scope.factory}],
      capabilities:[{factory_id:scope.factory,work_center_id:'extruder',product_id:scope.product,rate,rate_unit:scope.unit}],
      fixedWork:[fixed('customer','customer',0,2,3),fixed('required','required',2,start,start+1)],maintenance:[]},
    material:{...reference,inputs:[{id:'plastic',unit:'kg',perUnit:'1',supply:[
      {...reference,id:'raw-opening',material:'plastic',materialUnit:'kg',quantity:available,at:asOf,state:'usable'}],
      protectedAmounts:[]}]},
    stock:{...reference,maximum:stockMax,fixedWorkPeak:'0',through},
    warehouse:{...reference,study:physical,coverage:{study:physical.id,reference:'controlled-full-scope',
      revision:'1',authority:'controlled',from:asOf,through:asOf,horizon:through,gaps:[]}},
    finance:{...reference,settings,capitalStudy}
  };
}

function evaluate(input, factory=scope.factory) {
  const study = freezeControlledOpportunity(input);
  return evaluateControlledOpportunity(study,{factory,currentSnapshot:study.id});
}

test('R06 conservative increments and physical expiry preserve already produced quantity', () => {
  const input = fixture();
  const result = evaluate(input);
  assert.equal(result.state,'supported-controlled',JSON.stringify(result.evaluated));
  assert.equal(result.quantity,'8');
  assert.equal(result.binding,'eligible-demand');
  assert.equal(result.comparison.benefit.setupMinutesAvoided,'25');
  assert.equal(result.comparison.benefit.startupScrapKgAvoided,'3.5');
  assert.equal(result.comparison.benefit.expectedFinancialSavings,null);
  assert.equal(result.comparison.benefit.realizedSavings,null);
  const cutoff = {...input,asOf:time(6)};
  const event = {...reference,mode:'observed',state:'shutdown',at:time(6),availableAt:time(6),
    produced:'4',outputRevision:'actual-output-v1',admission:'controlled-admission'};
  const commitment = {...reference,mode:'observed',quantity:'8',admission:'controlled-admission'};
  assert.deepEqual(evaluateOpportunityContinuity(cutoff,event,commitment),{state:'expired',produced:'4',expired:'4'});
  assert.deepEqual(evaluateOpportunityContinuity(cutoff,{...event,state:'ambiguous'},commitment),
    {state:'incomplete',missing:['physical-continuity'],produced:'4',remaining:'4'});
  assert.equal(evaluateOpportunityContinuity(cutoff,{...event,state:'continuous',at:time(5)},commitment).state,'incomplete');
  assert.equal(evaluateOpportunityContinuity(cutoff,{...event,state:'continuous'},commitment).mode,'observed');
  assert.equal(evaluateOpportunityContinuity({...cutoff,asOf:time(8)},{...event,state:'continuous'},commitment).expired,'4');
  assert.equal(evaluateOpportunityContinuity(cutoff,{...event,outputRevision:null},commitment).state,'incomplete');
});

test('stock, existing commitments and same-bucket forecast overlap leave only supported residual', () => {
  const input = fixture();
  input.coverage.input.demand.push({id:'confirmed',reference:'customer',outstanding:'6',reserved:'4',blockedPhysical:'0'});
  input.coverage.input.stock = {onHand:'9',free:'5',reserved:'4',consistent:true};
  input.coverage.required.push({...reference,id:'required-gap',quantity:'2',at:time(12)});
  input.coverage.remainingSupply.push({...reference,id:'incoming-unallocated',quantity:'3',at:time(13),
    disposition:'unallocated-after-fixed'});
  input.demand = {...input.demand,kind:'forecast',quantity:'22',confirmedIds:['confirmed'],
    issue:{...reference,quantity:'22',target:'delivery-requirements',validThrough:time(20),representedConfirmed:['confirmed']}};
  input.forecastGate = {...reference,issueRevision:'1',qualification:'qualified',publication:'operationally-activated'};
  assert.equal(evaluate(input).eligibleDemand,'8');
  assert.equal(evaluate(input).quantity,'8');
  assert.deepEqual(evaluate({...input,forecastGate:{...input.forecastGate,publication:'experimental'}}).missing,
    ['qualified-optional-demand']);
  input.demand.confirmedIds=[];
  assert.deepEqual(evaluate(input).missing,['dated-demand-and-stock-coverage']);
  for (const kind of ['experimental','descriptive','unknown']) {
    assert.equal(evaluate({...input,demand:{...input.demand,kind}}).state,'incomplete');
  }
  assert.equal(evaluate(fixture({demand:'0'})).binding,'eligible-demand');
  assert.equal(evaluate(fixture({stockMax:'0'})).binding,'stock-maximum');
});

test('R12 same fixed work survives successful extension, late material and a Warehouse breach', () => {
  const options = {quantities:['2'],rate:'1',increment:'1',limitHours:2,demand:'2'};
  const good = fixture(options);
  const result = evaluate(good);
  assert.equal(result.quantity,'2');
  assert.deepEqual(result.baseline.fixed.map(row=>[row.kind,row.until,row.onTime]),
    [['customer',time(2),true],['required',time(4),true]]);
  assert.equal(result.comparison.finish,time(6));
  const late = fixture(options);
  late.material.inputs[0].supply[0].at=time(5);
  const declined = evaluate(late);
  assert.equal(declined.binding,'materials:plastic');
  assert.equal(declined.quantity,'0');
  const physical = evaluate(fixture({...options,warehouseLimit:'1'}));
  assert.equal(physical.binding,'warehouse');
  assert.equal(physical.state,'unavailable');
  assert.deepEqual(declined.baseline,result.baseline);
  assert.deepEqual(physical.baseline,result.baseline);
});

test('confirmed work, required work and maintenance limit uninterrupted time', () => {
  for (const [kind, binding] of [['customer','confirmed-customer'],['required','required-replenishment'],['maintenance','maintenance']]) {
    const input = fixture();
    const row = fixed('next',kind,4,6,6);
    (kind==='maintenance'?input.production.maintenance:input.production.fixedWork).push(row);
    const result = evaluate(input);
    assert.equal(result.binding,binding);
    assert.equal(result.quantity,'0');
  }
  const input = fixture();
  input.production.capabilities=[];
  assert.equal(evaluate(input).binding,'line-compatibility');
});

test('demand caps the menu at 300 and dated budget makes 250 m the largest supported tested lot', () => {
  const input = fixture({quantities:['350','300','250','249'],rate:'150',increment:'10',
    limitHours:4,available:'500',stockMax:'400',demand:'350',warehouseLimit:'350',budget:'250',quote:q=>q,
    conversion:()=> '20'});
  // Demand after existing unallocated supply is 300.
  input.coverage.remainingSupply.push({...reference,id:'incoming',quantity:'50',at:time(12),
    disposition:'unallocated-after-fixed'});
  input.benefit.future.quantity='250';
  const result = evaluate(input);
  assert.deepEqual([result.upperQuantity,result.quantity,result.binding],['300','250','budget']);
  assert.deepEqual(result.evaluated.map(row=>row.quantity),['300','250']);
  assert.equal(result.comparison.inventoryChange,'20');
  assert.equal(result.comparison.warehouse[0].candidatePeak,'250');
  assert.equal(result.comparison.payment.incrementalCash,'250');
  assert.equal(result.comparison.materialUse[0].quantity,'250');
  assert.equal(result.state,'supported-controlled');
  assert.deepEqual(result,evaluate({...input,trials:input.trials}));
  assert.equal(evaluate({...input,finance:null}).state,'incomplete');
});

test('Warehouse, capital, below-zero cash, reserve and Purchasing budget are independent', () => {
  for (const [patch,failed] of [
    [{warehouseLimit:'5'},['warehouse']],
    [{capitalLimit:'105'},['inventoryCapital']],
    [{cash:'60000',quote:()=> '80000',budget:'100000'},['cash','reserve']],
    [{cash:'60000',quote:()=> '20000',budget:'100000'},['reserve']],
    [{budget:'5',quote:()=> '20'},['budget']]
  ]) {
    const result = evaluate(fixture(patch));
    assert.equal(result.state,'unavailable');
    assert.deepEqual(result.evaluated[0].blockers,failed);
  }
  const report = evaluate(fixture({capitalLimit:null,budget:null}));
  assert.equal(report.evaluated[0].checks.budget,'unconfigured');
  assert.equal(report.evaluated[0].checks.inventoryCapital,'unconfigured');
  const unavailable = fixture();
  delete unavailable.trials[0].capital;
  unavailable.trials[0].payment.inclusion='unknown';
  const failure = evaluate(unavailable);
  assert.equal(failure.state,'incomplete');
  assert.deepEqual(failure.missing,['inventoryCapital','cash','reserve','budget']);
});

test('benefit evidence remains separate from physical fit and costs', () => {
  const input = fixture();
  input.benefit.future.quantity='10';
  const partial = evaluate(input);
  assert.equal(partial.state,'scenario');
  assert.equal(partial.comparison.benefit.setupMinutesAvoided,null);
  assert.equal(partial.comparison.benefit.startupScrapKgAvoided,null);
  input.benefit.future.quantity='8';
  input.risk.consumeBy=time(19);
  assert.equal(evaluate(input).state,'scenario');
});

test('R14 uses marginal carrying cost only and requires room for the early lot', () => {
  // Independently enumerate first-period production before testing the opportunity.
  const plans = capacity => Array.from({length:capacity+1}, (_,early)=>early)
    .map(early=>({early,late:6-early}))
    .filter(({early,late})=>early>=3&&late>=0&&late<=capacity)
    .map(({early,late})=>({early,late,cost:10+(late>0?10:0)+(early-3)}))
    .sort((a,b)=>a.cost-b.cost);
  assert.deepEqual(plans(6)[0],{early:6,late:0,cost:13});
  assert.deepEqual(plans(6).find(plan=>plan.early===3),{early:3,late:3,cost:20});
  assert.deepEqual(plans(4)[0],{early:3,late:3,cost:20});
  const input = fixture({quantities:['3'],rate:'1',limitHours:3,increment:'1',demand:'3'});
  input.benefit.economics = {...reference,futureRevision:'1',currency:'QAR',avoidedSetupCost:'10',
    holdingPerUnitPeriod:'1',holdingPeriodMs:24*3600000,otherIncrementalCost:'0'};
  assert.equal(evaluate(input).comparison.benefit.expectedFinancialSavings,'7');
  input.benefit.economics.holdingPerUnitPeriod='4';
  assert.equal(evaluate(input).comparison.benefit.expectedFinancialSavings,'-2');
  assert.equal(evaluate(input).state,'scenario');
});

test('protected material cannot be borrowed and omitted or unverified evidence withholds support', () => {
  const input = fixture({available:'11'});
  input.material.inputs[0].protectedAmounts.push({...reference,id:'reserve-planning',material:'plastic',
    materialUnit:'kg',quantity:'8',at:time(9)});
  assert.equal(evaluate(input).binding,'materials:plastic');
  assert.equal(evaluate(input).quantity,'0');
  assert.equal(evaluate({...input,material:null}).state,'incomplete');
  input.material.inputs[0].supply[0].state='unverified';
  assert.equal(evaluate(input).state,'unavailable');
  const unjustified = fixture();
  unjustified.trials[0].receipt.authority='unknown';
  assert.equal(evaluate(unjustified).state,'incomplete');
});

test('scope isolation, immutable inputs, source revisions and expiry binding', () => {
  const input = fixture();
  const study = freezeControlledOpportunity(input);
  assert.equal(Object.isFrozen(study.trials[0].payment),true);
  assert.deepEqual(evaluate(input,'foreign'),{state:'outside-factory'});
  assert.equal(evaluateControlledOpportunity(study,{factory:scope.factory,currentSnapshot:'old'}).state,'stale');
  const changed = {...study,stock:{...study.stock,revision:'2'}};
  assert.equal(evaluateControlledOpportunity(changed,{factory:scope.factory,currentSnapshot:study.id}).state,'stale');
  assert.equal(evaluate({...input,continuity:{...input.continuity,configuration:'wrong'}}).state,'incomplete');
  assert.equal(evaluate({...input,continuity:{...input.continuity,revision:'2'}}).state,'supported-controlled');
  assert.notEqual(freezeControlledOpportunity({...input,continuity:{...input.continuity,revision:'2'}}).id,study.id);
});

function continuityFixture(options={}) {
  const initial = fixture({quantities:['250'],increment:'10',rate:'50',demand:'250',expiresAt:14,
    stockMax:'500',...options});
  const opportunity = bindControlledContinuity(freezeControlledOpportunity(initial));
  const event = (kind,hour,extra={})=>({...reference,...opportunity.scope,opportunity:opportunity.id,
    id:kind,kind,at:time(hour),availableAt:time(hour),...extra});
  const recording = (good,hour=5,extra={})=>event('recording',hour,{entry:'recording',allocation:'optional-share',
    purpose:'optional',allocationSource:'controlled-optional-allocation',sequence:1,qualityRevision:'quality-v1',
    good,rejected:'0',unfinished:'0',usableFinished:'0',scrapKg:'0',...extra});
  const observed = (hour,quantity='120',options={})=>{
    const data = fixture({quantities:[quantity],increment:initial.production.increment,rate:initial.production.rate,
      demand:quantity,start:hour,cutoff:hour,expiresAt:14,stockMax:'500',...options});
    data.production.fixedWork=structuredClone(initial.production.fixedWork);
    data.sourceBoundary=initial.from;
    data.continuity={...reference,mode:'observed',state:'continuous',at:time(hour),availableAt:time(hour),produced:'0'};
    return data;
  };
  const evidence = (hour, overrides={})=>{
    const {assessment,...changes}=overrides;
    const reassessment=assessment?freezeControlledOpportunity(assessment):null;
    return {scope:opportunity.scope,cutoff:time(hour),
      events:[event('physical-start',4),event('continuity-span',hour,{from:time(4)})],
      output:[recording('100')],outputCoverage:event('complete-optional-attribution',hour,{from:time(4)}),
      reassessment,currentSnapshot:reassessment?.id,currentBaseline:fixedWorkRevision(reassessment?.production.fixedWork),
      ...changes};
  };
  const review = (hour, overrides)=>replayControlledContinuity(opportunity,evidence(hour,overrides));
  return {opportunity,event,recording,observed,evidence,review};
}

test('continuity A/E: shutdown expires 150 m and later benign evidence cannot reopen it',()=>{
  const {event,review,observed,opportunity}=continuityFixture();
  const closed=review(6,{events:[event('shutdown',6),event('physical-start',4)]});
  assert.deepEqual([closed.state,closed.produced,closed.expiredQuantity],['expired','100','150']);
  assert.equal(review(7,{previous:closed,assessment:observed(7)}).state,'expired');
  assert.equal(review(7,{scope:{...opportunity.scope,run:'replacement-run'},previous:closed}).eligibleQuantity,null);
  const small=continuityFixture({quantities:['8'],increment:'4',rate:'4',demand:'11',stockMax:'18'});
  const r06=small.review(6,{events:[small.event('shutdown',6)],output:[small.recording('4')]});
  assert.deepEqual([r06.produced,r06.expiredQuantity],['4','4']);
  for(const kind of ['run-ending-breakdown','product-change','recipe-change','line-transfer','new-setup','new-startup','run-ended']){
    assert.equal(review(6,{events:[event(kind,6)]}).reason,kind);
  }
});

test('continuity B/D: same-run pause requires closure, physical evidence and bounded reassessment',()=>{
  const {event,review,observed}=continuityFixture();
  const beginning=[event('physical-start',4),event('continuity-span',5,{from:time(4),id:'before-stop'}),event('stop',5)];
  assert.equal(review(6,{events:beginning,assessment:observed(6)}).state,'paused');
  const resume=event('physical-resume',6,{stop:'stop',disposition:'verified-preserved',engineeringEvidence:'approved-process-observation'});
  const continued=[...beginning,resume,event('shift-boundary',6),event('continuity-span',7,{from:time(6)})];
  assert.equal(review(7,{events:continued}).reason,'current-reassessment-required');
  const active=review(7,{events:continued,assessment:observed(7)});
  assert.deepEqual([active.state,active.remaining,active.eligibleQuantity,active.availableMs],['eligible','150','120',7*3600000]);
  assert.equal(review(7,{events:continued.map(row=>row===resume?{...row,engineeringEvidence:null}:row),
    assessment:observed(7)}).state,'paused');
  assert.equal(review(14,{events:continued}).reason,'window-expired');
});

test('continuity C/F: projected and incomplete histories, attribution, rejected output and exhaustion',()=>{
  const {event,recording,review}=continuityFixture();
  assert.equal(review(3,{events:[],output:[]}).state,'conditional');
  assert.equal(review(6,{events:[],runningDisplay:true}).state,'paused');
  assert.equal(review(6,{outputCoverage:null}).remaining,null);
  assert.equal(review(6,{output:[recording('100',5,{allocation:null})]}).produced,null);
  assert.equal(review(6,{output:[recording('100',5,{purpose:'customer'})]}).produced,null);
  const measured=review(6,{output:[recording('100',5,{rejected:'10',unfinished:'10',scrapKg:'2'})]});
  assert.deepEqual([measured.produced,measured.remaining,measured.breakdown.usableFinished],['120','130','0']);
  assert.equal(review(6,{output:[recording('100',5,{usableFinished:'50'})]}).remaining,null);
  assert.equal(review(6,{output:[recording('250')]}).state,'exhausted');
  assert.equal(review(6,{events:[event('shutdown',6)],outputCoverage:null}).expiredQuantity,null);
});

test('continuity G: current customer, Warehouse and financial changes withhold further quantity',()=>{
  const {review,observed,event}=continuityFixture();
  const protectedPlan=observed(7);
  protectedPlan.production.fixedWork.push(fixed('new-customer','customer',7,9,10));
  assert.equal(review(7,{assessment:protectedPlan}).constraint,'confirmed-customer');
  assert.equal(review(7,{assessment:protectedPlan,currentBaseline:'old'}).reason,'current-reassessment-required');
  assert.equal(review(7,{assessment:observed(7),currentSnapshot:'old'}).constraint,'stale');
  assert.equal(review(7,{assessment:observed(7,'120',{warehouseLimit:'119'})}).constraint,'warehouse');
  assert.equal(review(7,{assessment:observed(7,'120',{budget:'1',quote:()=> '10'})}).constraint,'budget');
  assert.equal(review(7,{events:[event('physical-start',4),event('shift-boundary',6),
    event('continuity-span',7,{from:time(4)})],assessment:observed(7)}).state,'eligible');
  assert.equal(review(7,{events:[event('physical-start',2),event('continuity-span',7,{from:time(4)})],
    assessment:observed(7)}).state,'eligible');
});

test('continuity replay is deterministic across duplicates, late evidence and exact corrections',()=>{
  const {event,review,recording,opportunity}=continuityFixture();
  const stop=event('shutdown',6,{availableAt:time(8)});
  const start=event('physical-start',4);
  assert.equal(review(7,{events:[stop,start,start]}).terminal,null);
  const corrected=recording('90',5,{id:'corrected',sequence:2,qualityRevision:'quality-v2',availableAt:time(8)});
  const rows=[recording('100'),corrected];
  const a=review(8,{events:[stop,start,start],output:rows});
  const b=review(8,{events:[start,stop],output:[...rows].reverse()});
  assert.deepEqual(a,b);
  assert.deepEqual([a.state,a.produced,a.expiredQuantity],['expired','90','160']);
  assert.equal(review(7,{events:[start,{...start,revision:'different'}]}).reason,'event-evidence-conflict');
  assert.equal(review(8,{output:[...rows,recording('90',5,{id:'duplicate-allocation',entry:'different-entry'})]}).remaining,null);
  for(const field of ['factory','product','line','run']){
    assert.equal(review(7,{scope:{...opportunity.scope,[field]:'foreign'}}).reason,'scope-or-cutoff-mismatch');
  }
});

function rankingFixture(options={}) {
  const run=continuityFixture({quantities:['400'],increment:'10',rate:'100',demand:'400',stockMax:'500'});
  const data=run.observed(7,'100',{quantities:['100','200','300'],demand:'400',
    conversion:q=>String(Number(q)*20),...options});
  const next=extra=>({...data.benefit.future,quantity:'100',id:'future-a',requirement:'sell-through-a',
    setupSource:'change-a',setupMinutes:'45',startupScrapKg:'8',changeovers:'1',avoidedSetupCost:'100',...extra});
  data.benefit.futures=[next()];
  for(const trial of data.trials) trial.replacements=['future-a'];
  data.rankingPolicy={...reference,authority:'controlled-comparison-policy',mode:'dominance',
    dimensions:['setup','scrap','changeovers','futureProduction','capital','inventory','runtime','warehouse']};
  function capture(changes={}) {
    data.fixedService={...reference,authority:'controlled-checked-baseline',coverage:'complete-fixed-service',
      fixedRevision:fixedWorkRevision(data.production.fixedWork),shortages:[],...changes.fixedService};
    const {fixedService,...overrides}=changes;
    return run.evidence(7,{assessment:data,output:[],...overrides});
  }
  return {data,run,next,capture,compare:changes=>compareControlledOpportunity(run.opportunity,capture(changes))};
}

test('ranking A: a matched 100 m replacement wins while 300 m remains feasible',()=>{
  const f=rankingFixture();
  const out=f.compare();
  assert.equal(out.preferred,'100');
  assert.equal(out.maxSupportedTestedQuantity,'300');
  assert.equal(out.action,'operational-scenario');
  assert.equal(out.alternatives[0].quantity,'0');
  assert.equal(out.alternatives[0].state,'feasible');
  assert.deepEqual(out.alternatives.slice(1).map(row=>[
    row.quantity,row.benefit.setupMinutesAvoided,row.benefit.startupScrapKgAvoided,row.capitalExposure,row.benefit.futureProductionAvoided]),
  [['100','45','8','2000','100'],['200','45','8','4000','100'],['300','45','8','6000','100']]);
  assert.deepEqual(out.alternatives.at(-1).dominatedBy,['100','200']);
  assert.deepEqual(out.baseline.service,{customer:1,required:1});
  assert.equal('capitalExposure' in out.summary,false);
  assert.equal('payment' in out.summary,false);
});

test('ranking B: supported setup/capital trade-off remains open unless an approved priority resolves it',()=>{
  const f=rankingFixture();
  f.data.benefit.futures.push(f.next({id:'future-b',requirement:'sell-through-b',setupSource:'change-b',
    from:time(19),until:time(20)}));
  for(const trial of f.data.trials.filter(row=>row.quantity!=='100')) trial.replacements.push('future-b');
  assert.deepEqual(f.compare().frontier,['100','200']);
  assert.equal(f.compare().state,'multiple-supported-alternatives');
  assert.equal(f.compare().preferred,null);
  f.data.rankingPolicy.priorities=['setup','capital'];
  assert.equal(f.compare().preferred,'200');
  assert.equal(f.compare().reason,'approved-decision-priority');
  f.data.trials.find(row=>row.quantity==='100').replacements.push('future-b');
  assert.equal(f.compare().state,'evidence-incomplete');
});

test('ranking C: run the dated financial check for every in-bound option',()=>{
  const f=rankingFixture({quantities:['100','250','300'],budget:'250',quote:q=>q});
  const out=f.compare();
  assert.equal(out.preferred,'100');
  assert.equal(out.maxSupportedTestedQuantity,'250');
  assert.equal(out.eventCheckCount,3);
  assert.deepEqual(out.alternatives.at(-1).blockers,['budget']);
  assert.equal(out.alternatives.find(row=>row.quantity==='250').payment.budgetConsumed,'250');
  assert.equal(out.alternatives.find(row=>row.quantity==='300').state,'infeasible');
  const physical=rankingFixture({warehouseLimit:'199'});
  assert.equal(physical.compare().maxSupportedTestedQuantity,'100');
  assert.deepEqual(physical.compare().alternatives.at(-1).blockers,['warehouse']);
  const unconfigured=rankingFixture({budget:null,capitalLimit:null});
  assert.equal(unconfigured.compare().alternatives[1].checks.budget,'unconfigured');
  assert.equal(unconfigured.compare().alternatives[1].checks.inventoryCapital,'unconfigured');
});

test('ranking D/E: compatible complete economics can prefer zero and missing cost stays unknown',()=>{
  const f=rankingFixture({quantities:['100']});
  Object.assign(f.data.rankingPolicy,{mode:'economics',modelRevision:'1',currency:'QAR'});
  f.data.benefit.model={...reference,authority:'controlled-complete-cost',currency:'QAR',
    periodMs:86400000,holdingPerUnitPeriod:'0.5'};
  f.data.trials[0].economics={...reference,modelRevision:'1',quantity:'100',coverage:'all-incremental-costs',
    conversion:'100',handling:'0',other:'0'};
  const negative=f.compare();
  assert.equal(negative.alternatives[1].benefit.expectedFinancialSavings,'-50');
  assert.equal(negative.preferred,'0');
  assert.equal(negative.state,'no-opportunity-justified');
  assert.equal(negative.maxSupportedTestedQuantity,'100');
  f.data.trials[0].economics.conversion='30';
  assert.equal(f.compare().alternatives[1].benefit.expectedFinancialSavings,'20');
  assert.equal(f.compare().preferred,'100');
  assert.equal(f.compare().action,'supported-advisory');
  f.data.benefit.model.holdingPerUnitPeriod=null;
  assert.equal(f.compare().state,'evidence-incomplete');
  assert.equal(f.compare().alternatives[1].benefit.expectedFinancialSavings,null);
  assert.equal(f.compare().alternatives[1].benefit.costExposure.holding,null);
  assert.equal(f.compare().alternatives[1].benefit.costExposure.conversion,'30');
  f.data.rankingPolicy.mode='dominance';
  assert.equal(f.compare().action,'operational-scenario');
  f.data.risk=null;
  assert.equal(f.compare().reason,'holding-risk');
});

test('ranking F: fixed service, replenishment, materials and calendar precede benefit',()=>{
  for (const [kind,reason] of [['customer','confirmed-customer'],['required','required-replenishment']]) {
    const f=rankingFixture();
    f.data.production.fixedWork.push(fixed('protected',kind,7,9,10));
    const out=f.compare();
    assert.equal(out.state,'opportunity-infeasible');
    assert.ok(out.alternatives.slice(1).every(row=>row.blockers.includes(reason)));
    assert.equal(out.alternatives[0].state,'feasible');
    const shortage=f.compare({fixedService:{shortages:[{id:'due-work',kind,reason:'uncovered'}]}});
    assert.equal(shortage.baseline.state,'infeasible');
    assert.equal(shortage.preferred,null);
    assert.deepEqual(shortage.baseline.issues,[{id:'due-work',kind,reason:'uncovered'}]);
  }
  const late=rankingFixture();
  late.data.production.fixedWork[0].serviceAt=time(5);
  assert.equal(late.compare().baseline.issues[0].reason,'late-fixed-service');
  const material=rankingFixture({available:'110'});
  assert.equal(material.compare().maxSupportedTestedQuantity,'100');
  assert.ok(material.compare().alternatives.at(-1).blockers.includes('materials:plastic'));
  const closed=rankingFixture();
  closed.data.production.calendar.workday_start='08:00';
  assert.equal(closed.compare().reason,'working-calendar');
  const noDemand=rankingFixture({demand:'0'});
  assert.equal(noDemand.compare().preferred,'0');
});

test('ranking G: stale or terminal evidence invalidates recommendations and keeps quantity bounded',()=>{
  const f=rankingFixture();
  const normal=f.compare();
  assert.equal(normal.preferred,'100');
  const expired=f.compare({events:[f.run.event('shutdown',6)]});
  assert.equal(expired.continuity.state,'expired');
  assert.equal(expired.preferred,null);
  assert.equal(f.compare({currentSnapshot:'old'}).reason,'stale');
  assert.equal(f.compare({currentBaseline:'old'}).preferred,null);
  assert.equal(f.compare({scope:{...f.run.opportunity.scope,factory:'different'}}).preferred,null);
  const rem=f.compare({output:[f.run.recording('275')]});
  assert.equal(rem.maxSupportedTestedQuantity,'100');
  assert.deepEqual(rem.alternatives.at(-1).blockers,['unproduced-opportunity']);
  assert.equal(f.compare({events:[f.run.event('physical-start',4),f.run.event('stop',5)],
    output:[]}).preferred,null);
});

test('ranking candidate menu is bounded, deterministic and leaves ties unresolved',t=>{
  const f=rankingFixture({quantities:Array.from({length:12},(_,i)=>String(100+i*10))});
  const capture=f.capture();
  const replay=()=>compareControlledOpportunity(f.run.opportunity,capture);
  const first=replay();
  assert.deepEqual(replay(),first);
  assert.equal(first.testedCount,12);
  assert.equal(first.eventCheckCount,12);
  assert.equal(first.alternatives.length,13);
  assert.equal(first.preferred,'100');
  assert.equal(first.maxSupportedTestedQuantity,'210');
  f.data.rankingPolicy.dimensions=['setup'];
  assert.equal(f.compare().state,'multiple-supported-alternatives');
  const tooMany=rankingFixture({quantities:Array.from({length:13},(_,i)=>String(100+i*10))});
  assert.throws(()=>tooMany.capture(),/candidate menu/);

  if(process.env.FACTORY_LEAN_MEASURE_3E3==='1'){
    const runs=[];
    for(let i=0;i<20;i++){
      const perCheck=[];
      const start=performance.now();
      const report=compareControlledOpportunity(f.run.opportunity,capture,{observeChecks:ms=>perCheck.push(ms)});
      runs.push({total:performance.now()-start,physicalFinancial:perCheck.reduce((a,b)=>a+b,0)});
      assert.deepEqual(report,first);
      assert.equal(perCheck.length,12);
    }
    const stats=key=>{
      const values=runs.map(run=>run[key]).sort((a,b)=>a-b);
      return {median:Number(values[10].toFixed(2)),p95:Number(values[18].toFixed(2))};
    };
    t.diagnostic(JSON.stringify({samples:runs.length,candidates:12,totalMs:stats('total'),
      physicalFinancialMs:stats('physicalFinancial'),databaseReads:0,replayIdentical:true}));
  }
});
