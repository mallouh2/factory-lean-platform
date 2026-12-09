import test from 'node:test';
import assert from 'node:assert/strict';
import {freezeCapacityStudy} from '../src/services/aps3c-capacity-contract.mjs';
import {evaluateCapacity} from '../src/services/aps3c-occupancy.mjs';

const row=(id,fields={})=>({id,factory:'factory',warehouse:'warehouse',...fields});
const at=hour=>`2026-12-09T${String(hour).padStart(2,'0')}:00:00.000Z`;
const provenance={availableAt:at(8),source:'independent controlled fixture',revision:'1'};
const constraint=(id,dimension,unit,extra={})=>row(id,{resource:'rack-zone',dimension,unit,mandatory:true,...extra});
const limit=(id,name,value,from=8,until=16,extra={})=>row(id,{constraint:name,zone:'zone',value,from:at(from),until:at(until),
  authority:'controlled',precision:0,coverage:'complete',...provenance,...extra});
const load=(id='load',product='pipe',unit='bundle')=>row(id,{product,unit,packaging:'verified pack type',source:'fixture-load'});
const opening=(q,id='load',zone='zone',unit='bundle')=>row(`opening-${id}-${zone}`,{
  zone,load:id,unit,quantity:q,physicallyPresent:true,...provenance,availableAt:at(9),
});
const factor=(id,name,method,params={})=>row(id,{...provenance,authority:'controlled',zone:'zone',constraint:name,from:at(8),until:at(16),
  product:'pipe',stockUnit:'bundle',packaging:'verified pack type',method,...params});
const packing=factor('pack','positions','packing',{unitsPerPackage:'1',positionsPerPackage:'1',stackingRule:'verified single position per package'});
const action=(id,kind,q,time,extra={})=>row(id,{movement:`physical-${id}`,classification:'confirmed',load:'load',zone:'zone',unit:'bundle',quantity:q,
  timing:time==null?null:{earliest:at(time),latest:at(time)},kind,after:[],...provenance,...extra});
function study(patch={}){
  return {scope:{factory:'factory',warehouse:'warehouse',zone:'zone'},evidence:'synthetic',asOf:at(9),until:at(13),
    opening:{at:at(9),coverage:'complete',reference:'opening survey',positions:[opening('85')]},
    locations:[row('zone'),row('holding')],constraints:[constraint('positions','positions','position')],limits:[limit('cap','positions','100')],
    loads:[load()],conversions:[packing],movements:[],...patch};
}
const run=(patch,options)=>evaluateCapacity(freezeCapacityStudy(study(patch)),options);
const m=(r,path='conservative',index=0)=>r[path].measurements[index];

test('independent R07 calculation finds peak 110 and closing 90, or peak 90 after earlier departure',()=>{
  const inputs=[action('receipt','inbound','25',10),action('dispatch','outbound','20',11)];
  const result=run({movements:inputs},{candidateMovementIds:['receipt']});
  assert.equal(result.status,'projected-breach');
  assert.equal(m(result).peak.occupancy,'110');assert.equal(m(result).firstBreach.at,at(10));
  assert.equal(m(result).maxExceedance,'10');assert.equal(m(result).ending.occupancy,'90');
  assert.equal(m(result).durationAboveMs,3600000);assert.equal(m(result).remainingCapacity,'10');
  assert.equal(result.candidateReceiptImpact[0].introducesBreach,true);
  const before=run({movements:[...inputs.slice(0,1),action('dispatch','outbound','20',9,{timing:{earliest:'2026-12-09T09:30:00.000Z',latest:'2026-12-09T09:30:00.000Z'}})]});
  assert.equal(before.status,'within-supported-scope');assert.equal(m(before).peak.occupancy,'90');
  assert.equal(m(before).maxExceedance,'0');assert.equal(m(before).ending.occupancy,'90');
  if(process.env.FACTORY_LEAN_CAPACITY_EVIDENCE==='1') console.log('CAPACITY '+JSON.stringify({case:'R07',late:m(result),early:m(before)}));
});

test('unsequenced equal-time events use inbound-first bound and keep expected order unresolved',()=>{
  const inbound=action('receipt','inbound','25',10), outbound=action('dispatch','outbound','20',10);
  const r=run({movements:[outbound,inbound]});
  assert.equal(r.expected.failure.reason,'unknown-same-time-order');
  assert.equal(m(r).peak.occupancy,'110');assert.equal(r.conservative.certifiedUpperBound,true);
  const sequenced=run({movements:[{...outbound,sequence:1},{...inbound,sequence:2}]});
  assert.equal(m(sequenced).peak.occupancy,'90');
  const linked=run({movements:[outbound,{...inbound,after:['dispatch']}]});
  assert.equal(linked.conservative.failure.reason,'unresolved-dependent-upper-bound');
  assert.equal(linked.conservative.certifiedUpperBound,false);
});

