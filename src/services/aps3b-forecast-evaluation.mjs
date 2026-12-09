import {localDateTimeToUtc} from '../utils/manufacturing.mjs';
import {offsetWeeks} from './aps3b-forecast-input.mjs';
import {defaultForecastHorizon, fitDemandForecast, forecastCandidates} from './aps3b-forecast-models.mjs';

export const forecastEvaluationVersion = 'matched-rolling-origin-v1';
const baselines = new Set(['mean','naive','zero']);
const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => values.length ? sum(values) / values.length : null;
export const forecastScopeKey = snapshot => JSON.stringify([
  snapshot.factory, snapshot.product, snapshot.unit, snapshot.target, snapshot.zone,
  snapshot.source, snapshot.namespace,
]);
const midnight = (date, zone) => Date.parse(localDateTimeToUtc(date + 'T00:00', zone));
function maeLeaders(rows) {
  if (!rows.length) return null;
  const mae = Math.min(...rows.map(row => row.pooled.mae));
  return {mae,models:rows.filter(row => row.pooled.mae === mae).map(row => row.candidate.model)};
}

function eligibleQuantity(bucket) {
  if (!bucket?.verified || bucket.open || bucket.flags.some(flag =>
    ['unresolved','missing','partial','interrupted','censored','exceptional'].includes(flag))) return null;
  if (typeof bucket.observed !== 'string' || !/^\d+(?:\.\d+)?$/.test(bucket.observed)) return null;
  const value = Number(bucket.observed);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function indexedBuckets(snapshot) {
  const weeks = new Map();
  for (const bucket of snapshot.buckets) {
    if (weeks.has(bucket.start) || bucket.end !== offsetWeeks(bucket.start, 1))
      throw new TypeError('Duplicate or invalid weekly observation');
    weeks.set(bucket.start, bucket);
  }
  return weeks;
}

export function contiguousForecastTraining(training) {
  const fit = indexedBuckets(training);
  const history = [];
  // Use only the last uninterrupted run ending at origin minus one week. A
  // missing period breaks the run rather than bringing earlier weeks closer.
  for (let week = offsetWeeks(training.currentWeek, -1);;) {
    const quantity = eligibleQuantity(fit.get(week));
    if (quantity === null) break;
    history.push(quantity);
    week = offsetWeeks(week, -1);
  }
  return history.reverse();
}

export function closedForecastOutcomes(outcome, start, horizon) {
  const observed = indexedBuckets(outcome);
  const actual = Array.from({length:horizon}, (_, step) => eligibleQuantity(observed.get(offsetWeeks(start, step))));
  return actual.some(value=>value===null) ? null : actual;
}

function matchedOrigin({training, outcome}, horizon, scope) {
  if (training.state !== 'complete' || outcome.state !== 'complete') return null;
  if (forecastScopeKey(training) !== scope || forecastScopeKey(outcome) !== scope) throw new TypeError('Mismatched forecast scope');
  const start = training.currentWeek;
  const cutoff = Date.parse(training.asOf), outcomeCutoff = Date.parse(outcome.asOf);
  const end = offsetWeeks(start, horizon);
  if (cutoff !== midnight(start, training.zone) || outcomeCutoff < midnight(end, training.zone))
    throw new RangeError('Forecast origin and outcome observation cutoffs do not match the horizon');
  const history = contiguousForecastTraining(training), actual = closedForecastOutcomes(outcome,start,horizon);
  if (!history.length || !actual) return null;
  const scale = mean(history.slice(1).map((value, i) => Math.abs(value - history[i])));
  return {start,end,cutoff,outcomeCutoff,history,actual,scale,
    trainingId:training.snapshotId,outcomeId:outcome.snapshotId};
}

function summarize(samples) {
  const errors = samples.map(sample => sample.error);
  const scaled = samples.filter(sample => sample.scale > 0).map(sample => Math.abs(sample.error) / sample.scale);
  const actual = sum(samples.map(sample => sample.actual));
  const absolute = sum(errors.map(Math.abs));
  const squared = sum(errors.map(error => error ** 2));
  const wape = actual > 0 ? absolute / actual : null;
  if (![actual, absolute, squared, sum(scaled), wape ?? 0].every(Number.isFinite))
    throw new RangeError('Evaluation numerical failure');
  return {count:errors.length, mae:mean(errors.map(Math.abs)), rmse:Math.sqrt(squared / errors.length),
    bias:mean(errors), mase:mean(scaled), maseCount:scaled.length,
    wape};
}

function score(candidate, cohort, horizon) {
  const predictions = cohort.map(origin => fitDemandForecast(origin.history, candidate, horizon));
  if (predictions.some(prediction => prediction === null)) return null;
  const matrix = cohort.map((origin, i) => origin.actual.map((actual, j) => ({
    actual, error:predictions[i][j] - actual, scale:origin.scale,
  })));
  const errors = matrix.map(row => sum(row.map(sample => sample.error)));
  const totals = {meanError:mean(errors), meanAbsoluteError:mean(errors.map(Math.abs)),
    overforecast:sum(errors.map(error => Math.max(error, 0))), underforecast:sum(errors.map(error => Math.max(-error, 0)))};
  if (!Object.values(totals).every(Number.isFinite)) throw new RangeError('Cumulative evaluation numerical failure');
  return {candidate, pooled:summarize(matrix.flat()), cumulative:totals,
    horizons:Array.from({length:horizon}, (_, index) => ({weeks:index+1, ...summarize(matrix.map(row => row[index]))}))};
}

export function evaluateDemandForecasts({validation, holdout = [], horizon = defaultForecastHorizon,
  candidates = forecastCandidates, minimumValidationOrigins = 2}) {
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 52 ||
      !Number.isInteger(minimumValidationOrigins) || minimumValidationOrigins < 2)
    throw new RangeError('Invalid experimental evaluation policy');
  if (!Array.isArray(validation) || !Array.isArray(holdout) ||
      !candidates.some(candidate => candidate.model === 'mean') || !candidates.some(candidate => candidate.model === 'naive'))
    throw new TypeError('Validation, chronological holdout and both primary baselines are required');
  const first = validation.find(pair => pair.training.state === 'complete')?.training;
  const insufficient = (reason, counts) => ({version:forecastEvaluationVersion,state:'insufficient',reason,
    qualified:false,operational:false,counts});
  if (!first) return insufficient('noCompleteForecastInput',{validation:0,holdout:0});
  const scope = forecastScopeKey(first);
  const origins = pairs => {
    let previous = -Infinity;
    return pairs.map(pair => {
      const at = Date.parse(pair.training.asOf);
      if (Number.isFinite(at)) {
        if (at <= previous) throw new RangeError('Evaluation origins must strictly increase');
        previous = at;
      }
      return matchedOrigin(pair, horizon, scope);
    }).filter(Boolean);
  };
  const validationCohort = origins(validation);
  const counts = {validation:validationCohort.length, holdout:0,
    validationSkipped:validation.length-validationCohort.length, holdoutSkipped:holdout.length};
  if (validationCohort.length < minimumValidationOrigins) return insufficient('matchedValidationOrigins',counts);

  const intermittent = validationCohort.some(origin => origin.history.includes(0));
  const validationScores = candidates.filter(candidate => candidate.model !== 'zero' || intermittent)
    .map(candidate => score(candidate, validationCohort, horizon)).filter(Boolean);
  const winners = new Map();
  for (const row of validationScores) {
    const current = winners.get(row.candidate.model);
    if (!current || row.pooled.mae < current.pooled.mae) winners.set(row.candidate.model,row);
  }
  const candidateRows = [...winners.values()];
  const preferred = candidateRows.filter(row => row.candidate.model !== 'zero').reduce((best,row) =>
    !best || row.pooled.mae < best.pooled.mae || row.pooled.mae === best.pooled.mae &&
      baselines.has(row.candidate.model) && !baselines.has(best.candidate.model) ? row : best,null);
  // No holdout value is read until the parameter and model choices are fixed.
  const holdoutStart = holdout.find(pair => pair.training.state === 'complete')?.training;
  if (holdoutStart && validationCohort.some(origin => origin.end > holdoutStart.currentWeek ||
      origin.outcomeCutoff > Date.parse(holdoutStart.asOf))) throw new RangeError('Holdout overlaps validation information');
  const holdoutCohort = origins(holdout);
  const allHoldoutScores = holdoutCohort.length ? candidateRows.map(row => score(row.candidate,holdoutCohort,horizon)) : [];
  const holdoutScores = allHoldoutScores.every(Boolean) ? allHoldoutScores : [];
  counts.holdout = holdoutCohort.length;
  counts.holdoutSkipped -= counts.holdout;
  const distinctWeeks = cohort => new Set(cohort.flatMap(origin =>
    Array.from({length:horizon},(_, offset) => offsetWeeks(origin.start,offset)))).size;
  counts.validationDistinctWeeks = distinctWeeks(validationCohort);
  counts.holdoutDistinctWeeks = distinctWeeks(holdoutCohort);
  const audit = cohort => cohort.map(({start,end,cutoff,outcomeCutoff,history,trainingId,outcomeId}) =>
    ({start,end,cutoff,outcomeCutoff,trainingWeeks:history.length,trainingId,outcomeId}));
  return {version:forecastEvaluationVersion,state:holdoutScores.length?'evaluated':'provisional',
    qualified:false,operational:false,scope:JSON.parse(scope), horizon,counts,
    forecastFunctional:'expected-demand',
    validationMaeLeaders:maeLeaders(candidateRows),holdoutMaeLeaders:maeLeaders(holdoutScores),
    preferredExcludingZero:preferred.candidate,validation:validationScores,holdout:holdoutScores,
    origins:{validation:audit(validationCohort),holdout:audit(holdoutCohort)}};
}
