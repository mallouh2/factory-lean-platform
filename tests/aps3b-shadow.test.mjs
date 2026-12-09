import assert from 'node:assert/strict';
import test from 'node:test';
import {consumeForecast,freezeShadowExperiment,protectedShadowVersion,reconciledShadowVersion} from '../src/services/aps3b-shadow-contract.mjs';
import {compareShadowScenarios} from '../src/services/aps3b-shadow-simulation.mjs';
import {readCanonicalShadowEligibility} from '../src/services/aps3b-shadow-canonical.mjs';
import {reviewPlanningRules} from '../src/services/aps3b-shadow-parity.mjs';
import {interpretOpeningOperations} from '../src/services/aps3b-shadow-operations.mjs';

const F='11111111-1111-4111-8111-111111111111', P='22222222-2222-4222-8222-222222222222';
const known=row=>({factory:F,knownAt:0,...row});
const product=(id='pipe')=>known({id,unit:'m',onHand:0,held:0,volumePerUnit:0.5,valuePerUnit:3,holdingPerUnitHour:0.1,productionCostPerLot:2});
const material=known({id:'resin',unit:'kg',onHand:100,held:0,scrapCostPerUnit:2});
const resin=quantity=>({id:'resin',unit:'kg',quantity});
const transition=(from=null,hours=1,scrap=[])=>({from,hours,scrap,cost:5});
const capability=(id='pipe',transitions=[transition(),transition('pipe',0)])=>({product:id,unit:'m',rate:10,lead:2,recipe:[resin(1)],transitions});
const line=known({id:'L1',open:[{from:0,until:10}],blocks:[],lastProduct:null,capabilities:[capability()]});
const order=(id,total,due=4)=>known({id,order:id,product:'pipe',population:'native',unit:'m',total,due,fulfilled:0,reserved:0});
const arriving=(id,total,at=4,due=4)=>({...order(id,total,due),kind:'demand',at});
const predicted=(total,patch={})=>known({id:'F1',product:'pipe',unit:'m',population:'native',target:'delivery-requirements',from:0,until:8,
  basis:'total',total,forecastVersion:'test-v1',model:'controlled',evidence:'synthetic',...patch});
const opening='2026-12-01T00:00:00.000Z';
function experiment(patch={}){
  return {scope:{factory:F,authorization:'isolated-test'},evidence:'synthetic',origin:opening,horizon:10,
    snapshot:{reference:'fixture-v1',asOf:opening,availability:'opening-cutoff'},assumptions:['hourly controlled events'],
    policy:{version:'fixture-priorities',currency:'QAR',volumeUnit:'m3'},products:[product()],materials:[material],lines:[line],
    orders:[],receipts:[],protectedJobs:[],replenishment:[],events:[],forecasts:[],...patch};
}
const run=patch=>compareShadowScenarios(freezeShadowExperiment(experiment(patch)));
const m=(r,side='forecast')=>r[side].metrics.products[0];

test('same-bucket totals and incremental basis conserve confirmed, fulfilled, and reserved quantities',()=>{
  for(const [forecast,total,residual,combined] of [[100,70,30,100],[100,100,0,100],[100,140,0,140],[0,70,0,70],[100,0,100,100]]){
    const f=predicted(forecast), o={...f,id:'order',total};
    const answer=consumeForecast(f,[o]);assert.equal(answer.residual,residual);assert.equal(answer.combined,combined);
  }
  const incremental=predicted(25,{basis:'incremental'});
  const o={...incremental,id:'order',total:70,shipped:20,reservation:25,knownAtOrigin:60};
  assert.deepEqual(consumeForecast(incremental,[o]),{confirmed:70,fulfilled:20,outstanding:50,reserved:25,residual:15,combined:85});
  for(const patch of [{factory:P},{product:'another'},{unit:'kg'},{population:'other'},{from:1},{target:'gross-bookings'}])
    assert.throws(()=>consumeForecast(incremental,[{...o,...patch}]),/incompatible/);
  assert.throws(()=>consumeForecast(incremental,[o,o]),/duplicate/);
});

