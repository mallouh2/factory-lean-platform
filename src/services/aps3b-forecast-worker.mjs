import {localDateTimeToUtc} from '../utils/manufacturing.mjs';
import {readDemandEvidence} from './aps3b-analysis-evidence.mjs';
import {forecastTargets, offsetWeeks, readForecastInputs, weekStart} from './aps3b-forecast-input.mjs';
import {defaultForecastHorizon} from './aps3b-forecast-models.mjs';
import {evaluateDemandForecasts, forecastEvaluationVersion} from './aps3b-forecast-evaluation.mjs';

const maximumImportSources = 2;

// Each run uses at most five historical cutoffs per population, from one
// guarded repeatable-read connection. Share replay across targets.
export async function evaluateForecastRevision(query, job) {
  const result = {version:forecastEvaluationVersion,qualified:false,operational:false,
    sourceRevision:String(job.revision),sourceDigest:job.source_digest,asOf:job.captured_at,comparisons:[]};
  if (!job.source_digest || !job.zone || !job.unit) return {...result, reason:'descriptiveEvidenceIncomplete'};
  const horizon = defaultForecastHorizon;
  const request = {factory:job.factory_id,product:job.product_id,unit:job.unit};
  const captured = new Date(job.captured_at);
  const localDay = new Intl.DateTimeFormat('sv-SE',{timeZone:job.zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(captured);
  const anchor = weekStart(localDay);
  const instant = day => localDateTimeToUtc(day+'T00:00',job.zone);
  const imported = await readDemandEvidence(query,{...request,source:'imported',origin:captured.toISOString()});
  const names = [...new Set((imported.imported ?? []).filter(row =>
    ['registration','delivery'].includes(row.dateBasis) && ['day','week'].includes(row.grain)).map(row => row.source))].sort();
  const populations = [{source:'native'},...names.slice(0,maximumImportSources).map(namespace => ({source:'imported',namespace}))];
  if (imported.status !== 'complete') result.importsIncomplete = imported.reason;
  result.importPopulationsDeferred = Math.max(0,names.length-maximumImportSources);
  for (const population of populations) {
    const targets = population.source === 'native' ? forecastTargets :
      forecastTargets.filter(target => target !== 'net-demand');
    if (population.source === 'native' && job.native_verified < horizon) {
      for (const target of targets)
        result.comparisons.push({...population,target,state:'insufficient',reason:'verifiedWeeksDoNotCoverHorizon'});
      continue;
    }
    const cache = new Map();
    // One post-horizon week for reconciliation is an experimental convention.
    // The second validation outcome is frozen at the first holdout origin.
    const holdoutDay = offsetWeeks(anchor,-horizon-1);
    const validateDay = offsetWeeks(holdoutDay,-horizon-1);
    const earlyDay = offsetWeeks(validateDay,-1);
    const points = [earlyDay,validateDay,offsetWeeks(holdoutDay,-1),holdoutDay,anchor];
    for (const day of points)
      cache.set(day,await readForecastInputs(query,{...request,...population,origin:instant(day)},targets));
    for (const target of targets) {
      const pair = (from,to) => ({training:cache.get(from)[target],outcome:cache.get(to)[target]});
      const comparison = evaluateDemandForecasts({
        validation:[pair(earlyDay,offsetWeeks(holdoutDay,-1)),pair(validateDay,holdoutDay)],
        holdout:[pair(holdoutDay,anchor)],horizon,
      });
      result.comparisons.push({...population,target,result:comparison});
    }
  }
  return result;
}
