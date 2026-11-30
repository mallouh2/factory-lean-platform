import { createHash } from 'node:crypto';
import { decimalCompare } from './quality-quantities.mjs';

// FL-MM-APS1C-05: count distinct directed contexts by metric, with unknown scope explicit.
export function changeoverCoverage({ eligibleContexts, estimates, scopeVerified }) {
  const keys = new Set(eligibleContexts);
  return Object.fromEntries(['time','scrap'].map(metric => {
    const entries = estimates.filter(entry => entry.metric === metric && keys.has(entry.context));
    const observed = new Set(entries.filter(entry => entry.observed).map(entry => entry.context));
    const qualified = new Set(entries.filter(entry => entry.state === 'qualified').map(entry => entry.context));
    return [metric,{observed:observed.size,qualified:qualified.size,applicable:scopeVerified ? keys.size : null,
      unknown:scopeVerified ? keys.size-qualified.size : null,
      fraction:scopeVerified && keys.size ? qualified.size/keys.size : null}];
  }));
}

// FL-MM-APS1C-06. The legacy setup is one allowance for the whole transition.
export function resolveAdvisoryChangeover({ enabled, mandatoryVerified, baselineSeconds, time, scrap, at }) {
  const usable = entry => Number.isFinite(at) && entry?.state === 'active' && entry.fullCoverage === true
    && Number.isFinite(entry.from) && entry.from <= at && (entry.until == null || entry.until > at)
    && entry.value != null && (entry.source==='engineering' || entry.evidenceStatus==='current');
  const advancedTime = enabled === true && mandatoryVerified === true && usable(time)
    && Number.isSafeInteger(time.value) && time.value >= 0;
  const scrapComparison = usable(scrap) ? decimalCompare(scrap.value,'0') : null;
  const advancedScrap = enabled === true && mandatoryVerified === true && scrapComparison !== null && scrapComparison >= 0;
  return {
    seconds:advancedTime ? time.value : Number.isSafeInteger(baselineSeconds) && baselineSeconds >= 0 ? baselineSeconds : null,
    timeSource:advancedTime?'advanced':'basic',
    scrapKg:advancedScrap ? scrap.value : null,
    mandatoryVerified:mandatoryVerified===true,
    estimateIds:[...(advancedTime?[time.id]:[]),...(advancedScrap?[scrap.id]:[])],
  };
}

// FL-MM-APS1C-07. The persistence layer must lock and recheck before publishing.
export function automaticChangeoverDecision({ settings, policy, candidate, standard, previous }) {
  if (!settings?.enabled || settings.mode!=='automatic' || !settings.automaticOptIn
    || !policy?.approved || settings.policyVersion!==policy.version) return {action:'hold',reason:'notEnabled'};
  if (standard) return {action:'hold',reason:'protectedStandard'};
  if (candidate?.evidenceStatus!=='current') return {action:'hold',reason:'reassessmentRequired'};
  if (candidate?.state!=='qualified' || !candidate.fullCoverage || candidate.epoch!==settings.epoch
    || !settings.metrics?.includes(candidate.metric) || candidate.policyVersion!==policy.version
    || !Array.isArray(candidate.evidence) || !candidate.evidence.length
    || !candidate.evidence.every(point => point.id && Number.isInteger(point.revision) && point.revision>0))
    return {action:'hold',reason:'notQualified'};
  const evidence = candidate.evidence.map(point=>[point.id,point.revision]).sort((a,b)=>a[0].localeCompare(b[0]) || a[1]-b[1]);
  const identity = [settings.factory,candidate.context,candidate.metric,candidate.modelVersion,policy.version,
    evidence,candidate.epoch,candidate.validationCutoff];
  if (!identity.every(value=>value!=null)) return {action:'hold',reason:'missingProvenance'};
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return {action:previous?.key===key?'replay':'publish',key};
}