test('same frozen inputs improve on-time service in a useful synthetic forecast',()=>{
  const input=freezeShadowExperiment(experiment({events:[arriving('D',30)],forecasts:[predicted(30)]}));
  const r=compareShadowScenarios(input);
  assert.deepEqual(compareShadowScenarios(input),r);
  assert.equal(r.forecast.proposed[0].from,0);assert.equal(r.forecast.proposed[0].until,4);
  assert.equal(r.baseline.proposed[0].from,4);assert.equal(r.forecast.proposed.length,1);
  assert.equal(m(r,'baseline').late,30);assert.equal(m(r).onTimeRate,1);
  assert.equal(m(r).ending,0);assert.equal(m(r,'baseline').ending,0);
  assert.equal(r.forecast.metrics.production.productiveHours,3);
  assert.equal(r.forecast.metrics.production.setupHours,1);
  assert.equal(r.forecast.metrics.production.material[0].quantity,30);
  assert.equal(r.comparison.find(row=>row.metric==='pipe.onTimeRate').percentagePoints,100);
  assert.equal(r.comparison.find(row=>row.metric==='pipe.onTimeRate').relative,null);
  assert.throws(()=>compareShadowScenarios({...input,horizon:9}),/identity changed/);
  if(process.env.FACTORY_LEAN_SHADOW_EVIDENCE==='1') console.log('SHADOW '+JSON.stringify({scenario:'useful',id:input.id,baseline:m(r,'baseline'),forecast:m(r)}));
});

test('overestimation leaves excess inventory and unknown occupancy and costs remain unavailable',()=>{
  const p={...product(),volumePerUnit:null,valuePerUnit:null,holdingPerUnitHour:null};
  const r=run({products:[p],events:[arriving('D',10)],forecasts:[predicted(30)]});
  assert.equal(m(r).ending,20);assert.equal(m(r).average,12);
  assert.equal(m(r,'baseline').ending,0);
  assert.equal(r.forecast.metrics.warehouse.peak,null);
  assert.equal(r.forecast.metrics.finance.holdingCost,null);
  assert.equal(r.forecast.metrics.finance.averageInventoryValue,null);
  if(process.env.FACTORY_LEAN_SHADOW_EVIDENCE==='1') console.log('SHADOW '+JSON.stringify({scenario:'overestimate',baseline:m(r,'baseline'),forecast:m(r)}));
});

test('wrong product can consume shared materials and worsen service',()=>{
  const other=capability('other',[transition(),transition('other',0)]);
  const r=run({products:[product(),product('other')],materials:[{...material,onHand:20}],
    lines:[{...line,capabilities:[capability('pipe',[transition(),transition('other',2)]),other]}],
    events:[arriving('D',20,4,7)],forecasts:[predicted(20,{product:'other'})]});
  assert.equal(m(r,'baseline').delivered,20);assert.equal(m(r).outstanding,20);
  assert.equal(r.forecast.metrics.products[1].ending,20);
  assert.ok(r.forecast.metrics.production.unresolved.some(x=>x.product==='pipe'&&x.quantity===20));
  if(process.env.FACTORY_LEAN_SHADOW_EVIDENCE==='1') console.log('SHADOW '+JSON.stringify({scenario:'worse',baseline:m(r,'baseline'),forecast:m(r)}));
});

test('opening reservations, allocated incoming and already fulfilled stock are counted once',()=>{
  const r=run({products:[{...product(),onHand:20,held:5}],orders:[{...order('O',60,6),fulfilled:20,reserved:15},order('B',15,7)],
    receipts:[known({id:'SUP',stock:'pipe',unit:'m',quantity:10,at:3,lineId:'B'})],forecasts:[predicted(75)]});
  assert.equal(m(r).requested,55);assert.equal(m(r).delivered,55);
  assert.equal(r.forecast.proposed.reduce((n,j)=>n+j.quantity,0),30);
  assert.equal(m(r).ending,5);assert.equal(m(r).held,5);assert.equal(m(r).reserved,0);
  assert.throws(()=>run({products:[{...product(),onHand:5}],orders:[{...order('O',15),reserved:10}]}),/opening reservation/);
});

