import {createHash} from 'node:crypto';
import {historyDate, historyUuid} from './aps3b-native.mjs';
import {localDateTimeToUtc} from '../utils/manufacturing.mjs';
import {forecastTargets, offsetWeeks, weekStart} from './aps3b-forecast-input.mjs';
import {closedForecastOutcomes, contiguousForecastTraining, forecastScopeKey} from './aps3b-forecast-evaluation.mjs';
import {defaultForecastHorizon, fitDemandForecast, forecastCandidates} from './aps3b-forecast-models.mjs';
import {
  average, cumulativeScores, diagnosticIntervalLevels, empiricalResidualBand, predictiveBounds,
  quantity, relativeCumulativeSkill, scorePredictionIntervals, total,
} from './aps3b-forecast-reliability-metrics.mjs';

export const reliabilityVersion = 'lead-time-reliability-v1';
export const reliabilityModelVersion = 'aps3b-expected-demand-v1';
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,canonical(value[key])]));
}
const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export function checkFrozenReliabilityPlan({planId,...definition}) {
  if (definition.state!=='frozen' || planId!==hash(definition)) throw new TypeError('Frozen plan signature differs');
}
const midnight = (day,zone) => Date.parse(localDateTimeToUtc(day+'T00:00',zone));
const atIso = at => new Date(at).toISOString();
const candidateKey = ({model, alpha, beta, window}) => JSON.stringify([model,alpha,beta,window]);
const conventional = new Set(['mean','naive','zero']);
const boundScope = scope => ({factory:scope.factory,product:scope.product,unit:scope.unit,target:scope.target,
  zone:scope.zone,source:scope.source,namespace:scope.namespace??null});

function validateScope(scope) {
  if (!historyUuid.test(scope.factory) || !historyUuid.test(scope.product) || !scope.unit ||
      !forecastTargets.includes(scope.target) || !['native','imported'].includes(scope.source) ||
      scope.source === 'imported' && !scope.namespace || scope.source === 'native' && scope.namespace)
    throw new TypeError('Invalid forecast reliability scope');
}

function proposedPolicy(policy) {
  if (policy === null) return null;
  const {version,minimumIndependentWindows,maxAbsoluteBias,minimumSkill,minimumCoverage80,minimumCoverage95}=policy;
  if (typeof version !== 'string' || !version || !Number.isSafeInteger(minimumIndependentWindows) ||
      minimumIndependentWindows < 2 || !quantity(maxAbsoluteBias) || !quantity(minimumSkill) || minimumSkill > 1 ||
      ![minimumCoverage80,minimumCoverage95].every(value=>quantity(value)&&value<=1))
    throw new RangeError('Incomplete proposed statistical policy');
  return {version,minimumIndependentWindows,maxAbsoluteBias,minimumSkill,minimumCoverage80,minimumCoverage95};
}

export function reliabilityWindow(plan, origin, phase = 'holdout') {
  if (!historyDate(origin) || weekStart(origin) !== origin || !['holdout','monitoring'].includes(phase))
    throw new RangeError('An evaluation origin must be a factory Monday');
  const start = offsetWeeks(origin,plan.leadWeeks);
  const end = offsetWeeks(start,plan.horizon.weeks);
  return {phase,origin,start,end,originAt:atIso(midnight(origin,plan.scope.zone)),
    startsAt:atIso(midnight(start,plan.scope.zone)),
    outcomeAt:atIso(midnight(offsetWeeks(end,plan.reconciliationWeeks),plan.scope.zone))};
}

function trainingAt(snapshot, scope, window) {
  if (snapshot.state !== 'complete') return null;
  if (forecastScopeKey(snapshot) !== forecastScopeKey(scope)) throw new TypeError('Mismatched forecast scope');
  if (Date.parse(snapshot.asOf) !== Date.parse(window.originAt) || snapshot.currentWeek !== window.origin)
    throw new RangeError('Training information cutoff differs from frozen origin');
  return contiguousForecastTraining(snapshot);
}

function outcomeAt(snapshot, scope, window, weeks) {
  if (snapshot.state !== 'complete') return null;
  if (forecastScopeKey(snapshot) !== forecastScopeKey(scope)) throw new TypeError('Mismatched forecast scope');
  if (Date.parse(snapshot.asOf) !== Date.parse(window.outcomeAt))
    throw new RangeError('Outcome information cutoff differs from frozen reconciliation');
  return closedForecastOutcomes(snapshot,window.start,weeks);
}

