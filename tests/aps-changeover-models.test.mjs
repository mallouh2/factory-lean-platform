import assert from 'node:assert/strict';
import test from 'node:test';
import { qualifyChangeover, summarizeChangeover } from '../src/utils/changeover-estimation.mjs';
import { observedChangeoverScrap, observedChangeoverTime, plannedParallelChangeover, resolveChangeover,
  restartPlanOccupancy } from '../src/utils/changeover-resolution.mjs';
import { automaticChangeoverDecision, changeoverCoverage, resolveAdvisoryChangeover } from '../src/utils/changeover-activation.mjs';
import { deriveChangeoverEvidence } from '../src/utils/changeover-evidence.mjs';
import { describeChangeoverEvidence } from '../src/utils/changeover-learning.mjs';
import { evaluateFrozenRestart } from '../src/utils/changeover-qualification.mjs';

test('FL-MM-APS1C-04 matches independent NumPy/SciPy full-precision reference values',()=>{
  const result=summarizeChangeover([45,47,49,51,53],{confidence:.95,assumptionsVerified:true});
  assert.deepEqual([result.n,result.mean,result.variance,result.sd,result.median,result.mad],[5,49,10,Math.sqrt(10),49,2]);
  const numbers=[...result.inference.meanInterval,...result.inference.predictionInterval,result.inference.critical];
  const reference=[45.073513677045,52.926486322955,39.382112026743,58.617887973257,2.776445105198];
  numbers.forEach((actual,index)=>assert.ok(Math.abs(actual-reference[index])<1e-9));
});

test('small, zero, rounded, invalid and non-normal evidence preserves descriptive limits',()=>{
  const review={confidence:.95,assumptionsVerified:true};
  assert.equal(summarizeChangeover([],review).state,'unknown');
  assert.equal(summarizeChangeover([49],review).variance,null);
  assert.equal(summarizeChangeover([49,49,49],review).inference,null);
  assert.equal(summarizeChangeover([0,0,0],review).mean,0);
  assert.equal(summarizeChangeover([0,null,1],review).state,'invalid');
  const extremes=summarizeChangeover([45,47,49,51,200],{confidence:.95});
  assert.deepEqual([extremes.mean,extremes.median,extremes.mad,extremes.inference],[78.4,49,2,null]);
  assert.ok(summarizeChangeover([1,2,3],review).inference.predictionInterval[0]<0);
});

test('directed sparse rules resolve combined work and flag incomparable same-coverage rules',()=>{
  const rule=(id,covers,value,scope={},metric='time')=>({id,covers,value,scope,metric,approved:true,from:0});
  const base={compatible:true,mandatoryVerified:true,before:{color:'white',diameter:20},after:{color:'black',diameter:30},
    context:{line:'L1',recipe:'R1'},characteristics:['color','diameter'],obligations:{color:['purge'],diameter:['purge','tool']},
    mandatory:['inspect'],metric:'time',at:1};
  const chosen=[rule('wide',['purge','tool'],2000),rule('exact',['purge','tool'],1440,{'before.color':['white'],'after.color':['black']}),
    rule('purge',['purge'],600),rule('tool',['tool'],1080),rule('safety',['inspect'],360)];
  assert.equal(resolveChangeover({...base,rules:chosen}).value,1800);
  assert.equal(resolveChangeover({...base,rules:chosen,before:base.after,after:base.before}).value,2360);
  assert.equal(resolveChangeover({...base,rules:chosen,metric:'scrap'}).state,'unknown');
  const conflict=chosen.filter(r=>r.id!=='exact').concat(rule('line',['purge','tool'],1400,{'context.line':['L1']}),
    rule('recipe',['purge','tool'],1500,{'context.recipe':['R1']}));
  assert.equal(resolveChangeover({...base,rules:conflict}).state,'conflict');
  assert.equal(resolveChangeover({...base,rules:chosen,compatible:false}).state,'blocked');
  const sameState={...base,before:base.after,mandatory:[]};
  assert.equal(resolveChangeover({...sameState,rules:[]}).state,'unknown');
  assert.equal(resolveChangeover({...sameState,rules:[rule('verifiedZero',[],0)]}).value,0);
});

