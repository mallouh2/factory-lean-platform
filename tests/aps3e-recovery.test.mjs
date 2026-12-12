import test from 'node:test';
import assert from 'node:assert/strict';
import {freezeCapacityStudy} from '../src/services/aps3c-capacity-contract.mjs';
import {compareRecovery,freezeRecoveryStudy} from '../src/services/aps3e-recovery.mjs';

const at=h=>new Date(Date.UTC(2026,11,12,h)).toISOString();
const scope={factory:'f',product:'pipe',unit:'meter',order:'original',recording:'recording',lot:'lot',group:'group',
  requirement:'customer',planRevision:'3',qualityRevision:'4'};
const bound={...scope,source:'controlled',revision:'1',availableAt:at(0)};
const external={factory:'f',source:'controlled',revision:'1',approval:'controlled',availableAt:at(0)};
const physical={factory:'f',warehouse:'w',authority:'controlled',source:'controlled',revision:'1',availableAt:at(0)};
const raw={id:'owned-raw',item:'resin',unit:'kg',stage:'raw',pool:'raw'};
const wip={id:'owned-wip',item:'pipe',unit:'meter',stage:'wip',pool:'pipeline',run:'origin-run'};
const asOf=at(0), through=at(20), day='2026-12-12', end='2026-12-19';
const disposition=(source,kind='unfinished')=>({...source,kind,quality:{...source.quality,
  disposition:kind==='rejected'?'rework-authorized':'completion-eligible'}});
const amount=(q,f)=>String(Number(q)*f);