test('protected supply and maintenance occupy their original windows, with explicit startup and replenishment lead',()=>{
  const l={...line,blocks:[{from:0,until:2}],capabilities:[capability('pipe',[transition(null,2,[resin(1)]),transition('pipe',1,[resin(1)])])]};
  const r=run({lines:[l],orders:[order('O',50,8)],protectedJobs:[known({id:'approved',line:'L1',product:'pipe',unit:'m',
    from:2,until:4,quantity:20,materials:[resin(20)]})]});
  assert.deepEqual(r.baseline,r.forecast);
  assert.deepEqual(r.forecast.proposed.map(j=>[j.from,j.until,j.quantity]),[[4,8,30]]);
  assert.equal(r.forecast.metrics.production.material[0].quantity,51);
  assert.equal(r.forecast.metrics.production.utilization,null);
  assert.equal(r.forecast.metrics.production.scrap,null);
  assert.ok(r.forecast.outcomes.some(o=>o.id==='approved'&&o.at===4&&o.protected));
});

test('material arrivals, capacity, setup and scrap constrain preparation before a due event',()=>{
  const r=run({materials:[{...material,onHand:0}],lines:[{...line,open:[{from:0,until:6}],capabilities:[
    capability('pipe',[transition(null,2,[resin(2)]),transition('pipe',0)])]}],
    receipts:[known({id:'MAT',stock:'resin',unit:'kg',quantity:23,at:2})],events:[arriving('D',30,5,5)],forecasts:[predicted(10)]});
  assert.deepEqual(r.forecast.proposed.map(j=>[j.from,j.until,j.quantity]),[[2,5,10]]);
  assert.equal(m(r).outstanding,20);assert.equal(m(r).onTimeRate,1/3);
  assert.deepEqual(r.forecast.metrics.production.scrap,[{stock:'resin',unit:'kg',quantity:2}]);
  assert.equal(r.forecast.metrics.finance.scrapCost,4);
  assert.equal(m(r).backorderQuantityHours,100);
});

test('preparation on another line cannot take materials committed to a protected job',()=>{
  const second={...line,id:'L2',capabilities:[capability('other',[transition(),transition('other',0)])]};
  const r=run({products:[product(),product('other')],lines:[line,second],materials:[{...material,onHand:20}],
    protectedJobs:[known({id:'approved',line:'L1',product:'pipe',unit:'m',from:4,until:6,quantity:20,materials:[resin(20)]})],
    forecasts:[predicted(20,{product:'other'})],events:[arriving('D',20,6,6)]});
  assert.equal(r.forecast.proposed.length,0);
  assert.equal(m(r).onTimeRate,1);
  assert.deepEqual(r.forecast,r.baseline);
});

test('approved replenishment takes priority over optional forecast preparation',()=>{
  const other=capability('other',[transition(),transition('other',0)]);
  const r=run({products:[product(),product('other')],lines:[{...line,capabilities:[capability(),other]}],
    materials:[{...material,onHand:20}],replenishment:[known({id:'approved-target',product:'pipe',unit:'m',due:7,quantity:20,authority:'fixture-target-v1'})],
    forecasts:[predicted(20,{product:'other'})]});
  assert.equal(r.forecast.proposed[0].reason,'approved-replenishment');
  assert.deepEqual(r.forecast,r.baseline);
  assert.equal(r.forecast.metrics.products[0].ending,20);
});

test('future disruption interrupts preparation after reveal and does not move protected production',()=>{
  const r=run({events:[{id:'outage',factory:F,kind:'disruption',line:'L1',at:2,until:10},arriving('D',30,4,4)],
    forecasts:[predicted(30)]});
  assert.equal(r.forecast.proposed[0].from,0);assert.ok(r.forecast.outcomes.some(o=>o.state==='interrupted'&&o.at===2));
  assert.equal(m(r).ending,0);assert.equal(m(r).outstanding,30);
  assert.equal(r.forecast.metrics.production.material[0].quantity,30);
  assert.equal(r.baseline.proposed.length,0);
});

