import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assessInventoryCapital,compareInventoryCapital} from '../src/services/aps3d-capital.mjs';

const time=hour=>`2026-12-10T${String(hour).padStart(2,'0')}:00:00.000Z`;
const factory='controlled-factory';
const study=({events=[],ceilings=[],asOf=0,...other}={})=>({factory,currency:'QAR',start:time(0),asOf:time(asOf),end:time(10),
  coverage:{factory,source:'reconciled-opening',revision:'v1',approval:'controlled-approval',availableAt:time(0),scope:'whole-factory',complete:true,start:time(0),end:time(10)},
  events,ceilings,...other});
const evidence=(at=0)=>({factory,source:'controlled-doc',revision:'v1',approval:'controlled-approval',availableAt:time(at)});
const ownership=(hour,state='owned',available=hour)=>({...evidence(available),state,effectiveAt:time(hour)});
const cost=(amount,hour=0,currency='QAR')=>({...evidence(hour),status:'actual',currency,amount,recognizedAt:time(hour)});
const estimate=(amount,hour=1,currency='QAR')=>({...evidence(),status:'estimate',currency,amount,recognizedAt:time(hour),validFrom:time(0),expiresAt:time(10)});
const stage=(id,stage,other={})=>({id,stage,item:'resin',unit:'kg',pool:stage, ...other});
const finished=id=>stage(id,'finished',{item:'pipe',unit:'meter',run:'run-1'});
const wip=id=>stage(id,'wip',{run:'run-1'});
const event=(id,hour,kind,other={})=>({...evidence(),id,claim:`claim-${id}`,at:time(hour),order:0,kind,state:hour===0?'actual':'projected',...other});
const opening=(id,quantity,amount,kind='raw',other={})=>event(id,0,'opening',{slice:stage(id,kind),quantity,cost:cost(amount),ownership:ownership(0),...other});
const ceiling=(amount,hour=0,extra={})=>({...evidence(),currency:'QAR',at:time(hour),amount,...extra});
const candidate=(events=[],extra={})=>({...evidence(),requirement:'requirement-1',events,...extra});
const projected=(id,hour,kind,other={})=>event(id,hour,kind,{requirement:'requirement-1',...other});
const conversion=(amount,hour,other={})=>event('conversion',hour,'conversion',{from:'wip',classification:'eligible-conversion',cost:estimate(amount,hour),...other});

test('R08 owned transit transfers the acquisition value exactly once',()=>{
  const events=[event('owned-transit',0,'acquire',{ownership:ownership(0),slice:stage('transit','transit'),quantity:'30',cost:cost('600')}),
    event('physical-receipt',2,'transfer',{from:'transit',slice:stage('raw','raw'),quantity:'30'})];
  const result=assessInventoryCapital(study({events}));
  assert.equal(result.current.byStage.transit,'600');
  assert.equal(result.ending.byStage.transit,'0');
  assert.equal(result.ending.byStage.raw,'600');
  assert.deepEqual(result.changes.map(change=>change.amount),['600','0']);
  assert.equal(result.ending.total,'600');
});

test('R09 raw issue, eligible conversion, completion, acknowledgement and exit conserve value',()=>{
  const events=[opening('raw','30','600'),event('issue',1,'transfer',{from:'raw',slice:wip('wip'),quantity:'12'}),
    conversion('60',2),event('finish',3,'complete',{from:'wip',slice:finished('finished'),quantity:'12',outputQuantity:'16',classification:'finished-run'}),
    event('held',4,'custody',{from:'finished'}),event('receipt',5,'custody',{from:'finished'}),
    event('exit',7,'derecognize',{from:'finished',quantity:'16',classification:'sold-exit',ownership:ownership(7,'external',0)})];
  const result=assessInventoryCapital(study({events}));
  assert.equal(result.current.total,'600');
  assert.deepEqual(result.peak,{value:'660',at:time(2)});
  assert.equal(result.points.findLast(point=>point.at===time(5)).byStage.finished,'300');
  assert.equal(result.ending.total,'360');
  assert.equal(result.average,'558');
  assert.deepEqual(result.changes.map(change=>change.amount),['600','0','60','0','-300']);
});