function fixture({available='60',required='100',lower='1',expected='1',upper='1',due=12,capacity='1000',
  costs={recovery:'200',replacement:'2000',combined:'1100'},payments={recovery:'0',replacement:'0',combined:'0'},budget='5000',
  plans=['recovery','replacement','combined'],unit='meter',recoveryStart=2}={}) {
  const ident={...scope,unit}, evidence={...bound,unit};
  const source={...evidence,run:'origin-run',recordingRevision:'record-v1',kind:'unfinished',initial:available,
    custody:{...evidence,state:'controlled-in-custody',available,warehouse:'w',zone:'z',load:'unfinished',capitalSlice:wip.id},
    quality:{...evidence,revision:'4',appliedRevision:'4',approval:'quality-decision',route:'finish',
      disposition:'completion-eligible',hold:false,reconciliationPending:false,available,requiredOperations:['cut']},debits:[]};
  const study=freezeCapacityStudy({
    scope:{factory:'f',warehouse:'w',zone:'z'},evidence:'synthetic',asOf,until:through,locations:[{...physical,id:'z'}],
    constraints:[{...physical,id:'space',resource:'z',dimension:'positions',unit:'position',mandatory:true}],
    limits:[{...physical,id:'limit',zone:'z',constraint:'space',value:capacity,precision:0,coverage:'complete',from:asOf,until:at(21)}],
    loads:['unfinished','finished'].map(id=>({...physical,id,product:'pipe',unit,packaging:'rack'})),
    conversions:[{...physical,id:'packing',zone:'z',constraint:'space',stockUnit:unit,product:'pipe',packaging:'rack',
      method:'packing',unitsPerPackage:'1',positionsPerPackage:'1',stackingRule:'one-layer',from:asOf,until:at(21)}],
    opening:{at:asOf,coverage:'complete',reference:'physical-count',positions:[{...physical,id:'opening',zone:'z',load:'unfinished',
      unit,quantity:available,physicallyPresent:true}]},movements:[]
  });
  const opening=(slice,quantity,total,order)=>({...external,id:slice.id,claim:'opening-'+slice.id,at:asOf,order,state:'actual',
    kind:'opening',slice:{...slice,unit:slice.id===wip.id?unit:slice.unit},quantity,
    ownership:{...external,state:'owned',effectiveAt:asOf},cost:{...external,currency:'QAR',status:'actual',amount:total,recognizedAt:asOf}});
  const capitalStudy={factory:'f',currency:'QAR',start:asOf,asOf,end:through,
    events:[opening(wip,available,'4000',0),opening(raw,'3000','3000',1)],
    coverage:{...external,scope:'whole-factory',complete:true,start:asOf,end:through},
    ceilings:[{...external,at:asOf,currency:'QAR',amount:'30000'}]};
  const input={effective:day,end,currency:'QAR',cash:'10000',reserve:'5000',budget,ceiling:'30000',
    cadence:'weekly',periods:[{start:day,inflows:'0',supplier:'0',operating:'0'}],obligations:[]};
  const settings={today:day,positions:[],active:{revision:1,input,effective_date:day,period_end:end}};
  const coverage={...evidence,
    customer:{...evidence,approval:'sales-current-commitment',due:at(due),shipmentMode:'partial'},
    incoming:[],input:{asOf,product:{id:'pipe',unit},stock:{onHand:'0',free:'0',reserved:'0',consistent:true},
      demand:[{id:'customer',outstanding:required,reserved:'0',blockedPhysical:'0',partialRelease:true}],links:[],items:[],purchased:[],events:[]}};
  const route=(id,kind,rate,operation,yieldBounds,perInput,fixed)=>({...evidence,id,kind,rate,outputUnit:unit,line:'line',workCenter:'machine',processRevision:'process-v1',
    operations:[operation],increment:'1',outputIncrement:'1',setupMs:0,qualityMs:60000,receiptMs:60000,
    qualityProtocol:'quality-check',receiptProtocol:'warehouse-check',yield:yieldBounds,expectedScrapKgPerInput:'0',
    materials:[{pool:'resin',unit:'kg',perInput,fixed}]});
  const routes=[route('finish','recovery','60','cut',{lower,expected,upper},'0.1','4'),
    route('make','replacement','20','extrude',{lower:'1',expected:'1',upper:'1'},'2','0')];
  const fixed={id:'prior',kind:'required',factory:'f',line:'line',start:asOf,finish:at(1),serviceAt:at(1),due:at(1)};
  const planning={...evidence,authority:'controlled-checked-fixed-plan',fixed:[fixed],maintenance:[],
    calendar:{id:'f',timezone:'UTC',working_days_mask:127,workday_start:'00:00',workday_end:'23:59'},
    lines:[{id:'line',factory_id:'f',archived:false}],centers:[{id:'machine',line_id:'line',factory_id:'f',archived:false}],
    capabilities:[{factory_id:'f',work_center_id:'machine',product_id:'pipe',rate:'60',rate_unit:unit}]};
  function candidate(kind,legs,cost=costs[kind],payment=payments[kind]){
    const movements=[],events=[];
    const capitalEvent=(id,kind,at,order,other)=>({...external,id,claim:id,kind,at,order,state:'projected',
      requirement:ident.requirement,...other});
    const definitions=legs.map(([type,qty,startHour],i)=>{
      const recovering=type==='recovery', route=routes[recovering?0:1];
      const start=at(startHour), finish=new Date(Date.parse(start)+Math.ceil(Number(qty)/Number(route.rate)*3600000)).toISOString();
      const qualityAt=new Date(Date.parse(finish)+60000).toISOString();
      const receipt=new Date(Date.parse(qualityAt)+60000).toISOString();
      const output=String(Math.floor(Number(qty)*Number(route.yield.upper)));
      const take='take-'+i, arrival='arrival-'+i, carry='carry-'+i, complete='complete-'+i;
      const move=(id,kind,load,at,quantity,after=[])=>({...evidence,...physical,id,movement:id,
        kind,load,zone:'z',unit,classification:'conditional',quantity,timing:{earliest:at,latest:at},after});
      if(recovering) movements.push(move(take,'outbound','unfinished',start,qty));
      if(output!=='0') movements.push(move(arrival,'inbound','finished',receipt,output,recovering?[take]:[]));
      const rawInput=recovering?String(Number(qty)*0.1+4):amount(qty,2);
      const slice={id:'working-'+i,stage:'wip',item:recovering?'pipe':'resin',unit:recovering?unit:'kg',
        pool:'working',run:recovering?'origin-run':'candidate-'+i};
      const materialId=recovering?'resin-'+i:carry;
      const resin={...slice,id:recovering?'working-resin-'+i:slice.id,item:'resin',unit:'kg'};
      const components=[{from:resin.id,quantity:rawInput}];
      if(recovering){
        events.push(capitalEvent(carry,'transfer',start,i*4+1,{from:wip.id,slice,quantity:qty}));
        components.push({from:slice.id,quantity:qty});
      }
      events.push(capitalEvent(materialId,'transfer',start,i*4+2,{from:raw.id,slice:resin,quantity:rawInput}));
      if(output!=='0') events.push(capitalEvent(complete,'complete',finish,i*4+3,{inputs:components,
        slice:{id:'output-'+i,stage:'finished',item:'pipe',unit,pool:'finished',run:slice.run},
        outputQuantity:output,classification:'finished-run'}));
      return {id:type,kind:type,route:route.id,input:qty,start,qualityAt,receipt,inputMovement:take,receiptMovement:arrival,
        carryEvent:carry,completionEvent:complete,materialMoves:[{pool:'resin',id:materialId}],
        destination:{warehouse:'w',zone:'z',load:'finished'},
        timing:{...evidence,qualityProtocol:'quality-check',receiptProtocol:'warehouse-check',
          custodyIssueAuthority:'dated-controlled-issue'}};
    });
    return {...evidence,kind,legs:definitions,movements,
      finance:{...evidence,settingsRevision:1,currency:'QAR',paymentCoverage:'all-incremental-effects',budgetCharge:payment,
        payments:[{...evidence,id:'payment',date:day,amount:payment,coverage:'incremental',origin:'additional-supported-expenditure'}],
        capital:{...external,requirement:'customer',events}},
      economics:{...evidence,currency:'QAR',model:'future-cost-v1',coverage:'complete-future-incremental-cost',
        newMaterials:'0',conversion:cost,handling:'0',other:'0'}};
  }
  const candidates={
    recovery:()=>candidate('recovery',[['recovery',available,recoveryStart]]),
    replacement:()=>candidate('replacement',[['replacement',required,2]]),
    combined:()=>candidate('combined',[['recovery','60',recoveryStart],['replacement','40',recoveryStart+1]])
  };
  return {scope:ident,asOf,through,source,coverage,planning,routes,candidates:plans.map(key=>candidates[key]()),
    ranking:{...evidence,mode:'economic',model:'future-cost-v1',authority:'controlled-comparison-policy'},
    material:{...evidence,pools:[{id:'resin',unit:'kg',supply:[{...evidence,id:'resin-opening',pool:'resin',materialUnit:'kg',
      quantity:'250',at:asOf,state:'usable'}],protected:[]}]},
    physical:{...evidence,studies:[{study,coverage:{study:study.id,authority:'controlled',through:asOf,from:asOf,horizon:through,gaps:[]}}]},
    finance:{...evidence,settings,capitalStudy,materialSlices:{resin:raw.id}}};
}