function independent(rows) {
  const kept=[];
  for (const row of rows) if (!kept.length || row.start >= kept.at(-1).end) kept.push(row);
  return kept;
}

function matchedRows(plan, pairs) {
  let previous='';
  return pairs.map(({origin,training,outcome})=>{
    if (origin <= previous) throw new RangeError('Repeated or unordered origins');
    previous=origin;
    const window=reliabilityWindow(plan,origin);
    const history=trainingAt(training,plan.scope,window),actual=outcomeAt(outcome,plan.scope,window,plan.horizon.weeks);
    return history?.length && actual ? {...window,history,actual,trainingId:training.snapshotId,outcomeId:outcome.snapshotId} : null;
  });
}

function predict(plan, history, candidate) {
  return fitDemandForecast(history,candidate,plan.leadWeeks+plan.horizon.weeks)?.slice(plan.leadWeeks) ?? null;
}

function comparison(plan, rows, candidates) {
  if (!rows.length) return [];
  return candidates.flatMap(candidate=>{
    const forecasts=rows.map(row=>predict(plan,row.history,candidate));
    if (forecasts.some(weeks=>weeks===null)) return [];
    return [{candidate, ...cumulativeScores(rows.map((row,i)=>total(forecasts[i])-total(row.actual)))}];
  }).sort((a,b)=>a.mse-b.mse || Number(conventional.has(b.candidate.model))-Number(conventional.has(a.candidate.model)));
}

function counts(rows, requested) {
  const observed=new Map();
  for (const row of rows) row.actual.forEach((value,i)=>{
    const week=offsetWeeks(row.start,i);
    observed.set(week,observed.has(week)&&observed.get(week)!==value?null:value);
  });
  return {origins:rows.length,distinctWeeks:observed.size,nonOverlappingWindows:independent(rows).length,
    eligiblePositive:[...observed.values()].filter(value=>value>0).length,
    verifiedZero:[...observed.values()].filter(value=>value===0).length,
    conflictingOutcomeWeeks:[...observed.values()].filter(value=>value===null).length,skipped:requested-rows.length,
    overlappingWindows:rows.length-independent(rows).length};
}

function bandFor(plan, rows, chosen) {
  const usable=independent(rows.filter(row=>predict(plan,row.history,chosen)!==null));
  const residuals=usable.map(row=>{
    const point=predict(plan,row.history,chosen);
    return row.actual.map((actual,i)=>actual-point[i]);
  });
  return diagnosticIntervalLevels.map(level=>({level,
    byWeek:Array.from({length:plan.horizon.weeks},(_,i)=>empiricalResidualBand(residuals.map(row=>row[i]),level)),
    cumulative:empiricalResidualBand(residuals.map(total),level)}));
}

