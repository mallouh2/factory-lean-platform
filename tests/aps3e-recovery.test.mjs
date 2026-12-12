import test from 'node:test';
import assert from 'node:assert/strict';
import {compareRecovery,freezeRecoveryStudy} from '../src/services/aps3e-recovery.mjs';

import {recoveryFixture as fixture,disposition,at,bound} from '../src/services/aps3e-recovery-fixture.mjs';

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