const evaluate=input=>{
  const study=freezeRecoveryStudy(input);
  return compareRecovery(study,{scope:study.scope,currentSnapshot:study.id});
};
const option=(result,kind)=>result.alternatives.find(row=>row.kind===kind);

test('REC01 compares four same-input paths and calculates 2 h, 110 kg and 900 independently',()=>{
  const result=evaluate(fixture());
  assert.equal(result.preferred,'combined',JSON.stringify(result.alternatives.map(({kind,state,reason,gaps,blockers})=>({kind,state,reason,gaps,blockers}))));
  assert.deepEqual(result.alternatives.map(row=>row.kind),['no-action','recovery','replacement','combined']);
  assert.equal(result.currentFinishedRecovery,'0');
  const base=option(result,'replacement'), combined=option(result,'combined');
  assert.deepEqual([base.productiveAndSetupMs,base.newMaterials.kg,base.estimatedCost],[5*3600000,'200','2000']);
  assert.deepEqual([combined.productiveAndSetupMs,combined.newMaterials.kg,combined.estimatedCost],[3*3600000,'90','1100']);
  assert.deepEqual([combined.conditionalRecovery,combined.replacementInput,combined.remainingRequirement],['60','40','0']);
  assert.deepEqual([combined.expectedSavings.timeMs,combined.expectedSavings.material.kg,combined.expectedSavings.amount],
    [(5-3)*3600000,String(200-90),String(2000-1100)]);
});

test('REC02 and REC08 require rejected rework authority and exclude irreversible scrap',()=>{
  const f=fixture({plans:['recovery','replacement']});
  f.source=disposition(f.source,'rejected');
  f.source.quality.approval=null;
  const denied=evaluate(f);
  assert.equal(denied.preferred,'replacement');
  assert.equal(option(denied,'recovery').reason,'quality-disposition-or-hold');
  assert.equal(option(denied,'replacement').replacementInput,'100');
  f.source.quality.approval='authorized-rework';
  assert.equal(option(evaluate(f),'recovery').conditionalRecovery,'60');
  f.source.kind='scrap';
  assert.equal(option(evaluate(f),'recovery').reason,'irrecoverable-scrap');
  assert.equal(evaluate(f).currentFinishedRecovery,'0');
});

test('REC03 credits only the lower yield bound and keeps both expected and possible output',()=>{
  const f=fixture({required:'100',available:'100',lower:'0.8',expected:'0.9',upper:'1',plans:['recovery'],unit:'piece'});
  const row=option(evaluate(f),'recovery');
  assert.deepEqual([row.conditionalRecovery,row.expectedRecovered,row.possibleRecovered,row.remainingRequirement],['80','90','100','20']);
  assert.equal(row.physical.reports[0].measurements[0].peak.occupancy,'100');
  f.coverage.customer.shipmentMode='complete';
  f.coverage.customer.otherLines='ready-by-due';
  assert.equal(option(evaluate(f),'recovery').onTimeCoverage,'0');
  f.routes[0].yield.expected=null;
  assert.equal(option(evaluate(f),'recovery').expectedRecovered,null);
});

