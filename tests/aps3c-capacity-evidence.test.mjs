import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewCapacityEvidence} from '../src/services/aps3c-capacity-evidence.mjs';

const at=hour=>`2026-12-09T${String(hour).padStart(2,'0')}:00:00.000Z`;
const scope={kind:'zone',name:'Rack 1'};
const limits=[{id:'positions',dimension:'positions',unit:'position',value:'100',source:'controlled count'}];
const conversions=[{constraint:'positions',product:'pipe',unit:'meter',packaging:'bundle',unitsPerPackage:'1',
  positionsPerPackage:'1',stackingRule:'one layer',source:'controlled packing'}];
const opening={at:at(9),complete:true,reference:'opening count',differences:'',
  loads:[{id:'group',product:'pipe',unit:'meter',packaging:'bundle',quantity:'85',kind:'finished',source:'count'}]};
const approved={state:'approved',effective_at:at(8),recorded_at:at(9),revision:2,factory_id:'F',warehouse_id:'W',
  evidence:{scope,limits,conversions,opening}};
const move=(id,kind,quantity,hour,patch={})=>({ledger:'finished',movement:id,item:'pipe',unit:'meter',quantity,kind,
  warehouse:kind==='receipt'?'W':null,posted_at:at(hour),attributed_warehouse:'W',attribution_at:at(hour),attribution_revision:1,
  attribution:{scope,at:at(hour),group:'group',packaging:'bundle',source:'controlled proof'},...patch});
const check=(patch={})=>reviewCapacityEvidence({factory:'F',warehouse:'W',approved,asOf:at(13),coverageThrough:at(13),...patch});

test('unconfigured and draft evidence cannot feed approval or occupancy',()=>{
  assert.equal(check({approved:null}).state,'unconfigured');
  assert.equal(check({approved:{...approved,state:'draft'}}).state,'unconfigured');
  assert.equal(check({approved:{...approved,recorded_at:at(14)}}).state,'unconfigured');
  assert.throws(()=>check({factory:'other'}),/outside scope/);
});

test('approved physical base and attributed receipts/departures reproduce R07',()=>{
  const receive=move('R','receipt','25.0000000',10), ship=move('D','departure','20',11);
  const result=check({movements:[receive,ship]});
  const measurement=result.projection.conservative.measurements[0];
  assert.equal(result.state,'advisory-ready');
  assert.equal(result.opening[0].occupancy,'85');
  assert.equal(measurement.peak.occupancy,'110');
  assert.equal(measurement.ending.occupancy,'90');
  assert.equal(measurement.durationAboveMs,3600000);
  const early=move('D','departure','20',10,{posted_at:'2026-12-09T09:30:00.000Z',
    attribution:{...ship.attribution,at:'2026-12-09T09:30:00.000Z'}});
  assert.equal(check({movements:[receive,early]}).projection.conservative.measurements[0].peak.occupancy,'90');
  assert.throws(()=>check({movements:[receive,receive]}),/duplicate source/);
});

test('unknown locations, timing, truncation and incomplete shared loads withhold projections',()=>{
  const receipt=move('R','receipt','25',10);
  const pooled=move('D','departure','20',11,{attribution:null,attributed_warehouse:null});
  const result=check({movements:[receipt,pooled],truncated:true,coverageThrough:null});
  assert.deepEqual(result.missing,['movement-scope-truncated','reconcile-movement-coverage','attribute-departures']);
  assert.equal(result.projection,null);
  const other=check({movements:[{...receipt,attribution:{...receipt.attribution,scope:{kind:'zone',name:'Other'}}}]});
  assert.deepEqual(other.missing,['attribute-receipts']);
  const partial=check({approved:{...approved,evidence:{...approved.evidence,opening:{...opening,complete:false,
    loads:[{...opening.loads[0],quantity:'105'}]}}}});
  assert.equal(partial.opening,null);
  assert.equal(partial.knownBreach.occupancy,'105');
  assert.equal(partial.projection,null);
});

test('confirmed native receipt uses only expressly applicable whole-Warehouse linear conversion',()=>{
  const rule={constraint:'mass',product:'pipe',unit:'meter',packaging:'bundle',factor:'0.125',source:'gross load',nativeReceipt:true};
  const actual={...approved,evidence:{...approved.evidence,scope:{kind:'warehouse'},
    limits:[{id:'mass',dimension:'mass',unit:'kg',value:'20',source:'controlled limit'}],conversions:[rule]}};
  const movement=move('R','receipt','25',10,{attribution:null,attributed_warehouse:null});
  const accounting=move('O','opening_reference','999',10,{attribution:null,attributed_warehouse:null});
  const result=check({approved:actual,movements:[movement,accounting]});
  assert.equal(result.projection.known.measurements[0].ending.occupancy,'13.75');
  const unsupported=check({approved:{...actual,evidence:{...actual.evidence,conversions:[{...rule,nativeReceipt:false}]}},movements:[movement]});
  assert.deepEqual(unsupported.missing,['attribute-receipts']);
  assert.equal(unsupported.projection,null);
});

test('effective cutoffs and corrections preserve original accounting facts',()=>{
  const receipt=move('R','receipt','25',10);
  const overPrecision=check({movements:[{...receipt,quantity:'25.0000001'}]});
  assert.equal(overPrecision.opening[0].occupancy,'85');
  assert.equal(overPrecision.projection,null);
  assert.ok(overPrecision.missing.includes('verify-movement-quantity'));
  const correction={...receipt,attribution_at:at(14),attribution_revision:2};
  assert.deepEqual(check({movements:[correction]}).missing,['attribute-receipts']);
  const latePosting={...receipt,attribution:{...receipt.attribution,at:at(8)}};
  assert.deepEqual(check({movements:[latePosting]}).missing,['reconcile-late-posting']);
  assert.deepEqual(check({approved:{...approved,effective_at:at(10)}}).missing,['refresh-opening']);
});