test('partial multi-material completion conserves recurring residuals without rounding',()=>{
  const first=opening('a','3','1','wip',{slice:wip('a')});
  const second=opening('b','3','1','wip',{order:1,slice:wip('b')});
  const finish=event('partial-finish',1,'complete',{inputs:[{from:'a',quantity:'1'},{from:'b',quantity:'1'}],
    slice:finished('finished'),outputQuantity:'2',classification:'classified-actual-run'});
  const result=assessInventoryCapital(study({events:[first,second,finish]}));
  assert.equal(result.ending.byStage.finished,'2/3');
  assert.equal(result.ending.byStage.wip,'4/3');
  assert.equal(result.ending.total,'2');
  assert.deepEqual(result.positions.map(slice=>slice.cost),['2/3','2/3','2/3']);
  assert.deepEqual(result.positions.at(-1).roots,['a','b']);
});

test('weighted average uses eligible quantities and retains the residual',()=>{
  const ordered=[opening('a','2','20'),opening('b','8','160','raw',{order:1}),
    event('issue',1,'transfer',{method:'moving-weighted-average',from:'b',slice:wip('wip'),quantity:'3'})];
  const costing={...evidence(),method:'moving-weighted-average',pools:['raw']};
  const data=study({events:ordered,costing});
  const result=assessInventoryCapital(data);
  assert.equal(result.ending.byStage.wip,'54');
  assert.equal(result.ending.byStage.raw,'126');
  assert.equal(result.ending.total,'180');
  assert.deepEqual(result.positions.find(slice=>slice.id==='wip').roots,['a','b']);
  assert.deepEqual(assessInventoryCapital({...data,events:ordered.toReversed()}),result);
  assert.throws(()=>assessInventoryCapital({...data,costing:{...costing,method:'periodic-weighted-average'}}),/authorization/);
  const wrongUnit={...ordered[0],slice:{...ordered[0].slice,unit:'meter'}};
  assert.throws(()=>assessInventoryCapital({...data,events:[wrongUnit,...ordered.slice(1)]}),/incompatible weighted-average pool/);
  const missing={...ordered[0],cost:null};
  const unavailable=assessInventoryCapital({...data,events:[missing,...ordered.slice(1)]});
  assert.equal(unavailable.ending.byStage.raw,null);
  assert.equal(unavailable.ending.byStage.wip,null);
  assert.equal(unavailable.ending.total,null);
});

test('FX preserves exact historical capital and checks rate direction, scope and availability',()=>{
  const fx={...evidence(),recognizedAt:time(0),status:'actual',originalCurrency:'USD',baseCurrency:'QAR',direction:'base-per-original',rate:'0.70'};
  const raw=opening('raw','10','250','transit',{cost:{...cost('250',0,'USD'),fx}});
  const arrival=event('receipt',1,'transfer',{from:'raw',slice:stage('received','raw'),quantity:'10'});
  const studyWithFx=record=>study({events:[{...raw,cost:{...raw.cost,fx:record}},arrival]});
  assert.equal(assessInventoryCapital(studyWithFx(fx)).ending.total,'175');
  for(const record of [null,{...fx,factory:'other'},{...fx,direction:'original-per-base'},
    {...fx,availableAt:time(1)},{...fx,recognizedAt:time(1)},{...fx,approval:null}]){
    assert.equal(assessInventoryCapital(studyWithFx(record)).ending.total,null);
  }
  const estimateFx={...fx,...estimate('0.70',2,'USD'),expiresAt:time(2)};
  const acquisition=event('foreign',2,'acquire',{ownership:ownership(2,'owned',0),quantity:'10',slice:stage('raw','raw'),
    cost:{...estimate('250',2,'USD'),fx:estimateFx}});
  assert.equal(assessInventoryCapital(study({events:[acquisition]})).ending.total,null);
  acquisition.cost.fx.expiresAt=time(3);
  assert.equal(assessInventoryCapital(study({events:[acquisition]})).ending.total,'175');
});