test('known commitments, amendments and cancellations are causal, and undated lines stay separate',()=>{
  const events=[arriving('D',20,3,6),{id:'amend',factory:F,kind:'revision',lineId:'D',at:4,total:10},
    {id:'cancel',factory:F,kind:'revision',lineId:'D',at:5,total:0},arriving('U',7,8,null)];
  const r=run({events,forecasts:[predicted(20)],lines:[{...line,open:[{from:6,until:10}]}]});
  assert.equal(m(r).requested,7);assert.equal(m(r).datedRequested,0);assert.equal(m(r).onTimeRate,null);
  assert.equal(m(r).late,0);assert.equal(r.baseline.proposed[0].from,8);
  assert.throws(()=>run({orders:[{...order('future',10),knownAt:2}]}),/future information/);
  assert.throws(()=>run({events:[{...arriving('cross',10),factory:P}]}),/scope/);
  assert.throws(()=>run({forecasts:[predicted(10,{target:'net-demand'})]}),/delivery timing/);
  assert.throws(()=>run({forecasts:[predicted(10),predicted(15,{id:'F2'})]}),/multiple forecasts/);
});

test('read-only canonical eligibility rejects writable sessions and scopes exact product ownership',async()=>{
  await assert.rejects(()=>readCanonicalShadowEligibility(async()=>[{readOnly:false,repeatable:true}],{factory:F,product:P}),/read-only/);
  await assert.rejects(()=>readCanonicalShadowEligibility(async()=>[],{factory:'invalid',product:P}),/product scope/);
  const calls=[];
  const result=await readCanonicalShadowEligibility(async sql=>{
    calls.push(sql);return calls.length===1?[{readOnly:true,repeatable:true}]:[];
  },{factory:F,product:P});
  assert.equal(result.reason,'productOutsideScope');
  assert.equal(calls.length,2);assert.ok(calls.every(sql=>sql.startsWith('select ')));
  assert.match(calls[1],new RegExp(`where p.factory_id='${F}'::uuid and p.id='${P}'::uuid`));
});

const v2=patch=>compareShadowScenarios(freezeShadowExperiment(experiment(patch),{version:protectedShadowVersion}));
const incrementalCap=id=>({...capability(id,[transition(),transition(id,0)]),increment:5,receiptLag:0});

test('known customer work on a later-opening line outranks optional preparation on an earlier line',()=>{
  const early={...line,id:'A',capabilities:[incrementalCap('other')]};
  const later={...line,id:'B',open:[{from:3,until:10}],capabilities:[incrementalCap('pipe')]};
  const r=v2({products:[product(),product('other')],materials:[{...material,onHand:20}],lines:[early,later],
    orders:[{...order('firm',20,7),dispatchAt:7}],forecasts:[predicted(20,{product:'other'})]});
  assert.equal(r.forecast.proposed.length,1);
  assert.deepEqual(r.forecast.proposed[0],{...r.baseline.proposed[0],line:'B',reason:'customer',quantity:20});
  assert.equal(r.forecast.proposed[0].from,3);
  assert.equal(m(r).onTimeRate,1);
});

test('terminal work and supply remain visible, and unelapsed due dates do not enter service denominators',()=>{
  const r=v2({products:[{...product(),onHand:7}],lines:[{...line,open:[{from:0,until:14}],capabilities:[incrementalCap('pipe')]}],
    protectedJobs:[known({id:'running',line:'L1',product:'pipe',unit:'m',from:-2,until:12,receiptAt:13,quantity:20,materials:[],openingBasis:'materials-already-issued'})],
    receipts:[known({id:'future',stock:'pipe',unit:'m',quantity:10,at:15,lineId:'later'})],
    orders:[{...order('later',20,16),dispatchAt:16,reserved:7},{...order('today',6,8),dispatchAt:null},{...order('undated',3,null),dispatchAt:null}]});
  assert.equal(m(r).datedRequested,6);assert.equal(m(r).lateOutstanding,6);
  assert.equal(m(r).notYetDueOutstanding,20);assert.equal(m(r).undatedOutstanding,3);
  assert.equal(m(r).reserved,7);assert.equal(m(r).ending,7);
  assert.equal(r.forecast.terminal.work[0].id,'running');assert.equal(r.forecast.terminal.receipts[0].id,'future');
  assert.equal(r.forecast.proposed.length,0);assert.equal(r.forecast.metrics.production.material.length,0);
});