export function freezeForecastReliability({scope,horizon,lineage,policy=null,leadWeeks=0,reconciliationWeeks,
  frozenAt,selection,calibration,holdoutOrigins,monitoringOrigins=[],candidates=forecastCandidates,study='retrospective'}) {
  scope=boundScope(scope);
  validateScope(scope);
  if (horizon.state!=='resolved') return {state:'insufficient',reason:'replenishmentHorizonUnresolved'};
  if (!Number.isInteger(horizon.weeks) || horizon.weeks<1 || horizon.weeks>defaultForecastHorizon ||
      !Number.isInteger(leadWeeks) || leadWeeks < 0 || leadWeeks > 12 ||
      !Number.isInteger(reconciliationWeeks) || reconciliationWeeks < 0 || reconciliationWeeks > 12 ||
      !/^[a-f0-9]{64}$/.test(lineage) || !['retrospective','prospective','synthetic'].includes(study))
    throw new RangeError('Invalid reliability plan definition');
  if (study==='prospective' && leadWeeks<1) throw new RangeError('Prospective capture must precede demand');
  const freezeTime=Date.parse(frozenAt);
  if (!Number.isFinite(freezeTime)) throw new RangeError('Invalid freeze time');
  for (const component of horizon.components) {
    if (component.factory!==scope.factory || component.product!==scope.product ||
        !(Date.parse(component.availableAt)<=freezeTime && Date.parse(component.effectiveAt)<=freezeTime))
      throw new RangeError('Replenishment evidence unavailable at freeze');
  }
  const plan={version:reliabilityVersion,modelVersion:reliabilityModelVersion,scope,horizon:structuredClone(horizon),lineage,
    policy:proposedPolicy(policy),leadWeeks,reconciliationWeeks,frozenAt:atIso(freezeTime),study,
    objective:'cumulative-squared-error',uncertaintyMethod:'empirical-residual-order-statistics-v1',
    candidates:candidates.map(({model,alpha,beta,window})=>({model,alpha,beta,window}))};
  if (!plan.candidates.some(c=>c.model==='mean') || !plan.candidates.some(c=>c.model==='naive') ||
      new Set(plan.candidates.map(candidateKey)).size!==plan.candidates.length)
    throw new TypeError('Conventional baselines and unique candidate definitions required');
  if (!selection.length || !calibration.length || !holdoutOrigins.length)
    return {state:'insufficient',reason:'missingProtocolStage'};
  const windows=(origins,phase)=>origins.map(origin=>reliabilityWindow(plan,origin,phase));
  const selectedWindows=windows(selection.map(pair=>pair.origin),'holdout');
  const calibrationWindows=windows(calibration.map(pair=>pair.origin),'holdout');
  const heldWindows=windows(holdoutOrigins,'holdout');
  const monitoringWindows=windows(monitoringOrigins,'monitoring');
  if (horizon.components.some(component=>Date.parse(component.availableAt)>Date.parse(selectedWindows[0].originAt) ||
      Date.parse(component.effectiveAt)>Date.parse(selectedWindows[0].originAt)))
    throw new RangeError('Replenishment revision unavailable at the first selection origin');
  if ([...selectedWindows,...calibrationWindows,...heldWindows,...monitoringWindows]
      .some((window,i,all)=>i>0 && window.origin<=all[i-1].origin) ||
      Date.parse(selectedWindows.at(-1).outcomeAt)>Date.parse(calibrationWindows[0].originAt) ||
      Date.parse(calibrationWindows.at(-1).outcomeAt)>freezeTime ||
      freezeTime>=Date.parse(heldWindows[0].originAt) ||
      monitoringWindows.length && Date.parse(heldWindows.at(-1).outcomeAt)>Date.parse(monitoringWindows[0].originAt))
    throw new RangeError('Selection, calibration, freeze, holdout and monitoring must remain chronological');
  const validation=matchedRows(plan,selection).filter(Boolean);
  const score=comparison(plan,validation,plan.candidates);
  const chosen=score.find(row=>row.candidate.model!=='zero')?.candidate;
  if (independent(validation).length<2 || !chosen || !score.some(row=>row.candidate.model==='mean') ||
      !score.some(row=>row.candidate.model==='naive')) return {state:'insufficient',reason:'independentSelectionEvidence'};
  const calibrated=matchedRows(plan,calibration).filter(Boolean);
  const halves=[validation.slice(0,Math.floor(validation.length/2)),validation.slice(Math.floor(validation.length/2))];
  const preferenceByWindow=halves.map(rows=>comparison(plan,rows,plan.candidates).find(row=>row.candidate.model!=='zero')?.candidate??null);
  const frozen={state:'frozen', ...plan,chosen,benchmarks:score.filter(row=>conventional.has(row.candidate.model)).map(row=>row.candidate),
    selection:score,selectionCounts:counts(validation,selection.length),calibrationCounts:counts(calibrated,calibration.length),
    selectionEvidence:validation.map(({origin,trainingId,outcomeId})=>({origin,trainingId,outcomeId})),
    calibrationEvidence:calibrated.map(({origin,trainingId,outcomeId})=>({origin,trainingId,outcomeId})),
    preferenceByWindow,calibration:bandFor(plan,calibrated,chosen),windows:[...heldWindows,...monitoringWindows]};
  return {...frozen,planId:hash(frozen)};
}

