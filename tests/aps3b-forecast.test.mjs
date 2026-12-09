import assert from 'node:assert/strict';
import test from 'node:test';
import {fitDemandForecast} from '../src/services/aps3b-forecast-models.mjs';
import {buildForecastInput, offsetWeeks} from '../src/services/aps3b-forecast-input.mjs';
import {evaluateDemandForecasts} from '../src/services/aps3b-forecast-evaluation.mjs';

const factory = '10101010-1010-1010-1010-101010101010';
const product = '20202020-2020-2020-2020-202020202020';
const monday = '2026-01-05';
const at = day => day + 'T00:00:00.000Z';
const week = i => offsetWeeks(monday,i);
const scope = {factory,product,source:'native'};
const candidate = (model, options = {}) => ({model,...options});
const fit = (values,model,options) => fitDemandForecast(values,candidate(model,options),2);
const close = (actual,expected) => assert.ok(Math.abs(actual-expected)<1e-12,`${actual} != ${expected}`);
const policy = {eligibleFrom:monday,unwitnessed:0,events:[
  {action:'native_only',from:monday,zone:'UTC',recordedAt:at(monday),revision:'1'},
]};
function item(i, quantity, options = {}) {
  return {id:'line-'+i,product,unit:'meter',booked:week(i),due:week(i),
    recordedAt:at(week(i)),confirmedAt:at(week(i)),firstConfirmed:String(quantity),
    ordered:String(quantity),cancelled:false,revisions:[],shipments:[],...options};
}
function snapshot(day, native, target = 'gross-bookings', options = {}) {
  const {coverage=policy, source=scope, imported=[]}=options;
  return buildForecastInput({status:'complete',scope:source,snapshot:{asOf:at(day),zone:'UTC'},revision:'fixture',native,imported},
    coverage,{unit:'meter',target});
}

test('hand-calculated constant and gradual trend references',()=>{
  assert.deepEqual(fit([4,4,4],'mean'),[4,4]);
  assert.deepEqual(fit([1,2,4],'mean'),[7/3,7/3]);
  assert.deepEqual(fit([1,2,4],'naive'),[4,4]);
  assert.deepEqual(fit([1,2,4],'moving-average',{window:2}),[3,3]);
  assert.deepEqual(fit([1,2,4],'ses',{alpha:0.5}),[2.75,2.75]);
  assert.deepEqual(fit([0,0,0],'zero'),[0,0]);
  assert.equal(fit([0,0,0],'croston',{alpha:0.5}),null);
  assert.equal(fit([0,5,0],'sba',{alpha:0.5}),null);
  assert.deepEqual(fit([0,0,0],'ses',{alpha:0.5}),[0,0]);
  assert.equal(fit([1],'moving-average',{window:2}),null);
  assert.throws(()=>fit([1,null,2],'mean'),/contiguous/);
  assert.throws(()=>fit([1,2],'seasonal-naive'),/Unknown/);
  assert.throws(()=>fit([1,2],'ses',{alpha:0}),/parameters/);
});

test('intermittent demand hand-calculations distinguish Croston, SBA and TSB',()=>{
  const sequence=[0,8,0,0,4,0,0];
  close(fit(sequence,'croston',{alpha:0.5})[0],2.4);
  close(fit(sequence,'sba',{alpha:0.5})[0],1.8);
  close(fit(sequence,'tsb',{alpha:0.5,beta:0.5})[0],0.84375);
  const zeros=Array(20).fill(0);
  close(fit([...sequence,...zeros],'croston',{alpha:0.5})[0],2.4);
  close(fit([...sequence,...zeros],'tsb',{alpha:0.5,beta:0.5})[0],0.84375/2**20);
});

test('late confirmation, amendments and terminal cancellation are reconstructed as of each cutoff',()=>{
  const draft=item(0,100,{confirmedAt:null,firstConfirmed:null});
  const pending=snapshot(week(1),[draft]);
  assert.equal(pending.buckets[0].verified,false);
  assert.ok(pending.buckets[0].flags.includes('unresolved'));
  const confirmed=item(0,100,{confirmedAt:at(week(1))});
  assert.equal(snapshot(week(2),[confirmed]).buckets[0].observed,'100');
  const changed={...confirmed,revisions:[{knownAt:at(week(2)),quantity:'120'}]};
  assert.equal(snapshot(week(3),[changed],'net-demand').buckets[0].observed,'120');
  const cancelled={...changed,cancelled:true,shipments:[{knownAt:at(week(2)),quantity:'20'}],
    revisions:[...changed.revisions,{knownAt:at(week(3)),cancel:true}]};
  assert.equal(snapshot(week(4),[cancelled]).buckets[0].observed,'100');
  assert.equal(snapshot(week(4),[cancelled],'net-demand').buckets[0].observed,'20');
  assert.equal(snapshot(week(2),[cancelled],'net-demand').state,'incomplete');
  assert.notEqual(snapshot(week(3),[changed]).snapshotId,snapshot(week(4),[cancelled]).snapshotId);
});

test('known future and undated delivery requirements never enter training buckets',()=>{
  const future=item(1,7,{due:week(6)});
  const native=[item(0,2),future];
  const delivered=snapshot(week(3),native,'delivery-requirements');
  assert.deepEqual(delivered.deliveries.confirmedFuture,[[week(6),'7']]);
  assert.equal(delivered.deliveries.futureUnknown,null);
  assert.ok(delivered.buckets.every(b=>b.start<week(6)));
  const undated=snapshot(week(3),[...native,item(2,9,{due:null})],'delivery-requirements');
  assert.equal(undated.state,'insufficient');
  assert.equal(undated.deliveries.undated,'9');
});

