import assert from 'node:assert/strict';
import {test} from 'node:test';
import {freezeCapacityStudy} from '../src/services/aps3c-capacity-contract.mjs';
import {evaluateControlledOpportunity, evaluateOpportunityContinuity, freezeControlledOpportunity,
  idOfTrial} from '../src/services/aps3e-opportunity.mjs';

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
  quote=()=> '0', conversion=()=> '10', start=4}={}) {
  const asOf = time(0), from = time(start), expires = time(start+limitHours), through = time(20);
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
    events:[{...external,id:'opening-raw',claim:'owned-opening',state:'actual',kind:'opening',at:asOf,order:0,
      slice:rawSlice,quantity:'1000',ownership:{...external,state:'owned',effectiveAt:asOf},
      cost:{...external,status:'actual',currency:'QAR',amount:'100',recognizedAt:asOf}}],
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