test('cut-length-only and tooling-only pilot cases keep zero and unknown distinct by metric',()=>{
  const before={cutLength:2,tool:'dies-20'};
  const input={compatible:true,mandatoryVerified:true,before,after:{...before,cutLength:3},context:{},
    characteristics:['cutLength','tool'],obligations:{cutLength:['cutter'],tool:['die-change']},mandatory:[],metric:'time',at:1};
  const rule=(id,metric,covers,value)=>({id,metric,covers,value,scope:{},approved:true,from:0});
  const rules=[rule('cut-while-running','time',['cutter'],0),rule('tool-change','time',['die-change'],1200),
    rule('no-scrap-confirmed','scrap',['cutter'],'0')];
  assert.equal(resolveChangeover({...input,rules}).value,0);
  assert.equal(resolveChangeover({...input,rules,metric:'scrap'}).value,'0');
  assert.equal(resolveChangeover({...input,obligations:{},rules:[rule('unmatched','time',[],0)]}).state,'unknown');
  const tooling={...input,rules,after:{...before,tool:'dies-30'}};
  assert.equal(resolveChangeover(tooling).value,1200);
  assert.equal(resolveChangeover({...tooling,metric:'scrap'}).state,'unknown');
});

test('union, approved resource schedules and exact physical scrap are conserved',()=>{
  assert.equal(observedChangeoverTime([[0,1800],[1200,3000]],true),3000);
  assert.equal(observedChangeoverTime([[0,10],[7,14],[13,18],[13,18]],true),18);
  assert.equal(observedChangeoverTime([[125_000,1_375_000],[1_000_000,2_250_000]],true),2_125_000);
  assert.equal(observedChangeoverTime([[0,10]],false),null);
  const setup={approved:true,compatible:true,resources:{maintenance:[{start:0,end:30,capacity:1}],operator:[{start:0,end:30,capacity:1}]},
    activities:[{id:'purge',start:0,end:10,after:[],blocking:true,resources:{operator:1}},
      {id:'tool',start:0,end:8,after:[],blocking:true,resources:{maintenance:1}},
      {id:'verify',start:10,end:15,after:['purge','tool'],blocking:true,resources:{operator:1}}]};
  assert.equal(plannedParallelChangeover(setup),15);
  assert.equal(plannedParallelChangeover({...setup,activities:setup.activities.map(a=>({...a,resources:{operator:1}}))}),null);
  const scrap={id:'physical-kg',kg:'3.00000000001',occurrence:'actual',category:'changeover'};
  const startup={id:'startup-kg',kg:'2',occurrence:'other',category:'startup'};
  assert.equal(observedChangeoverScrap({components:[scrap,scrap,startup],total:'8',occurrence:'actual',complete:true}),scrap.kg);
  assert.equal(observedChangeoverScrap({components:[scrap,startup],total:'5',occurrence:'actual',complete:true}),null);
  assert.equal(observedChangeoverScrap({components:[],occurrence:'actual',complete:true}),null);
});