test('import evidence keeps source boundaries, approval cutoff, censored gaps and revision identity',()=>{
  const source={...scope,source:'imported',namespace:'approved-sample'};
  const base={product,unit:'meter',source:source.namespace,dateBasis:'registration',date:week(0),end:week(1),
    coverageStart:week(0),coverageEnd:'2026-01-11',grain:'week',state:'observed',quantity:'16',
    availableAt:at(week(1)),revision:1,record:'first',batchId:'fixture-batch',evidence:{completeness:'complete'}};
  assert.equal(snapshot(week(0),[],'gross-bookings',{source,imported:[base]}).state,'incomplete');
  const approved=snapshot(week(1),[],'gross-bookings',{source,imported:[base]});
  assert.equal(approved.buckets[0].observed,'16');
  assert.equal(approved.buckets[0].verified,true);
  const censored={...base,state:'censored',quantity:null,revision:2,evidence:{completeness:'partial'}};
  const later=snapshot(week(2),[],'gross-bookings',{source,imported:[censored]});
  assert.equal(later.buckets[0].verified,false);
  assert.notEqual(later.snapshotId,approved.snapshotId);
  assert.equal(snapshot(week(2),[],'gross-bookings',{source,imported:[{...base,product:factory}]}).state,'incomplete');
  assert.deepEqual(snapshot(week(2),[],'gross-bookings',{source,imported:[]}).buckets,[]);
});

const training = i => snapshot(week(i),Array.from({length:i},(_,n)=>item(n,2)));
const pair = (from,to) => ({training:training(from),outcome:training(to)});

test('matched multi-step evaluation reports metrics and does not tune on the holdout',()=>{
  const input={validation:[pair(3,5),pair(4,6)],holdout:[pair(6,8)],horizon:2};
  const evaluation=evaluateDemandForecasts(input);
  assert.equal(evaluation.state,'evaluated');
  assert.equal(evaluation.preferredExcludingZero.model,'mean');
  assert.equal(evaluation.validation[0].pooled.count,4);
  assert.equal(evaluation.validation[0].pooled.mase,null);
  assert.equal(evaluation.validation[0].horizons[1].mae,0);
  const changed={...input,holdout:[{...input.holdout[0],
    outcome:snapshot(week(8),[item(6,50),item(7,50)])}]};
  const unaltered=evaluateDemandForecasts(changed);
  assert.deepEqual(unaltered.preferredExcludingZero,evaluation.preferredExcludingZero);
  assert.deepEqual(unaltered.validationMaeLeaders,evaluation.validationMaeLeaders);
  assert.deepEqual(unaltered.validation,evaluation.validation);
  assert.equal(unaltered.holdout[0].cumulative.underforecast,96);
  assert.equal(unaltered.holdout[0].pooled.bias,-48);
  assert.deepEqual(evaluateDemandForecasts(input),evaluation);
  assert.equal(evaluateDemandForecasts({...input,holdout:[]}).state,'provisional');
  assert.throws(()=>evaluateDemandForecasts({...input,holdout:[pair(5,7)]}),/overlaps/);
  assert.throws(()=>evaluateDemandForecasts({...input,holdout:[{...input.holdout[0],
    outcome:{...input.holdout[0].outcome,factory:product}}]}),/Mismatched/);
});

test('missing and censored weeks break the fitted history without shifting demand',()=>{
  const interrupted={...policy,events:[
    {action:'interruption',from:week(2),through:'2026-01-25',incident:'gap',zone:'UTC',recordedAt:at(week(2)),revision:'2'},
    ...policy.events,
  ]};
  const data=Array.from({length:7},(_,i)=>item(i,2));
  const pairs=[4,5].map(i=>({training:snapshot(week(i),data.slice(0,i),'gross-bookings',{coverage:interrupted}),
    outcome:snapshot(week(i+1),data.slice(0,i+1),'gross-bookings',{coverage:interrupted})}));
  const result=evaluateDemandForecasts({validation:pairs,horizon:1});
  assert.deepEqual(result.origins.validation.map(origin=>origin.trainingWeeks),[1,2]);
  assert.equal(result.validation.filter(row=>row.candidate.model==='croston').length,0);
  assert.equal(evaluateDemandForecasts({validation:pairs.slice(0,1),horizon:1}).state,'insufficient');
});

test('all-zero outcomes leave WAPE undefined and zero stays a benchmark',()=>{
  const pairZero=(from,to)=>({training:snapshot(week(from),[]),outcome:snapshot(week(to),[])});
  const result=evaluateDemandForecasts({validation:[pairZero(3,4),pairZero(4,5)],horizon:1});
  assert.equal(result.state,'provisional');
  assert.equal(result.validation[0].pooled.wape,null);
  assert.equal(result.validation[0].pooled.mase,null);
  assert.ok(result.validation.some(row=>row.candidate.model==='zero'));
  assert.notEqual(result.preferredExcludingZero.model,'zero');
});

test('a sparse series reports the zero benchmark as MAE leader without recommending it',()=>{
  const data=[item(0,8),item(3,8),item(5,8)];
  const replay=i=>snapshot(week(i),data.filter(row=>row.booked<week(i)));
  const pairs=[4,6].map(i=>({training:replay(i),outcome:replay(i+1)}));
  const result=evaluateDemandForecasts({validation:pairs,horizon:1,
    candidates:[candidate('mean'),candidate('naive'),candidate('zero')]});
  assert.equal(result.forecastFunctional,'expected-demand');
  assert.deepEqual(result.validationMaeLeaders.models,['zero']);
  assert.equal(result.validationMaeLeaders.mae,0);
  assert.equal(result.qualified,false);
  assert.equal(result.operational,false);
});