test('REC04 source commitments and incoming allocations are never counted twice',()=>{
  const f=fixture({plans:['recovery']});
  f.source.debits=[{...bound,id:'commit',physicalClaim:'portion',kind:'committed',work:'completion-order',quantity:'40'}];
  f.coverage.input.links=[{line:'customer',item:'completion-order',quantity:'40',received:'0',released:'0'}];
  f.coverage.input.items=[{id:'completion-order',reference:'existing',totalAllocated:'40',available:'40',pending:'0',compatible:true,
    status:'planned',line:'line',starts:at(3),finish:at(4)}];
  f.coverage.incoming=[{...bound,item:'completion-order',originLot:'lot',quantity:'40',receipt:at(5)}];
  const result=evaluate(f);
  assert.equal(result.source.available,'20');
  assert.deepEqual([result.demand.incoming,result.demand.remaining],['40','60']);
  assert.equal(option(result,'recovery').reason,'source-available-quantity');
  f.source.debits.push({...f.source.debits[0],id:'duplicate-debit'});
  assert.equal(evaluate(f).source.reason,'source-custody-and-quantity');
  f.source.debits.pop();
  f.coverage.incoming[0].originLot='elsewhere';
  assert.equal(evaluate(f).reason,'source-incoming-commitment-reconciliation');
});

test('REC05 protects the earlier customer receipt over cheaper recovery',()=>{
  const f=fixture({required:'60',available:'60',recoveryStart:9,due:8,plans:['recovery','replacement']});
  const result=evaluate(f);
  assert.equal(result.preferred,'replacement');
  assert.equal(option(result,'recovery').tradeoff,'replacement-better-for-delivery');
  assert.equal(option(result,'recovery').estimatedCost,'200');
  assert.equal(option(result,'recovery').onTimeCoverage,'0');
});

test('REC06 carries 4,000 of owned WIP value without a new payment or capital increase',()=>{
  const f=fixture({required:'60',plans:['recovery']});
  const row=option(evaluate(f),'recovery');
  assert.equal(row.finance.capitalChange,'0');
  assert.equal(row.finance.capitalExposure,'0');
  assert.equal(row.finance.payment.incrementalCash,'0');
  assert.equal(f.finance.capitalStudy.events[0].cost.amount,'4000');
  f.candidates[0].finance.payments[0].origin='historical-WIP';
  assert.ok(option(evaluate(f),'recovery').gaps.includes('cash'));
});

test('REC07 missing route, release or allocation keeps the opportunity unverified',()=>{
  const f=fixture({plans:['recovery']});
  const initial=evaluate(f);
  assert.equal(initial.source.available,'60');
  f.candidates[0].legs[0].receipt=null;
  assert.equal(option(evaluate(f),'recovery').reason,'dated-quality-release-and-physical-receipt');
  f.routes=[];
  assert.equal(option(evaluate(f),'recovery').reason,'finishing-route-rate-setup-or-timing');
  f.coverage.input.demand.push({id:'another',outstanding:'10',reserved:'0',blockedPhysical:'0'});
  assert.equal(evaluate(f).reason,'shared-customer-allocation');
});

test('protected material, schedule, measured occupancy and finance constrain matched options',()=>{
  const f=fixture({plans:['recovery','replacement'],capacity:'90',payments:{recovery:'0',replacement:'5500'}});
  const r=evaluate(f);
  assert.deepEqual(option(r,'replacement').blockers,['warehouse','reserve','budget']);
  f.material.pools[0].supply[0].quantity='9';
  assert.equal(option(evaluate(f),'recovery').reason,'protected-material-availability');
  f.planning.maintenance.push({factory:'f',id:'maintenance',line:'line',start:at(2),finish:at(4)});
  assert.equal(option(evaluate(f),'recovery').reason,'protected-work-or-maintenance');
  f.planning.fixed[0].serviceAt=at(2);
  assert.equal(evaluate(f).state,'baseline-unresolved');
});

test('immutable matching, stale revisions and scope isolation preserve deterministic result',()=>{
  const f=fixture();
  const study=freezeRecoveryStudy(f);
  const input={scope:study.scope,currentSnapshot:study.id};
  assert.deepEqual(compareRecovery(study,input),compareRecovery(study,input));
  assert.equal(compareRecovery(study,{...input,currentSnapshot:'old'}).state,'stale');
  for(const key of ['factory','product','lot','order','qualityRevision','planRevision']){
    assert.equal(compareRecovery(study,{...input,scope:{...input.scope,[key]:'foreign'}}).state,'outside-source-scope');
  }
  f.source.quality.revision='3';
  assert.equal(option(evaluate(f),'recovery').reason,'quality-disposition-or-hold');
});