export function issueReliabilityForecast(plan, window, training) {
  checkFrozenReliabilityPlan(plan);
  if (!plan.windows.some(saved=>saved.origin===window.origin && hash(saved)===hash(window)))
    throw new TypeError('Forecast window differs from frozen plan');
  const history=trainingAt(training,plan.scope,window);
  if (!history?.length) return {state:'insufficient',reason:'trainingGap'};
  const models=[...new Map([plan.chosen,...plan.benchmarks].map(c=>[candidateKey(c),c])).values()];
  const predictions=models.map(candidate=>({candidate,values:predict(plan,history,candidate)}));
  if (predictions.some(row=>row.values===null)) return {state:'insufficient',reason:'matchedCandidateUnavailable'};
  return {state:'issued',planId:plan.planId,origin:window.origin,trainingId:training.snapshotId,predictions};
}

export function observeReliabilityWindow(plan,window,issued,outcome) {
  checkFrozenReliabilityPlan(plan);
  if (!plan.windows.some(saved=>saved.origin===window.origin && hash(saved)===hash(window)))
    throw new TypeError('Observation window differs from frozen plan');
  if (issued.state!=='issued') return {state:'insufficient',reason:'forecastNotIssued'};
  if (issued.planId!==plan.planId || issued.origin!==window.origin) throw new TypeError('Mismatched issued forecast');
  const actual=outcomeAt(outcome,plan.scope,window,plan.horizon.weeks);
  if (!actual) return {state:'insufficient',reason:'outcomeGap'};
  const point=issued.predictions.find(row=>candidateKey(row.candidate)===candidateKey(plan.chosen)).values;
  const intervals=plan.calibration.map(entry=>({level:entry.level,
    weekly:point.map((value,i)=>predictiveBounds(value,entry.byWeek[i])),
    cumulative:predictiveBounds(total(point),entry.cumulative)}));
  return {state:'observed',...window,planId:plan.planId,actual,predictions:issued.predictions,
    trainingId:issued.trainingId,outcomeId:outcome.snapshotId,intervals};
}