test('R10 dated ceiling reports transition, breach duration and worsened controlled recovery',()=>{
  const raw=opening('raw','80','80000');
  const exit=event('planned-exit',6,'derecognize',{from:'raw',quantity:'10',classification:'exit',ownership:ownership(6,'external',0)});
  const events=[raw,exit];
  const data=study({events,ceilings:[ceiling('100000'),ceiling('70000',2,{revision:'v2'})]});
  const baseline=assessInventoryCapital(data);
  assert.equal(baseline.opening.headroom,'20000');
  assert.equal(baseline.firstBreach,time(2));
  assert.equal(baseline.maximumExcess,'10000');
  assert.equal(baseline.breachMs,4*3600000);
  assert.equal(baseline.points.find(point=>point.at===time(2)).ceiling.transitionUntil,'2026-12-17T02:00:00.000Z');
  const added=projected('extra-acquisition',3,'acquire',{slice:stage('extra','raw'),quantity:'2',cost:estimate('2000',3),ownership:ownership(3,'owned',0)});
  const recovery={...evidence(),kind:'controlled-non-worsening',deadline:time(6)};
  const comparison=compareInventoryCapital(data,candidate([added],{recovery}));
  assert.equal(comparison.candidate.maximumExcess,'12000');
  assert.equal(comparison.peakChange,'2000');
  assert.equal(comparison.maximumDatedIncrease,'2000');
  assert.equal(comparison.endingChange,'2000');
  assert.deepEqual(comparison.recovery,{state:'fails',at:time(3),reason:'worsens-recovery'});
  assert.equal(compareInventoryCapital(data,candidate([added])).recovery.state,'inactive');
  assert.equal(compareInventoryCapital(data,candidate([],{recovery})).recovery.state,'passes');
});

test('same-instant candidate acceleration cannot hide behind an equal closing value or peak',()=>{
  const raw=opening('raw','8','80000');
  const buy=projected('buy',2,'acquire',{order:2,slice:stage('added','raw'),quantity:'1',
    cost:estimate('10000',2),ownership:ownership(2,'owned',0)});
  const exit=event('planned-exit',6,'derecognize',{from:'raw',quantity:'3',classification:'exit',ownership:ownership(6,'external',0)});
  const data=study({events:[raw,buy,exit],ceilings:[ceiling('80000')]});
  const recovery={...evidence(),kind:'controlled-non-worsening',deadline:time(6)};
  const result=compareInventoryCapital(data,candidate([{...buy,order:0}],{replace:['buy'],recovery}));
  assert.equal(result.peakChange,'0');
  assert.equal(result.endingChange,'0');
  assert.equal(result.maximumDatedIncrease,'10000');
  assert.equal(result.recovery.state,'fails');
});

test('R11 distinguishes unknown compliance, established lower-bound breach and missing offsets',()=>{
  const known=opening('known','6','60000');
  const unknown=opening('unknown','1','0','raw',{order:1,cost:null});
  const unsupported=opening('unsupported','1','1','finished',{order:2,ownership:null});
  const external=opening('external','1','30000','raw',{order:3,ownership:ownership(0,'external')});
  const events=[known,unknown,unsupported,external];
  const result=assessInventoryCapital(study({events,ceilings:[ceiling('70000')]}));
  assert.equal(result.current.known,'60000');
  assert.equal(result.peak,null);
  assert.equal(result.status,'unknown');
  assert.equal(result.current.headroom,null);
  assert.deepEqual(result.missing,['unknown-cost:unknown','unknown-ownership:unsupported']);
  const breached=assessInventoryCapital(study({events,ceilings:[ceiling('50000')]}));
  assert.equal(breached.openingBreach,true);
  assert.equal(breached.status,'breach');
  assert.equal(breached.maximumExcess,null);
  assert.equal(breached.supportedExcessLowerBound,'10000');
  const uncertain=assessInventoryCapital(study({events:[...events,event('unapproved-adjustment',1,'evidenceGap')],ceilings:[ceiling('50000',1)]}));
  assert.equal(uncertain.status,'unknown');
  assert.equal(uncertain.ending.knownExcess,null);
  const incomplete=assessInventoryCapital(study({events,coverage:null,ceilings:[ceiling('50000')]}));
  assert.equal(incomplete.status,'unknown');
});

test('matched candidate distinguishes existing material, conversion, replacements and terminal stock',()=>{
  const raw=opening('raw','30','600');
  const issue=projected('issue',1,'transfer',{from:'raw',slice:wip('wip'),quantity:'12'});
  const add=conversion('60',2,{requirement:'requirement-1'});
  const data=study({events:[raw,issue,add],ceilings:[ceiling('800')]});
  const newCost={...add,cost:estimate('65',2)};
  const result=compareInventoryCapital(data,candidate([newCost],{replace:[add.id]}));
  assert.equal(result.candidate.ending.byStage.raw,'360');
  assert.equal(result.candidate.ending.byStage.wip,'305');
  assert.equal(result.peakChange,'5');
  assert.equal(result.endingChange,'5');
  assert.equal(result.candidate.minimumHeadroom,'135');
  assert.throws(()=>compareInventoryCapital(data,candidate([],{replace:[raw.id]})),/replace only/);
  assert.throws(()=>compareInventoryCapital(data,candidate([],{replace:[add.id]})),/evidenced replacement/);
  assert.throws(()=>compareInventoryCapital(data,candidate([{...newCost,factory:'wrong'}],{replace:[add.id]})),/unattributed/);
  assert.throws(()=>compareInventoryCapital(data,candidate([{...newCost,requirement:'other'}],{replace:[add.id]})),/unattributed/);
  assert.equal(compareInventoryCapital(data,candidate([{...newCost,cost:null}],{replace:[add.id]})).peakChange,null);
});