test('qualification uses chronological, disjoint evidence, independent reference coverage, expiry and no policy defaults',()=>{
  const day=86_400_000;
  const policy={approved:true,epoch:'v1',trainThrough:10*day,validateThrough:21*day,reviewDays:90,confidence:.95,
    minTraining:5,minHoldout:10,absoluteError:4,maxMae:2,maxBaselineDeterioration:0,minCoverage:.7,coverageRisk:.05};
  const point=(value,i)=>({id:String(i),revision:1,block:'run'+i,observedAt:(i+1)*day,recordedAt:(i+1)*day,
    eligible:true,epoch:'v1',value,baseline:49,baselineAsOf:day});
  const observations=[45,47,49,51,53,...Array(16).fill(49)].map(point).filter(p=>p.observedAt<=5*day || p.observedAt>=11*day);
  const review={epoch:'v1',assumptionsVerified:true,precisionVerified:true,holdoutTrialsIndependent:true};
  const result=qualifyChangeover({observations,policy,review,asOf:22*day});
  assert.equal(result.state,'qualified');
  // SciPy beta.ppf(.05, 11, 1) = .7615958096191473.
  assert.ok(Math.abs(result.coverage.lowerBound-.7615958096191473)<1e-9);
  assert.equal(qualifyChangeover({observations,policy:{...policy,absoluteError:null},review,asOf:22*day}).state,'learning');
  assert.equal(qualifyChangeover({observations,policy,review:{...review,invalidated:true},asOf:22*day}).state,'reassessment');
  assert.equal(qualifyChangeover({observations,policy,review:{...review,validUntil:22*day},asOf:22*day}).reason,'evidenceExpired');
  assert.equal(qualifyChangeover({observations,policy,review,asOf:200*day}).reviewDue,true);
  const leaking=observations.map((p,i)=>i===5?{...p,block:observations[0].block}:p);
  assert.equal(qualifyChangeover({observations:leaking,policy,review,asOf:22*day}).reason,'inadequateIndependentEvidence');
  const late=observations.map((p,i)=>i===0?{...p,recordedAt:20*day}:p);
  assert.equal(qualifyChangeover({observations:late,policy,review,asOf:22*day}).statistics.n,4);
  assert.equal(qualifyChangeover({observations,policy,review:{...review,assumptionsVerified:false},asOf:22*day}).state,'learning');
  const malformed=observations.map((point,index)=>index===0?{...point,id:null}:point);
  assert.equal(qualifyChangeover({observations:malformed,policy,review,asOf:22*day}).reason,'invalidEvidence');
});

test('restart qualification reuses the same exact split and rejects bias independently by metric',()=>{
  // Numerical reference only. These controlled arrays never enter a queue or plant record.
  for(const [metric,scale] of [['elapsed_to_stability',1],['line_blocked',1],['scrap',0.01]]) {
    const date=day=>`2026-11-${String(day).padStart(2,'0')}T00:00:00.000001+00:00`;
    const protocol={metric,revision:'controlled',model_version:'FL-MM-APS1D-06@0.1',policy_version:'1',
      baseline:String(14*scale),frozen_at:date(10),train_through:date(10),validate_through:date(21),review_days:5};
    const policy={metric,version:'1',epoch:'controlled',confidence:.95,min_training:5,min_holdout:5,
      absolute_error:3*scale,maximum_mae:1*scale,maximum_absolute_bias:.6*scale,
      maximum_baseline_deterioration:0,coverage_risk:.1,minimum_coverage:.6};
    const observations=[8,9,10,11,12,...Array(5).fill(10.5)].map((value,index)=>({
      id:String(index),revision:'1',block:String(index),eligible:true,value:String(value*scale),
      observed_at:date(index<5?index+5:index+6),recorded_at:date(index<5?index+5:index+6),
    }));
    // One microsecond after the frozen boundary is later validation evidence.
    observations[5].observed_at='2026-11-10T00:00:00.000002+00:00';
    const snapshot={metric,revision:protocol.revision,observations,sealed_at:date(22),review:{
      assumptions_verified:true,precision_verified:true,holdout_trials_independent:true,
    }};
    const qualified=evaluateFrozenRestart({protocol,policy,snapshot});
    assert.equal(qualified.state,'qualified');
    assert.equal(qualified.statistics.n,5);
    assert.equal(qualified.coverage.total,5);
    assert.ok(Math.abs(qualified.bias+.5*scale)<1e-9);
    assert.equal(evaluateFrozenRestart({protocol,policy:{...policy,maximum_absolute_bias:.4*scale},snapshot}).reason,
      'predictionBias');
    const overlapping=observations.map((point,index)=>index===5?{...point,block:observations[0].block}:point);
    assert.equal(evaluateFrozenRestart({protocol,policy,snapshot:{...snapshot,observations:overlapping}}).reason,
      'inadequateIndependentEvidence');
    assert.equal(evaluateFrozenRestart({protocol,policy,snapshot:{...snapshot,metric:'wrong'}}).reason,
      'qualificationSnapshotRequired');
  }
});