export function summarizeForecastReliability(plan, observations, live, observationKind='retrospective') {
  const unavailable=(state,reason)=>({state,reason,qualification:'experimental-only',fallback:'confirmed-only',operational:false});
  if (plan.state!=='frozen') return unavailable('insufficient',plan.reason);
  checkFrozenReliabilityPlan(plan);
  const changed=[
    [forecastScopeKey(plan.scope)!==forecastScopeKey(live.scope),'scopeChanged'],
    [live.lineage!==plan.lineage,'sourceLineageChanged'],
    [live.modelVersion!==plan.modelVersion,'modelVersionChanged'],
    [live.policyVersion!==(plan.policy?.version??null),'policyVersionChanged'],
    [live.horizonRevision!==hash(plan.horizon),'horizonChanged'],
    [live.deteriorated===true,'monitoringDeterioration'],
  ].find(([mismatch])=>mismatch);
  if(changed) return unavailable('stale',changed[1]);
  const origins=new Set();
  for (const row of observations) {
    if (row.planId!==plan.planId || !plan.windows.some(window=>window.origin===row.origin &&
        (row.state!=='observed'||window.phase===row.phase&&window.start===row.start&&window.end===row.end)) || origins.has(row.origin))
      throw new TypeError('Invalid or repeated observation identity');
    origins.add(row.origin);
  }
  const evaluated=observations.filter(row=>row.state==='observed').sort((a,b)=>a.origin.localeCompare(b.origin));
  const held=evaluated.filter(row=>row.phase==='holdout'), monitoring=evaluated.filter(row=>row.phase==='monitoring');
  const scheduledHoldout=plan.windows.filter(window=>window.phase==='holdout');
  const pendingWindows=scheduledHoldout.filter(window=>!origins.has(window.origin)).length;
  if (!held.length) {
    if (pendingWindows) return unavailable('pending','noHoldoutResults');
    const reasons=new Set(observations.filter(row=>scheduledHoldout.some(window=>window.origin===row.origin)).map(row=>row.reason));
    return unavailable('insufficient',reasons.size===1 ? [...reasons][0] : 'noUsableHoldoutResults');
  }
  const chosenError=row=>total(row.predictions.find(p=>candidateKey(p.candidate)===candidateKey(plan.chosen)).values)-total(row.actual);
  const cumulative=cumulativeScores(held.map(chosenError));
  const baselines=plan.benchmarks.map(candidate=>{
    const scored=cumulativeScores(held.map(row=>total(row.predictions.find(p=>candidateKey(p.candidate)===candidateKey(candidate)).values)-total(row.actual)));
    return {candidate,...scored,skill:relativeCumulativeSkill(cumulative,scored)};
  });
  const intervals=plan.calibration.map(({level},index)=>({level,
    cumulative:scorePredictionIntervals(held.flatMap(row=>row.intervals[index].cumulative?
      [{...row.intervals[index].cumulative,actual:total(row.actual)}]:[]),level),
    weekly:Array.from({length:plan.horizon.weeks},(_,i)=>scorePredictionIntervals(held.flatMap(row=>row.intervals[index].weekly[i]?
      [{...row.intervals[index].weekly[i],actual:row.actual[i]}]:[]),level))}));
  const segment=rows=>{
    const actual=independent(rows).flatMap(row=>row.actual),positive=actual.filter(value=>value>0);
    const errors=rows.map(chosenError);
    let over=0,under=0,maxConsecutiveOver=0,maxConsecutiveUnder=0;
    for(const error of errors){
      over=error>0?over+1:0;
      under=error<0?under+1:0;
      maxConsecutiveOver=Math.max(maxConsecutiveOver,over);
      maxConsecutiveUnder=Math.max(maxConsecutiveUnder,under);
    }
    return {occurrence:actual.length?positive.length/actual.length:null,positiveSize:average(positive),
      overOrigins:errors.filter(value=>value>0).length,underOrigins:errors.filter(value=>value<0).length,
      maxConsecutiveOver,maxConsecutiveUnder,errors:cumulativeScores(errors)};
  };
  const sample={...counts(held,scheduledHoldout.length-pendingWindows),pendingWindows};
  const independentHeld=independent(held);
  const policy=plan.policy;
  const genuine=plan.study==='prospective' && observationKind==='persisted-prospective' &&
    plan.horizon.components.every(row=>row.authority==='authorized') && held.every(row=>
      Date.parse(row.recordedFreezeAt)<Date.parse(row.originAt) &&
      Date.parse(row.issuedAt)>=Date.parse(row.originAt) && Date.parse(row.issuedAt)<Date.parse(row.startsAt) &&
      Date.parse(row.observedAt)>=Date.parse(row.outcomeAt));
  const tested=policy && !sample.pendingWindows && sample.nonOverlappingWindows>=policy.minimumIndependentWindows &&
    intervals.every(interval=>interval.cumulative.count===sample.origins);
  const independentScore=cumulativeScores(independentHeld.map(chosenError));
  const passed=tested && Math.abs(independentScore.bias)<=policy.maxAbsoluteBias &&
    plan.benchmarks.filter(candidate=>candidate.model!=='zero').every(candidate=>{
      const baseline=cumulativeScores(independentHeld.map(row=>
        total(row.predictions.find(p=>candidateKey(p.candidate)===candidateKey(candidate)).values)-total(row.actual)));
      const skill=relativeCumulativeSkill(independentScore,baseline);
      return skill!==null && skill>=policy.minimumSkill;
    }) &&
    intervals.every(interval=>scorePredictionIntervals(independentHeld.map(row=>{
      const band=row.intervals.find(item=>item.level===interval.level).cumulative;
      return {...band,actual:total(row.actual)};
    }),interval.level).coverage>=(interval.level===0.8?policy.minimumCoverage80:policy.minimumCoverage95));
  return {state:'evaluated',qualification:'experimental-only',fallback:'confirmed-only',operational:false,
    prospectiveEvidence:genuine?(sample.pendingWindows?'collecting':'collected'):'pending',
    statisticalCriteria:tested?passed?'proposed-policy-passed':'proposed-policy-failed':'insufficient-or-no-policy',
    operationalBenefit:'pending',counts:sample,cumulative,baselines,intervals,
    uncertainty:intervals.every(item=>item.cumulative.count>0)?'evaluated':'limited-or-unavailable',
    stability:{earlier:segment(held.slice(0,Math.ceil(held.length/2))),recent:segment(held.slice(Math.ceil(held.length/2))),
      monitoring:segment(monitoring),preferenceByWindow:plan.preferenceByWindow}};
}

export const reliabilityHorizonRevision = hash;
