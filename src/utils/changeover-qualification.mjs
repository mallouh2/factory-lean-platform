import {qualifyChangeover} from './changeover-estimation.mjs';
import {decimalCompare} from './quality-quantities.mjs';

// PostgreSQL emits UTC timestamps with up to six fractional digits. Using a relative
// time origin keeps one-microsecond boundaries distinct in the statistical model.
function timestampMicros(input) {
  const match=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|\+00:00)$/.exec(input);
  if(!match) throw new RangeError('Invalid qualification timestamp');
  return BigInt(Date.parse(match[1]+'Z'))*1000n+BigInt((match[2]??'').padEnd(6,'0'));
}

// Only the mathematical model receives binary floating-point approximations. The
// frozen physical values, units and evidence references stay exact and unchanged.
function evaluateFrozen({protocol,policy,snapshot}, model, restart) {
  if(!snapshot || protocol.model_version!==model || policy.version!==protocol.policy_version
    || policy.metric!==protocol.metric || snapshot.metric!==protocol.metric || snapshot.revision!==protocol.revision)
    return {state:'learning',reason:'qualificationSnapshotRequired'};
  const origin=timestampMicros(protocol.train_through);
  const time=stamp=>{
    const micros=Number(timestampMicros(stamp)-origin);
    if(!Number.isSafeInteger(micros)) throw new RangeError('Qualification timestamp outside exact model range');
    return micros/1000;
  };
  const baselineAsOf=time(protocol.frozen_at);
  const asOf=time(snapshot.sealed_at);
  const validateThrough=time(protocol.validate_through);
  const optional=value=>value==null?null:Number(value);
  const observations=snapshot.observations.filter(row=>row.eligible).map(row=>({
    id:row.id,revision:restart?Number(row.revision):row.revision,eligible:true,epoch:policy.epoch,block:row.block,
    observedAt:time(row.observed_at),recordedAt:time(row.recorded_at),value:Number(row.value),
    baseline:Number(protocol.baseline),baselineAsOf,
  }));
  const result=qualifyChangeover({observations,asOf,policy:{approved:true,epoch:policy.epoch,
    trainThrough:0,validateThrough,reviewDays:protocol.review_days,confidence:Number(policy.confidence),
    minTraining:policy.min_training,minHoldout:policy.min_holdout,absoluteError:Number(policy.absolute_error),
    relativeError:optional(policy.relative_error),relativeFloor:optional(policy.relative_floor),
    maxMae:Number(policy.maximum_mae),maxBaselineDeterioration:Number(policy.maximum_baseline_deterioration),
    coverageRisk:optional(policy.coverage_risk),minCoverage:optional(policy.minimum_coverage),
    maxAbsoluteBias:restart?optional(policy.maximum_absolute_bias):null,
  },review:{epoch:policy.epoch,reviewedAt:asOf,assumptionsVerified:snapshot.review.assumptions_verified,
    precisionVerified:snapshot.review.precision_verified,holdoutTrialsIndependent:snapshot.review.holdout_trials_independent}});
  return result.nextReviewAt==null?result:{...result,nextReviewAt:Number(origin)/1000+result.nextReviewAt};
}

export const evaluateFrozenChangeover=input=>evaluateFrozen(input,'FL-MM-APS1C-05@0.1',false);
export const evaluateFrozenRestart=input=>evaluateFrozen(input,'FL-MM-APS1D-06@0.1',true);

export function qualificationEvidenceStatus({protocol,snapshot},live) {
  if(!snapshot) return {state:'pending',reason:'unsealed'};
  const supporting=snapshot.observations.filter(row=>row.eligible);
  if(!supporting.length) return {state:'pending',reason:'noEligibleEvidence'};
  if(live?.complete!==true || !Array.isArray(live.observations)) return {state:'reassessment',reason:'evidenceUnavailable'};
  const latest=new Map(live.observations.filter(row=>row.metric===protocol.metric).map(row=>[row.id,row]));
  for(const point of supporting) {
    const row=latest.get(point.id);
    if(!row || row.revision!==point.revision || row.current!==true || row.eligible!==true
      || row.site_evidence!=='operational' || row.source_kind!==point.source_kind
      || typeof row.value!=='string' || typeof point.value!=='string' || decimalCompare(row.value,point.value)!==0
      || timestampMicros(row.observed_at)!==timestampMicros(point.observed_at))
      return {state:'reassessment',reason:'evidenceChanged'};
  }
  return {state:'current'};
}