test('opening continuation credits only remaining output, with explicit dispatch and production increments',()=>{
  const r=v2({orders:[{...order('O',23,5),dispatchAt:5}],lines:[{...line,capabilities:[incrementalCap('pipe')]}],
    protectedJobs:[known({id:'running',line:'L1',product:'pipe',unit:'m',from:-2,until:2,receiptAt:2,quantity:11,materials:[],openingBasis:'materials-already-issued'})]});
  assert.equal(r.forecast.outcomes.find(row=>row.id==='running').quantity,11);
  assert.equal(r.forecast.proposed[0].quantity,10);assert.equal(m(r).outstanding,2);
  assert.equal(r.forecast.metrics.production.material[0].quantity,10);
  assert.ok(r.forecast.outcomes.filter(row=>row.state==='fulfilled').every(row=>row.at>=5));
});

test('physical receipt follows production completion and gates shipment and terminal stock',()=>{
  const runAt=receiptLag=>v2({orders:[{...order('O',10,3),dispatchAt:2}],lines:[{...line,capabilities:[{...incrementalCap('pipe'),receiptLag}]}]});
  const onHand=runAt(2).forecast;
  assert.deepEqual(onHand.outcomes.map(o=>[o.state,o.at]),[['completed',2],['production-receipt',4],['fulfilled',4]]);
  assert.equal(onHand.proposed.length,1);
  const beyond=runAt(12).forecast;
  assert.equal(beyond.proposed.length,1);
  assert.ok(!beyond.outcomes.some(o=>o.state==='production-receipt'));
  assert.equal(beyond.terminal.pendingProductionReceipts[0].at,14);
  assert.equal(beyond.metrics.products[0].ending,0);
});

test('Basic Planning parity uses existing rate, duration, protected placement and rejection logic',()=>{
  const at=Date.parse('2026-12-01T08:00:00Z');
  const item={id:'candidate',product_id:'pipe',unit:'meter',status:'planned',target_quantity:'20'};
  const control={order:item,lines:[{id:'L1'}],centers:[{id:'WC1',line_id:'L1'}],
    capabilities:[{work_center_id:'WC1',product_id:'pipe',rate:10,rate_unit:'meter',setup_minutes:60}],
    jobs:[{...item,id:'frozen',line_id:'L1',start_time:new Date(at).toISOString(),expected_finish:new Date(at+3600000).toISOString()}],
    site:{timezone:'UTC',working_days_mask:127,workday_start:'07:00',workday_end:'17:00'},maintenance:[],now:at};
  const rows=reviewPlanningRules(control);
  for(const rule of ['lineCompatibility','duration:L1','protectedInterval:frozen'])
    assert.equal(rows.find(row=>row.rule===rule).classification,'exact-agreement');
  assert.equal(rows.find(row=>row.rule==='requestedPlacement:L1').basic,'planningOverlap');
  const finer=reviewPlanningRules({...control,order:{...item,target_quantity:'15'}});
  assert.equal(finer.find(row=>row.rule==='duration:L1').classification,'explained-policy-difference');
  const wrongUnit=reviewPlanningRules({...control,order:{...item,unit:'kg'}});
  assert.equal(wrongUnit.find(row=>row.rule==='duration:L1').basic,'planningMissingRate');
  assert.equal(wrongUnit.find(row=>row.rule==='duration:L1').shadow,'rejected');
});

const v3=patch=>compareShadowScenarios(freezeShadowExperiment(experiment({openingOutputs:[],
  materials:[{...material,openingPhysical:material.onHand}],lines:[{...line,capabilities:[incrementalCap('pipe')]}],...patch}),
{version:reconciledShadowVersion}));
const deferred=known({id:'prior-recording',product:'pipe',unit:'m',recognition:'deferred-credit',recorded:14,accepted:8,rejected:2,
  unfinished:3,qualityPending:1,received:3,receiptAt:1});