test('opening breach and future lower limit are distinct from an optional receipt',()=>{
  const limits=[limit('cap','positions','100',8,11),limit('later','positions','80',11,16,{revision:'2'})];
  const r=run({limits});assert.equal(r.status,'projected-breach');assert.equal(m(r).firstBreach.at,at(11));
  assert.equal(m(r).firstBreach.event,null);assert.equal(m(r).maxExceedance,'5');
  const openingBreach=run({opening:{...study().opening,positions:[opening('110')]},movements:[action('candidate','inbound','2',11)]},
    {candidateMovementIds:['candidate']});
  assert.equal(openingBreach.status,'opening-breach');assert.equal(openingBreach.candidateReceiptImpact[0].introducesBreach,false);
  assert.equal(openingBreach.candidateReceiptImpact[0].worsensBreach,true);
});

test('missing limits, conversions and opening positions never certify compliance',()=>{
  const missingLimit=run({limits:[]});assert.equal(m(missingLimit).opening.limit,null);assert.equal(missingLimit.status,'incomplete');
  const noScope=run({constraints:[],limits:[],conversions:[]});assert.ok(noScope.missing.includes('missing-capacity-configuration'));
  const unknown=run({opening:{...study().opening,coverage:'incomplete',positions:[]}});
  assert.equal(unknown.status,'incomplete');assert.equal(m(unknown).opening.subtotal,true);assert.equal(m(unknown).remainingCapacity,null);
  const noFactor=run({conversions:[]});assert.ok(noFactor.missing.includes('conversion:load'));
  const subtotalBreach=run({opening:{...study().opening,coverage:'incomplete',positions:[opening('105')]}});
  assert.equal(subtotalBreach.status,'opening-breach');assert.equal(m(subtotalBreach).firstBreach.subtotal,true);
  assert.equal(m(subtotalBreach).durationAboveMs,null);
});

test('simultaneous dimensions pack physical groups once and retain exact linear decimals',()=>{
  const r=run({constraints:[constraint('positions','positions','position'),constraint('mass','mass','kg'),constraint('area','area','m2'),
    constraint('volume','volume','m3'),constraint('product-count','product-quantity','bundle',{product:'pipe'})],
    limits:[limit('pos','positions','4'),limit('kg','mass','100'),limit('m2','area','10'),limit('m3','volume','10'),limit('bundles','product-count','25')],
    loads:[load('a'),load('b'),load('c','other')],opening:{...study().opening,positions:[opening('8','a'),opening('4','b'),opening('5','c')]},
    conversions:[{...packing,unitsPerPackage:'5'},{...packing,id:'other-pack',product:'other',unitsPerPackage:'5'},
      ...[['mass','2.125','3.2'],['area','0.1','0.2'],['volume','0.25','0.5']].flatMap(([name,a,b])=>[
        factor(name,name,'linear',{factor:a}),factor(name+'other',name,'linear',{factor:b,product:'other'})]),
      factor('qty','product-count','linear',{factor:'1'})]});
  assert.deepEqual(r.conservative.measurements.map(item=>item.opening.occupancy),['4','41.5','2.2','5.5','12']);
  assert.equal(r.bindingConstraint.id,'positions');assert.equal(r.status,'within-supported-scope');
});

test('linked transfers preserve different departure and arrival times, and atomic transfers move quantity once',()=>{
  const out=action('transfer-out','transfer-out','20',10,{transfer:'T'});
  const inbound=action('transfer-in','transfer-in','20',11,{zone:'holding',transfer:'T',after:[out.id]});
  const r=run({movements:[out,inbound]});assert.equal(m(r).ending.occupancy,'65');
  const atomic=action('atomic','atomic-transfer','20',10,{fromZone:'zone',toZone:'holding',verifiedAtomic:true});
  assert.equal(m(run({movements:[atomic]})).ending.occupancy,'65');
  assert.throws(()=>run({movements:[out,{...inbound,quantity:'19'}]}),/transfer/);
  assert.throws(()=>run({movements:[atomic,{...out,id:'other',movement:atomic.movement}]}),/duplicate physical/);
  const invalid=run({movements:[action('too-many','outbound','86',11)]});
  assert.equal(invalid.conservative.failure.reason,'negative-physical-balance');assert.equal(m(invalid).ending,null);
});

