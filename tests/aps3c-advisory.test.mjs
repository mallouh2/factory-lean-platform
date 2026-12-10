import test from 'node:test';
import assert from 'node:assert/strict';
import {freezeCapacityStudy} from '../src/services/aps3c-capacity-contract.mjs';
import {assessWarehouseAdvisory,reviewWarehouseCandidateSnapshot,warehouseAdvisoryScope} from '../src/services/aps3c-advisory.mjs';
const time=n=>`2026-12-10T${String(n).padStart(2,'0')}:00:00.000Z`;
const row=(id,fields)=>({id,factory:'f',warehouse:'w',...fields});
const bound={authority:'controlled',availableAt:time(8),source:'controlled',revision:'1'};
const limit=row('limit',{...bound,zone:'z',constraint:'positions',value:'100',precision:0,coverage:'complete',from:time(8),until:time(20)});
const packing=row('pack',{...bound,zone:'z',constraint:'positions',stockUnit:'meter',product:'p',packaging:'case',
  method:'packing',unitsPerPackage:'1',positionsPerPackage:'1',stackingRule:'one layer',from:time(8),until:time(20)});
const movement=(id,timeAt,quantity,kind='outbound',extra={})=>row(id,{...bound,movement:id,zone:'z',load:'group',kind,
  classification:'confirmed',unit:'meter',quantity,timing:{earliest:time(timeAt),latest:time(timeAt)},after:[],...extra});
const sample=(q='85',movements=[],patch={})=>{
  const study=freezeCapacityStudy({scope:{factory:'f',warehouse:'w',zone:'z'},evidence:'synthetic',asOf:time(8),until:time(14),
    locations:[row('z',{})], constraints:[row('positions',{resource:'z',dimension:'positions',unit:'position',mandatory:true})],limits:[limit],
    loads:[row('group',{product:'p',unit:'meter',packaging:'case',source:'controlled'})],conversions:[packing],
    opening:{at:time(8),coverage:'complete',reference:'opening',positions:[row('open',{...bound,zone:'z',load:'group',unit:'meter',quantity:q,physicallyPresent:true})]},
    movements,...patch});
  const candidate={id:'item',revision:'2',requirement:'req',factory:'f',warehouse:'w',zone:'z',product:'p',unit:'meter',quantity:'25',
    start:time(8),finish:time(9),evidenceRevision:study.id};
  const receipt={id:'candidate-receipt',candidate:'item',revision:'2',study:study.id,warehouse:'w',zone:'z',group:'group',
    packaging:'case',product:'p',unit:'meter',quantity:'25',authority:'controlled',source:'receipt commitment',
    sourceRevision:'1',availableAt:time(8),timing:{earliest:time(10),latest:time(10)}};
  return {study,candidate,receipt,coverage:{study:study.id,reference:'controlled full scope',revision:'1',
    authority:'controlled',from:study.opening.at,through:study.asOf,horizon:study.until,gaps:[]}};
};
const run=(...args)=>assessWarehouseAdvisory(sample(...args));

test('R07 matched baseline and candidate expose the intraday excess and closing headroom',()=>{
  const late=run('85',[movement('depart',11,'20')]);
  const row=late.comparison.conservative[0];
  assert.deepEqual([late.state,row.baselinePeak.occupancy,row.peak.occupancy,row.maxExceedance,row.ending.occupancy,
    row.minimumHeadroom,row.remainingCapacity,row.firstBreach.at,row.durationAboveMs,row.incrementalPeak],
    ['projected-breach','85','110','10','90','-10','10',time(10),3600000,'25']);
  const early=run('85',[movement('depart',9,'20')]);
  assert.deepEqual([early.state,early.comparison.conservative[0].peak.occupancy,early.comparison.conservative[0].ending.occupancy],['no-projected-breach','90','90']);
});

test('distinguish unchanged opening breach, worsening and a lower effective limit',()=>{
  assert.equal(run('105',[movement('depart',9,'40')]).state,'existing-breach');
  assert.equal(run('105').state,'worsens-breach');
  const change=row('later',{...limit,id:'later',from:time(12),value:'80',revision:'2'});
  const result=run('85',[movement('depart',11,'20')],{limits:[{...limit,until:time(12)},change]});
  assert.equal(result.comparison.conservative[0].ending.limit,'80');
});

test('unverified same-time order permits the conservative comparison only',()=>{
  const simultaneous=sample('85',[movement('depart',9,'20'),movement('incoming',9,'10','inbound')]);
  const result=assessWarehouseAdvisory(simultaneous);
  assert.equal(result.state,'no-projected-breach');
  assert.equal(result.comparison.expected,null);
  assert.equal(result.comparison.conservative[0].peak.occupancy,'100');
});

