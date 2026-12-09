import {readForecastInputs} from './aps3b-forecast-input.mjs';
import {
  issueReliabilityForecast, observeReliabilityWindow, reliabilityModelVersion, reliabilityVersion, summarizeForecastReliability,
} from './aps3b-forecast-reliability.mjs';

// A leased job contributes one bounded replay only. Training and calibration
// belong to the frozen study, never to polling new holdout outcomes.
export async function evaluateReliabilityWindow(query, job) {
  const {plan,origin}=job;
  if (plan.version!==reliabilityVersion || plan.modelVersion!==reliabilityModelVersion)
    return {invalidate:'modelChanged'};
  const window=plan.windows.find(candidate=>candidate.origin===origin);
  if (!window) throw new TypeError('Origin is not in the frozen plan');
  if (job.missedIssue) return {state:'insufficient',reason:'prospectiveIssueMissed',planId:plan.planId,origin};
  const target=plan.scope.target;
  const request={...plan.scope,origin:job.issued?window.outcomeAt:window.originAt};
  const evidence=(await readForecastInputs(query,request,[target]))[target];
  const result=job.issued?observeReliabilityWindow(plan,window,job.issued,evidence):
    issueReliabilityForecast(plan,window,evidence);
  return {...result,planId:plan.planId,origin};
}

// Internal read contract for an authorized diagnostic process. No client RPC.
export async function readPersistedForecastReliability(query, planId, currentPolicy) {
  if (!/^[a-f0-9]{64}$/.test(planId)) throw new TypeError('Invalid reliability plan ID');
  const [study]=await query(`select jsonb_build_object('plan',p.plan,'invalidated',p.invalidation_reason,
    'lineage',private.aps_forecast_reliability_lineage(p.factory_id,p.product_id,p.plan#>>'{scope,source}',p.plan#>>'{scope,namespace}'),
    'observations',coalesce((select jsonb_agg(
      coalesce(w.observation,w.issued,jsonb_build_object('state','insufficient','reason','prospectiveIssueMissed',
        'planId',w.plan_id,'origin',w.origin))||jsonb_build_object('recordedFreezeAt',p.recorded_at,
        'issuedAt',w.issued_at,'observedAt',w.observed_at) order by w.origin)
      from private.aps_forecast_reliability_windows w
      where w.plan_id=p.plan_id and (w.observed_at is not null or w.issued->>'state'='insufficient'
        or (w.issued is null and w.next_at is null))),'[]'))
    from private.aps_forecast_reliability_plans p where p.plan_id='${planId}';`);
  if (!study) return {state:'insufficient',reason:'noFrozenStudy',operational:false,fallback:'confirmed-only'};
  if (study.invalidated) return {state:'stale',reason:study.invalidated,operational:false,fallback:'confirmed-only'};
  return summarizeForecastReliability(study.plan,study.observations,
    {...currentPolicy,lineage:study.lineage,modelVersion:reliabilityModelVersion},'persisted-prospective');
}