test('remaining opening work and accepted output are recognized once without reissuing material',()=>{
  const r=v3({products:[{...product(),onHand:3}],materials:[{...material,onHand:4,openingPhysical:10}],openingOutputs:[deferred],
    orders:[{...order('O',20,5),fulfilled:2,reserved:3,dispatchAt:4}],protectedJobs:[known({id:'opening-work',
      line:'L1',product:'pipe',unit:'m',from:-2,until:3,receiptAt:4,quantity:10,materials:[],openingBasis:'materials-already-issued',
      openingExecution:{reference:'authorized-remaining',authorizedTarget:50,executableRemaining:10,
        custody:[{...resin(6),usedOnCompletion:4}]}})]});
  assert.deepEqual(r.forecast.outcomes.filter(row=>row.state==='production-receipt').map(row=>[row.id,row.quantity]),
    [['prior-recording',5],['opening-work',10]]);
  assert.deepEqual(r.forecast.terminal.openingCustody,[{item:'opening-work',material:'resin',unit:'kg',issued:6,used:4,remaining:2}]);
  assert.deepEqual(r.forecast.metrics.production.material,[]);
  assert.equal(r.forecast.proposed.length,0);
  assert.equal(m(r).requested,18);assert.equal(m(r).delivered,18);assert.equal(m(r).ending,0);
});

test('unknown receipts and dispatch remain pending, and legacy acknowledgments cannot credit stock again',()=>{
  const later={...deferred,receiptAt:null};
  const legacy={...deferred,id:'legacy-credit',recognition:'legacy-credited',receiptAt:null};
  const setup={products:[{...product(),onHand:8}],openingOutputs:[later,legacy],orders:[{...order('O',15,6),dispatchAt:null}]};
  const r=v3(setup);
  assert.equal(m(r).ending,8);assert.equal(m(r).outstanding,15);assert.equal(m(r).onTimeRate,null);
  assert.equal(m(r).timingAssessment,'unavailable-pending-receipt');
  assert.deepEqual(r.forecast.terminal.pendingProductionReceipts.map(row=>[row.id,row.quantity,row.at]),[['prior-recording',5,null]]);
  assert.equal(r.forecast.proposed.length,0);
  assert.throws(()=>v3({...setup,openingOutputs:[later,{...legacy,receiptAt:2}]}),/unreceived accepted output/);
  assert.throws(()=>v3({...setup,receipts:[known({id:'duplicate',output:later.id,stock:'pipe',unit:'m',quantity:5,at:2})]}),/duplicate opening output/);
  assert.throws(()=>v3({...setup,openingOutputs:[{...later,recorded:13}]}),/conserve/);
});

test('operational evidence distinguishes exact custody, release, credit, acknowledgment and dispatch',()=>{
  const group=(rows,truncated=false)=>({rows,truncated});
  const quality={output:'out',output_group:'finished',released:'8.125',received_net:'3.004',missing_operations:0,quality_pending:false,quality_hold:false};
  const snapshot={executionAmounts:group([{item:'run',unit:'m',executable_remaining:'2.095'}]),execution:group([{id:'active',item_id:'run'}]),
    transfers:group([]),recordings:group([{entry:'old',item:'run',legacy_credited:'2.125',legacy_acknowledged_at:null}]),stockDebits:group([]),
    orderCustody:group([{issued:'9.101',consumed:'4.762',returned:'1.240',return_pending:'0.001',unit:'kg'},
      {issued:'1.0',consumed:'1.1',returned:'0',return_pending:'0',unit:'kg'}]),receiptEvents:group([]),unfinished:group([]),
    qualityGroups:group([quality,{...quality,output_group:'unfinished',missing_operations:1},{...quality,output_group:'pending',quality_pending:true}]),
    dispatchRules:group([{line:'L',outstanding:'4',reserved:'2',pooled_quantity:'0',release_separately:false}])};
  const mapped=interpretOpeningOperations(snapshot);
  assert.equal(mapped.execution[0].restriction,'canonical-continuation-unverified');
  assert.equal(mapped.execution[0].executableRemaining,'2.095');
  assert.equal(mapped.custody[0].held,'3.099');assert.equal(mapped.custody[0].uncommittedHeld,'3.098');
  assert.equal(mapped.custody[1].held,null);
  assert.equal(mapped.output.legacy[0].restriction,'legacy-credit-never-receive-again');
  assert.equal(mapped.output.manufactured[0].pendingFinished,'5.121');
  assert.equal(mapped.output.manufactured[0].futureAvailableAt,null);
  assert.equal(mapped.output.manufactured[1].pendingFinished,null);assert.equal(mapped.output.manufactured[2].pendingFinished,null);
  assert.equal(mapped.dispatch[0].futureDispatchAt,null);
  assert.equal(interpretOpeningOperations({...snapshot,receiptEvents:group([],true)}).output,null);
});