test('coverage is bound to the whole capture and cannot conceal known or unsupported movements',()=>{
  const data=sample();
  assert.equal(assessWarehouseAdvisory({...data,coverage:null}).state,'incomplete');
  assert.equal(assessWarehouseAdvisory({...data,coverage:{...data.coverage,gaps:['unverified-staging']}}).comparison,null);
  assert.equal(run('85',[],{constraints:[row('positions',{resource:'z',dimension:'positions',unit:'position',mandatory:false})]}).state,'incomplete');
  const noTiming=assessWarehouseAdvisory({...data,receipt:{...data.receipt,timing:null}});
  assert.deepEqual(noTiming.missing,['verified-receipt-timing']);
  assert.equal(run('85',[movement('depart',9,'20','outbound',{timing:null})]).state,'incomplete');
  const partial=sample('105');
  const incomplete=assessWarehouseAdvisory({...partial,coverage:null});
  assert.ok(incomplete.knownBreach);
  assert.equal(incomplete.current,undefined);
  const unsupported=assessWarehouseAdvisory({...data,receipt:{...data.receipt,quantity:'1.0000001'}});
  assert.deepEqual(unsupported.missing,['verified-receipt-quantity']);
});

test('replace only a matching hypothetical receipt, detect duplicate receipt and stale or foreign scope',()=>{
  const old=movement('old',10,'20','inbound',{classification:'conditional',requirement:'req'});
  const data=sample('85',[old]);
  const replaced=assessWarehouseAdvisory({...data,receipt:{...data.receipt,replaces:'old'}});
  assert.equal(replaced.comparison.conservative[0].peak.occupancy,'110');
  assert.equal(replaced.comparison.conservative[0].baselinePeak.occupancy,'105');
  assert.equal(assessWarehouseAdvisory({...data,receipt:{...data.receipt,replaces:'wrong'}}).state,'candidate-unavailable');
  assert.equal(assessWarehouseAdvisory({...data,receipt:{...data.receipt,id:'old'}}).state,'candidate-unavailable');
  assert.equal(assessWarehouseAdvisory({...data,candidate:{...data.candidate,evidenceRevision:'old'}}).state,'stale');
  assert.equal(assessWarehouseAdvisory({...data,candidate:{...data.candidate,factory:'other'}}).state,'unauthorized-scope');
});

test('independent dimensions use exact linear arithmetic and packing groups round discretely',()=>{
  const data=sample('85.000001',[],{constraints:[row('positions',{resource:'z',dimension:'positions',unit:'position',mandatory:true}),
    row('mass',{resource:'z',dimension:'mass',unit:'kg',mandatory:true})],limits:[limit,{...limit,id:'gross',constraint:'mass',value:'500'}],
    conversions:[packing,{...packing,id:'factor',constraint:'mass',method:'linear',factor:'2.123456'}]});
  const result=assessWarehouseAdvisory(data);
  assert.equal(result.comparison.conservative[0].peak.occupancy,'111');
  assert.equal(result.comparison.conservative[1].peak.occupancy,'233.580162123456');
  assert.equal(result.comparison.binding.id,'positions');
  assert.deepEqual(result,assessWarehouseAdvisory(data));
});

test('only a separately supported later receipt is evaluated as a capacity-only alternative',()=>{
  const data=sample('85',[movement('depart',11,'20')]);
  const receipt={...data.receipt,id:'later',timing:{earliest:time(12),latest:time(13),expected:time(12)}};
  const result=assessWarehouseAdvisory({...data,alternatives:[
    {id:'later',kind:'later-receipt',receipt},{id:'customer',kind:'later-receipt',receipt,customerCommitment:true},
    {id:'protected',kind:'later-receipt',receipt,protectedWork:true},{id:'alternate',kind:'alternate-storage'}]});
  assert.deepEqual(result.alternatives.map(x=>x.state),['capacity-only','unsupported','unsupported','unsupported']);
  assert.equal(result.alternatives[0].outcome,'no-projected-breach');
  assert.equal(result.alternatives[1].reason,'customer-commitment');
  assert.equal(result.alternatives[2].reason,'protected-production');
});

test('live snapshot never invents coverage, receipt, or access',()=>{
  const requested={factory:'f',warehouse:'w',proposal:{start:time(8),finish:time(9)}};
  assert.equal(reviewWarehouseCandidateSnapshot({},requested).state,'unauthorized-scope');
  const capture={candidate:{id:'x',revision:'1'},warehouse:{id:'w'},line:true,capacity:{asOf:time(8),approved:null},protectedPlan:[]};
  const missing=reviewWarehouseCandidateSnapshot(capture,requested);
  assert.equal(missing.state,'unconfigured');
  assert.equal(missing.comparison,null);
  assert.equal(reviewWarehouseCandidateSnapshot({...capture,candidate:{id:'x',revision:'2'}},{...requested,expected:missing.revision}).state,'stale');
  assert.throws(()=>warehouseAdvisoryScope({factory:'x'}),{code:'22023'});
});
