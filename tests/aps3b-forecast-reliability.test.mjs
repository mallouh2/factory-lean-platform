import assert from 'node:assert/strict';
import test from 'node:test';
import {offsetWeeks} from '../src/services/aps3b-forecast-input.mjs';
import {
  cumulativeScores, empiricalResidualBand, intervalScore, predictiveBounds, relativeCumulativeSkill,
  resolveProtectionHorizon, scorePredictionIntervals,
} from '../src/services/aps3b-forecast-reliability-metrics.mjs';
import {
  freezeForecastReliability, issueReliabilityForecast, observeReliabilityWindow,
  reliabilityHorizonRevision, summarizeForecastReliability,
} from '../src/services/aps3b-forecast-reliability.mjs';

const factory='10101010-1010-1010-1010-101010101010',product='20202020-2020-2020-2020-202020202020';
const scope={factory,product,unit:'meter',target:'gross-bookings',zone:'UTC',source:'native',namespace:null};
const week=i=>offsetWeeks('2023-01-02',i), at=i=>week(i)+'T00:00:00.000Z';
const authority={factory,product,kind:'manufacturing',basis:'calendar',authority:'synthetic',duration:14,unit:'day',
  source:'test fixture',revision:'1',availableAt:at(0),effectiveAt:at(0)};
const protection=resolveProtectionHorizon([authority],at(3),scope,'manufacturing');
const candidates=[{model:'mean'},{model:'naive'},{model:'zero'},{model:'moving-average',window:2},{model:'sba',alpha:0.5}];
const policy={version:'synthetic-proposal',minimumIndependentWindows:2,maxAbsoluteBias:100,minimumSkill:0,
  minimumCoverage80:0,minimumCoverage95:0};

function input(i,series) {
  return {state:'complete',...scope,asOf:at(i),currentWeek:week(i),snapshotId:'fixture-'+i,
    buckets:series.slice(0,i).map((value,j)=>({start:week(j),end:week(j+1),observed:String(value),
      verified:value!==null,open:false,flags:value===null?['censored']:[]}))};
}
const pair=(i,series,gap=0)=>({origin:week(i),training:input(i,series),outcome:input(i+gap+2,series)});
function definition(series,options={}) {
  const {leadWeeks=0}=options;
  return {scope,horizon:protection,lineage:'a'.repeat(64),policy,leadWeeks,reconciliationWeeks:0,
    candidates,study:'synthetic',frozenAt:at(92),selection:[3,5,7].map(i=>pair(i,series,leadWeeks)),
    calibration:Array.from({length:39},(_,i)=>pair(11+i*2,series,leadWeeks)),
    holdoutOrigins:[week(94),week(95),week(98)],monitoringOrigins:[week(103)],...options};
}
const live=plan=>({scope,modelVersion:plan.modelVersion,policyVersion:plan.policy?.version??null,
  lineage:plan.lineage,horizonRevision:reliabilityHorizonRevision(plan.horizon)});