test('controlled restart review preserves the baseline, partial activation and combined occupancy',()=>{
  const micros=1_000_000;
  const occupancy={enabled:true,equivalentCoverage:true,timingConflict:false,basicMicros:160*micros,
    // Maintenance [0,30], restart [25,85], changeover [75,120],
    // and downtime [10,20] already covered by maintenance. The later ramp is productive.
    intervals:[[0,30],[25,85],[75,120],[10,20]].map(interval=>interval.map(value=>value*micros))};
  assert.deepEqual(restartPlanOccupancy(occupancy),{micros:120*micros,source:'verifiedUnion'});
  for(const condition of [{enabled:false},{equivalentCoverage:false},{timingConflict:true}]) {
    assert.deepEqual(restartPlanOccupancy({...occupancy,...condition}),{micros:160*micros,source:'basic'});
  }
  assert.deepEqual(restartPlanOccupancy({...occupancy,timingConflict:true,basicMicros:null}),{micros:null,source:'basic'});

  // Exercise the common auto-adoption decision in a controlled, in-memory case.
  // The database independently requires genuine, current sealed evidence.
  const settings={factory:'controlled',mode:'automatic',enabled:false,automaticOptIn:false,
    epoch:'controlled',policyVersion:1,metrics:['scrap']};
  const policy={approved:true,version:1};
  const candidate={state:'qualified',metric:'scrap',policyVersion:1,context:'controlled',
    modelVersion:'FL-MM-APS1D-06@0.1',validationCutoff:'held-out',evidence:[{id:'controlled-1',revision:1}],
    fullCoverage:true,epoch:'controlled',evidenceStatus:'current'};
  assert.equal(automaticChangeoverDecision({settings,policy,candidate}).reason,'notEnabled');
  const activeSettings={...settings,enabled:true,automaticOptIn:true};
  const published=automaticChangeoverDecision({settings:activeSettings,policy,candidate});
  assert.equal(published.action,'publish');
  assert.equal(automaticChangeoverDecision({settings:activeSettings,policy,candidate,previous:published}).action,'replay');
  assert.equal(automaticChangeoverDecision({settings:activeSettings,policy,candidate:{...candidate,metric:'line_blocked'}}).reason,
    'notQualified');
  assert.equal(automaticChangeoverDecision({settings:activeSettings,policy,candidate:{...candidate,evidenceStatus:'corrected'}}).reason,
    'reassessmentRequired');
  assert.equal(automaticChangeoverDecision({settings:activeSettings,policy,candidate,standard:true}).reason,'protectedStandard');
});

test('partial activation never adds legacy time, preserves mandatory blockers and independent metric coverage',()=>{
  const time={id:'time',state:'active',from:0,value:1080,fullCoverage:true,evidenceStatus:'current'};
  const basic={enabled:false,mandatoryVerified:true,baselineSeconds:1500,time,at:1};
  assert.equal(resolveAdvisoryChangeover(basic).seconds,1500);
  assert.deepEqual(resolveAdvisoryChangeover({...basic,enabled:true}),
    {seconds:1080,timeSource:'advanced',scrapKg:null,mandatoryVerified:true,estimateIds:['time']});
  assert.equal(resolveAdvisoryChangeover({...basic,enabled:true,mandatoryVerified:false}).mandatoryVerified,false);
  assert.equal(resolveAdvisoryChangeover({...basic,enabled:true,time:{...time,fullCoverage:false}}).seconds,1500);
  assert.equal(resolveAdvisoryChangeover({...basic,enabled:true,time:{...time,evidenceStatus:'reassessment'}}).seconds,1500);
  assert.equal(resolveAdvisoryChangeover({...basic,enabled:true,time:{...time,evidenceStatus:undefined}}).seconds,1500);
  assert.equal(resolveAdvisoryChangeover({...basic,enabled:true,time:{...time,source:'engineering',evidenceStatus:undefined}}).seconds,1080);
  assert.equal(resolveAdvisoryChangeover({...basic,enabled:true,scrap:{...time,value:'-1'}}).scrapKg,null);
  const counts=changeoverCoverage({eligibleContexts:['A-B','B-A','C-D','C-D'],scopeVerified:true,
    estimates:[{context:'A-B',metric:'time',observed:true,state:'qualified'},{context:'B-A',metric:'scrap',observed:true,state:'learning'}]});
  assert.equal(counts.time.fraction,1/3);
  assert.equal(counts.scrap.fraction,0);
  assert.equal(changeoverCoverage({eligibleContexts:[],estimates:[],scopeVerified:false}).time.applicable,null);
});