test('ownership recognition, quantity boundaries, event uniqueness and non-financial statuses',()=>{
  const external=opening('external','10','999','transit',{ownership:ownership(0,'external')});
  const own=event('own',1,'acquire',{from:'external',quantity:'5',slice:stage('owned','transit'),cost:estimate('55'),ownership:ownership(1,'owned',0)});
  const receipt=event('receipt',2,'transfer',{from:'owned',quantity:'5',slice:stage('raw','raw')});
  const data=study({events:[external,own,receipt]});
  const result=assessInventoryCapital(data);
  assert.equal(result.current.total,'0');
  assert.equal(result.ending.total,'55');
  assert.deepEqual(result.positions.map(slice=>slice.quantity),['5','5']);
  assert.throws(()=>assessInventoryCapital({...data,events:[external,own,{...receipt,claim:own.claim}]}),/duplicate/);
  assert.throws(()=>assessInventoryCapital({...data,events:[external,own,{...receipt,slice:stage('external','raw')}]}),/previously recognized/);
  assert.throws(()=>assessInventoryCapital({...data,events:[external,own,{...receipt,quantity:'6'}]}),/available source quantity/);
  assert.throws(()=>assessInventoryCapital({...data,events:[external,own,{...receipt,factory:'other'}]}),/outside factory/);
  assert.throws(()=>assessInventoryCapital({...data,events:[external,own,{...receipt,at:own.at}]}),/ambiguous event order/);
  const pending=assessInventoryCapital({...data,events:[external,{...own,availableAt:time(2)},receipt]});
  assert.equal(pending.ending.total,null);
  assert.ok(pending.missing.includes('unavailable-input:receipt'));
});

test('authorized adjustments stay signed and unsupported exits fail closed',()=>{
  const raw=opening('raw','10','10');
  const adjustment=event('write-down',1,'adjust',{from:'raw',classification:'approved-write-down',cost:estimate('-0.1')});
  const removed=event('dispatch',2,'derecognize',{from:'raw',quantity:'1',classification:'sold',ownership:null});
  const result=assessInventoryCapital(study({events:[raw,adjustment,removed]}));
  assert.equal(result.points.findLast(point=>point.at===time(1)).total,'9.9');
  assert.equal(result.ending.total,null);
  assert.equal(result.ending.known,'9.9');
  assert.throws(()=>assessInventoryCapital(study({events:[raw,{...adjustment,cost:estimate('-10.01')}]})),/negative inventory/);
  assert.throws(()=>assessInventoryCapital(study({events:[raw,{...adjustment,cost:estimate(0.1)}]})),/decimal text/);
});

test('as-of balance admits actual events with contemporaneous evidence and leaves later information unknown',()=>{
  const raw=opening('raw','10','10');
  const issue=event('actual-issue',1,'transfer',{state:'actual',availableAt:time(1),from:'raw',quantity:'4',slice:wip('wip')});
  const projected=conversion('1.000000000001',4,{cost:estimate('1.000000000001',4)});
  const data=study({events:[raw,issue,projected],asOf:2});
  const result=assessInventoryCapital(data);
  assert.equal(result.current.total,'10');
  assert.equal(result.current.byStage.wip,'4');
  assert.equal(result.ending.total,'11.000000000001');
  assert.throws(()=>assessInventoryCapital({...data,events:[raw,{...issue,availableAt:time(0)},projected]}),/predates/);
  const late=assessInventoryCapital({...data,events:[raw,{...issue,availableAt:time(4)},projected]});
  assert.equal(late.current.total,null);
  assert.equal(late.ending.total,null);
  assert.deepEqual(late.missing,['unavailable-event:actual-issue','unavailable-input:conversion']);
});