function observed(plan,series) {
  return plan.windows.map(window=>{
    const index=Math.round((Date.parse(window.originAt)-Date.parse(at(0)))/604800000);
    const cutoff=Math.round((Date.parse(window.outcomeAt)-Date.parse(at(0)))/604800000);
    const issue=issueReliabilityForecast(plan,window,input(index,series));
    return {...observeReliabilityWindow(plan,window,issue,input(cutoff,series)),origin:window.origin,planId:plan.planId};
  });
}
const equal=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} does not equal ${b}`);

test('lead times are as-of, typed, scoped, and whole-week only',()=>{
  const later={...authority,duration:21,revision:'2',effectiveAt:at(2),availableAt:at(4)};
  assert.equal(resolveProtectionHorizon([authority,later],at(3),scope,'manufacturing').weeks,2);
  assert.equal(resolveProtectionHorizon([authority,later],at(4),scope,'manufacturing').weeks,3);
  assert.equal(resolveProtectionHorizon([authority],at(1),scope,'procurement').reason,'replenishmentDurationUnknown');
  assert.equal(resolveProtectionHorizon([authority],at(1),scope,'manufacturing',true).reason,'reviewPeriodUnknown');
  assert.equal(resolveProtectionHorizon([{...authority,duration:9}],at(1),scope,'manufacturing').reason,'partialWeekNotObservable');
  assert.equal(resolveProtectionHorizon([{...authority,product:factory}],at(1),scope,'manufacturing').state,'unresolved');
});

test('manual cumulative values, interval score and empirical coverage',()=>{
  const score=cumulativeScores([3,-4,0]);
  assert.equal(score.overforecast,3);
  assert.equal(score.underforecast,4);
  equal(score.bias,-1/3);
  equal(score.mae,7/3);
  equal(score.rmse,Math.sqrt(25/3));
  equal(relativeCumulativeSkill(score,cumulativeScores([6,-8,0])),0.75);
  assert.equal(relativeCumulativeSkill(score,cumulativeScores([0,0,0])),null);
  assert.deepEqual([15,8,24].map(y=>intervalScore(y,10,20,0.2)),[10,30,50]);
  const result=scorePredictionIntervals([15,8,24].map(actual=>({actual,lower:10,upper:20})),0.8);
  equal(result.coverage,1/3); equal(result.width,10); equal(result.winkler,30);
  assert.deepEqual([result.lowerMisses,result.upperMisses,result.count],[1,1,3]);
  for(const invalid of [()=>intervalScore(0,2,1,0.2),()=>intervalScore(Infinity,1,2,0.2),()=>intervalScore(0,1,2,0)])
    assert.throws(invalid,/Invalid prediction interval/);
});

test('unsupported finite-sample tails stay unavailable and clipping respects zero',()=>{
  assert.equal(empiricalResidualBand(Array(38).fill(0),0.95).state,'unavailable');
  const band=empiricalResidualBand(Array.from({length:39},(_,i)=>i-20),0.95);
  assert.deepEqual([band.lowerResidual,band.upperResidual],[-20,18]);
  assert.deepEqual(predictiveBounds(2,band),{lower:0,upper:20});
  assert.equal(scorePredictionIntervals([],0.95).coverage,null);
});

test('cumulative comparison handles constant, trend, zero, intermittent and lumpy demand',()=>{
  for(const series of [
    Array(110).fill(2),Array.from({length:110},(_,i)=>i+1),Array.from({length:110},(_,i)=>110-i),
    Array(110).fill(0),Array.from({length:110},(_,i)=>i===2?7:0),
    Array.from({length:110},(_,i)=>i%3===0?3:0),Array.from({length:110},(_,i)=>i%5===0?(i%2?2:19):0),
  ]){
    const plan=freezeForecastReliability(definition(series));
    assert.equal(plan.state,'frozen');
    const summary=summarizeForecastReliability(plan,observed(plan,series),live(plan));
    assert.equal(summary.state,'evaluated'); assert.equal(summary.qualification,'experimental-only');
    assert.equal(summary.operational,false); assert.equal(summary.prospectiveEvidence,'pending');
    assert.equal(summary.counts.origins,3); assert.equal(summary.counts.nonOverlappingWindows,2);
    assert.equal(summary.counts.distinctWeeks,5); assert.equal(summary.counts.overlappingWindows,1);
    assert.equal(plan.calibration[1].cumulative.count,39);
    assert.equal(plan.planId,freezeForecastReliability(definition(series)).planId);
    if(series.every(value=>value===2)) {
      assert.equal(plan.chosen.model,'mean');
      assert.equal(summary.baselines.find(row=>row.candidate.model==='mean').skill,null);
    }
  }
});

test('forecast and calibration stay frozen while biased or unstable held outcomes change',()=>{
  const history=Array(110).fill(4);
  const alternate=history.map((x,i)=>i>=94?(i<98?15:i%2?0:20):x);
  const plan=freezeForecastReliability(definition(history));
  const frozen=freezeForecastReliability(definition(alternate));
  assert.deepEqual(frozen,plan);
  const result=summarizeForecastReliability(plan,observed(plan,alternate),live(plan));
  assert.ok(result.cumulative.bias<0);
  assert.ok(result.cumulative.underforecast>0);
  assert.equal(result.intervals[0].cumulative.coverage,0);
  assert.notEqual(result.stability.earlier.occurrence,result.stability.recent.occurrence);
  assert.equal(result.uncertainty,'evaluated');
});

test('reject chronology, late lead-time information, repeated origins and altered scopes',()=>{
  const series=Array(110).fill(6);
  assert.throws(()=>freezeForecastReliability(definition(series,{holdoutOrigins:[week(4)]})),/chronological/);
  assert.throws(()=>freezeForecastReliability(definition(series,{holdoutOrigins:[week(94),week(94)]})),/chronological/);
  assert.throws(()=>freezeForecastReliability(definition(series,{horizon:{...protection,components:[{...authority,availableAt:at(6)}]}})),/first selection origin/);
  assert.throws(()=>freezeForecastReliability(definition(series,{selection:[{...pair(3,series),training:input(4,series)},pair(5,series)]})),/cutoff/);
  const plan=freezeForecastReliability(definition(series));
  assert.throws(()=>issueReliabilityForecast(plan,plan.windows[0],{...input(94,series),factory:product}),/Mismatched/);
  assert.throws(()=>issueReliabilityForecast(plan,plan.windows[0],{...input(94,series),product:factory}),/Mismatched/);
});

test('missing close and censored demand fail closed with no operational fallback change',()=>{
  const series=Array(110).fill(2);
  const plan=freezeForecastReliability(definition(series,{calibration:[pair(11,series)]}));
  assert.equal(plan.calibration[0].cumulative.state,'unavailable');
  const censored=[...series]; censored[94]=null;
  const results=observed(plan,censored);
  assert.equal(results[0].reason,'outcomeGap');
  const state=summarizeForecastReliability(plan,results,live(plan));
  assert.equal(state.counts.skipped,2); assert.equal(state.uncertainty,'limited-or-unavailable');
  assert.equal(state.fallback,'confirmed-only');
  for(const patch of [{lineage:'b'.repeat(64)},{policyVersion:'later'},{modelVersion:'later'},
    {horizonRevision:'changed'},{deteriorated:true}]){
    const stale=summarizeForecastReliability(plan,results,{...live(plan),...patch});
    assert.equal(stale.state,'stale'); assert.equal(stale.operational,false);
  }
});

test('only authorized prospective ledger timestamps establish a prospective evidence label',()=>{
  const series=Array.from({length:110},(_,i)=>i%4===0?5:2);
  const horizon={...protection,components:[{...authority,authority:'authorized'}]};
  const plan=freezeForecastReliability(definition(series,{horizon,study:'prospective',leadWeeks:1}));
  const raw=observed(plan,series);
  assert.equal(summarizeForecastReliability(plan,raw,live(plan),'persisted-prospective').prospectiveEvidence,'pending');
  const stamped=raw.map(row=>({...row,recordedFreezeAt:plan.frozenAt,issuedAt:row.originAt,observedAt:row.outcomeAt}));
  const state=summarizeForecastReliability(plan,stamped,live(plan),'persisted-prospective');
  assert.equal(state.prospectiveEvidence,'collected'); assert.equal(state.operational,false);
});

test('a synthetic proposed-policy pass cannot qualify or activate planning',()=>{
  const series=Array.from({length:110},(_,i)=>i+1);
  const plan=freezeForecastReliability(definition(series));
  assert.equal(plan.chosen.model,'naive');
  equal(plan.selection.find(row=>row.candidate.model==='naive').mse,9);
  equal(plan.selection.find(row=>row.candidate.model==='moving-average').mse,16);
  equal(plan.selection.find(row=>row.candidate.model==='mean').mse,155/3);
  const state=summarizeForecastReliability(plan,observed(plan,series),live(plan));
  assert.equal(state.statisticalCriteria,'proposed-policy-passed');
  assert.equal(state.prospectiveEvidence,'pending');
  assert.equal(state.qualification,'experimental-only');
  assert.equal(state.fallback,'confirmed-only');
  const altered={...plan,policy:{...plan.policy,maxAbsoluteBias:0}};
  assert.throws(()=>summarizeForecastReliability(altered,observed(plan,series),live(plan)),/signature differs/);
});

test('completed missed issue windows are insufficient while unprocessed windows remain pending',()=>{
  const plan=freezeForecastReliability(definition(Array(110).fill(2)));
  const missed=plan.windows.filter(window=>window.phase==='holdout').map(window=>({planId:plan.planId,
    origin:window.origin,state:'insufficient',reason:'prospectiveIssueMissed'}));
  assert.equal(summarizeForecastReliability(plan,missed.slice(1),live(plan)).state,'pending');
  assert.deepEqual(summarizeForecastReliability(plan,missed,live(plan)),{state:'insufficient',
    reason:'prospectiveIssueMissed',qualification:'experimental-only',fallback:'confirmed-only',operational:false});
});