test('automatic estimates require opt-in and a current policy; canonical replay preserves manual precedence',()=>{
  const settings={enabled:true,mode:'automatic',automaticOptIn:true,factory:'f',epoch:'v1',policyVersion:2,metrics:['time']};
  const policy={approved:true,version:2};
  const candidate={state:'qualified',fullCoverage:true,metric:'time',epoch:'v1',context:'A-B',modelVersion:'v0.1',policyVersion:2,evidenceStatus:'current',
    validationCutoff:24,evidence:[{id:'2',revision:1},{id:'1',revision:2}]};
  const input={settings,policy,candidate};
  const fresh=automaticChangeoverDecision(input);
  assert.equal(fresh.action,'publish');
  assert.deepEqual(automaticChangeoverDecision({...input,candidate:{...candidate,evidence:[...candidate.evidence].reverse()},previous:fresh}),
    {action:'replay',key:fresh.key});
  assert.equal(automaticChangeoverDecision({...input,standard:{state:'outdated'}}).reason,'protectedStandard');
  assert.equal(automaticChangeoverDecision({...input,settings:{...settings,enabled:false}}).reason,'notEnabled');
  assert.equal(automaticChangeoverDecision({...input,candidate:{...candidate,epoch:'old'}}).reason,'notQualified');
  assert.equal(automaticChangeoverDecision({...input,candidate:{...candidate,evidenceStatus:'reassessment'}}).reason,'reassessmentRequired');
});

test('evidence uses supported changeover events and never invents time or scrap from order context',()=>{
  const occurrence={id:'changeover',factory:'f',line:'l',predecessorRevision:'old',successorRevision:'new',timeComplete:true,confirmedPhysical:true};
  const event={id:'event',revision:1,factory:'f',line:'l',occurrence:'changeover',start:0,end:1800,
    approved:true,nature:'planned',activity:'changeover',lineBlocking:true,classificationCurrent:true};
  assert.equal(deriveChangeoverEvidence({occurrence:{...occurrence,confirmedPhysical:false},downtime:[event]}),null);
  const result=deriveChangeoverEvidence({occurrence,downtime:[event,event],scrap:{total:'30'}});
  assert.equal(result.time.value,1800);
  assert.equal(result.time.evidence.length,1);
  assert.equal(result.scrap.value,null);
  assert.equal(deriveChangeoverEvidence({occurrence,downtime:[{...event,activity:'preventive_maintenance'}]}).time.value,null);
  assert.equal(deriveChangeoverEvidence({occurrence,downtime:[{...event,classificationCurrent:false}]}).time.value,null);
});

test('disabled-mode descriptive learning separates real, synthetic, manual, stale and unknown evidence',()=>{
  const point={metric:'time',source_kind:'derived',current:true,eligible:true,site_evidence:'operational',value:'2.125'};
  const observations=[point,{...point,source_kind:'measured',value:'1.875'},
    {...point,site_evidence:'demonstration',value:'1000'},
    {...point,source_kind:'manual',value:'500'},
    {...point,source_kind:'imported',value:'400'},
    {...point,current:false,value:'900'}, {...point,value:null}];
  const summary=describeChangeoverEvidence({observations,complete:true});
  assert.equal(summary.time.state,'learning');
  assert.equal(summary.time.statistics.mean,2);
  assert.equal(summary.time.statistics.inference,null);
  assert.equal(summary.time.observed,2);
  assert.equal(summary.time.demo,1);
  assert.equal(summary.time.revised,1);
  assert.equal(summary.scrap.statistics,null);
  assert.equal(describeChangeoverEvidence({observations,complete:false}).time.state,'incomplete');
});