test('reservation, status, ownership and completion events never release physical occupancy',()=>{
  const r=run({movements:['reservation','quality-status','production-completed','ownership-in-transit','sales-confirmed','invoice','requested-delivery']
    .map((kind,i)=>action(String(i),kind,'900',10))});
  assert.equal(m(r).ending.occupancy,'85');assert.equal(m(r).peak.occupancy,'85');
});

test('overlapping timing windows yield different expected and conservative peaks',()=>{
  const inbound=action('receipt','inbound','25',10,{timing:{earliest:at(10),expected:at(12),latest:at(12)}});
  const outbound=action('dispatch','outbound','20',10,{timing:{earliest:at(10),expected:at(10),latest:at(13)}});
  const r=run({movements:[inbound,outbound]});
  assert.equal(m(r,'expected').peak.occupancy,'90');assert.equal(m(r).peak.occupancy,'110');
  const unknown=run({movements:[inbound,{...outbound,timing:null}]});
  assert.equal(m(unknown).ending.occupancy,'110');assert.equal(unknown.conservative.certifiedUpperBound,true);
  assert.equal(unknown.conservative.complete,false);assert.equal(m(unknown).remainingCapacity,null);
  const unknownInbound=run({movements:[{...inbound,timing:null}]});
  assert.equal(unknownInbound.status,'incomplete');assert.equal(unknownInbound.conservative.certifiedUpperBound,false);
  const conditional=run({movements:[{...inbound,classification:'conditional'},{...outbound,classification:'conditional'}]});
  assert.equal(m(conditional).ending.occupancy,'110');
  assert.ok(conditional.missing.includes('unconfirmed-physical-movement'));
});

test('explicit recovery checks every boundary without adding overflow capacity',()=>{
  const recovered={opening:{...study().opening,positions:[opening('110')]},recovery:{constraint:'positions',deadline:at(12),
    points:[{at:at(9),maximum:'110'},{at:at(11),maximum:'104'}],source:'controlled recovery',revision:'R1',authority:'controlled'}};
  assert.equal(run({...recovered,movements:[action('leave','outbound','12',10)]}).recovery.state,'within-supplied-trajectory');
  const worse=run({...recovered,movements:[action('in','inbound','1',10),action('leave','outbound','12',11)]});
  assert.equal(worse.recovery.state,'violates-trajectory');assert.equal(worse.recovery.firstViolation,at(10));
  assert.equal(run({opening:recovered.opening}).recovery,null);
});

test('versioned replay rejects mutations, cross-factory, wrong units and future knowledge',()=>{
  const base=freezeCapacityStudy(study({movements:[action('receipt','inbound','1',10)]}));
  assert.deepEqual(evaluateCapacity(base),evaluateCapacity(base));
  assert.throws(()=>evaluateCapacity({...base,until:at(14)}),/identity changed/);
  assert.throws(()=>run({movements:[action('receipt','inbound','1',10,{factory:'other'})]}),/scope/);
  assert.throws(()=>run({movements:[action('receipt','inbound','1',10,{unit:'kg'})]}),/movement/);
  assert.throws(()=>run({movements:[action('receipt','inbound','1',10,{availableAt:at(10)})]}),/cutoff/);
  assert.throws(()=>run({limits:[limit('bad','positions','100',8,16,{value:'100.5',precision:1})]}),/precision/);
});

test('known occupancy replays posted events and never assumes an elapsed dispatch occurred',()=>{
  const receipt=action('posted','inbound','25',10,{classification:'actual',availableAt:at(11)});
  const departure=action('elapsed','outbound','20',10);
  const result=run({asOf:at(11),movements:[receipt,departure]});
  assert.equal(m(result,'known').ending.occupancy,'110');
  assert.equal(m(result).ending.occupancy,'110');
  assert.equal(result.status,'known-actual-breach');
  assert.deepEqual(result.currentBreaches,['positions']);
  assert.ok(result.missing.includes('unreconciled-movement-at-cutoff'));
  const postedDeparture={...departure,classification:'actual',availableAt:at(11),timing:{earliest:at(11),latest:at(11)}};
  const recovered=run({asOf:at(11),movements:[receipt,postedDeparture]});
  assert.equal(recovered.status,'known-actual-breach');
  assert.deepEqual(recovered.currentBreaches,[]);
  assert.equal(m(recovered,'known').ending.occupancy,'90');
  assert.throws(()=>run({asOf:at(11),movements:[{...receipt,availableAt:at(9)}]}),/dated and visible/);
  assert.throws(()=>run({opening:{...study().opening,positions:[{...opening('85'),availableAt:at(10)}]}}),/opening position/);
});
