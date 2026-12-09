import {defaultForecastHorizon} from './aps3b-forecast-models.mjs';

export const diagnosticIntervalLevels = Object.freeze([0.8, 0.95]);
export const average = values => values.length ? total(values) / values.length : null;
export const quantity = value => Number.isFinite(value) && value >= 0;
export function total(values) {
  const sum = values.reduce((a,b) => a+b, 0);
  if (!Number.isFinite(sum)) throw new RangeError('Nonfinite evaluation total');
  return sum;
}

// The caller supplies authorized, known-at versions of end-to-end replenishment
// evidence. Production run duration and customer requested dates are unrelated.
export function resolveProtectionHorizon(revisions, origin, scope, mode, includeReview = false) {
  const at = Date.parse(origin);
  if (!Number.isFinite(at) || !['manufacturing','procurement'].includes(mode))
    throw new TypeError('Invalid replenishment origin or mode');
  const unresolved = reason => ({state:'unresolved',reason,forecastHorizon:defaultForecastHorizon});
  const components = [];
  for (const kind of [mode,...(includeReview ? ['review'] : [])]) {
    const applicable = revisions.filter(row => row.factory === scope.factory && row.product === scope.product &&
      row.kind === kind && row.basis === 'calendar' && Date.parse(row.availableAt) <= at && Date.parse(row.effectiveAt) <= at)
      .sort((a,b) => Date.parse(b.effectiveAt)-Date.parse(a.effectiveAt)||Date.parse(b.availableAt)-Date.parse(a.availableAt));
    const [revision, second] = applicable;
    if (!revision || !revision.source || !revision.revision || revision.withdrawn ||
        !['authorized','synthetic'].includes(revision.authority))
      return unresolved(kind === 'review' ? 'reviewPeriodUnknown' : 'replenishmentDurationUnknown');
    if (second && Date.parse(revision.effectiveAt) === Date.parse(second.effectiveAt) &&
        Date.parse(revision.availableAt) === Date.parse(second.availableAt))
      return unresolved('ambiguousReplenishmentRevision');
    if (!Number.isSafeInteger(revision.duration) || revision.duration <= 0 || !['day','week'].includes(revision.unit))
      return unresolved('unsupportedDurationUnit');
    components.push(revision);
  }
  const days = total(components.map(row => row.duration * (row.unit === 'week' ? 7 : 1)));
  if (days % 7) return unresolved('partialWeekNotObservable');
  if (days / 7 > defaultForecastHorizon) return unresolved('outsideExperimentalHorizon');
  return {state:'resolved',mode,includeReview,weeks:days/7,forecastHorizon:defaultForecastHorizon,components};
}

export function cumulativeScores(errors) {
  const mse = average(errors.map(value => value ** 2));
  return {count:errors.length,bias:average(errors),mae:average(errors.map(Math.abs)),
    mse,rmse:mse === null ? null : Math.sqrt(mse),
    overforecast:total(errors.map(value => Math.max(value,0))),
    underforecast:total(errors.map(value => Math.max(-value,0)))};
}

export function relativeCumulativeSkill(candidate, baseline) {
  if (baseline.count !== candidate.count) throw new TypeError('Unmatched cumulative samples');
  return baseline.mse > 0 ? 1 - candidate.mse / baseline.mse : null;
}

// Residual = actual − forecast. Refuse unsupported finite-sample tails instead
// of substituting observed extrema or claiming exchangeability.
export function empiricalResidualBand(errors, level) {
  if (!Number.isFinite(level) || level <= 0 || level >= 1 ||
      !errors.every(Number.isFinite)) throw new RangeError('Invalid calibration input');
  const count = errors.length;
  const tail = (1-level)/2;
  const lower = Math.floor((count+1)*tail + 1e-12);
  const upper = Math.ceil((count+1)*(1-tail) - 1e-12);
  if (lower < 1 || upper > count)
    return {state:'unavailable',reason:'unsupportedEmpiricalTail',level,count};
  const sorted = [...errors].sort((a,b)=>a-b);
  return {state:'available',level,count,lowerResidual:sorted[lower-1],upperResidual:sorted[upper-1]};
}

export function predictiveBounds(point, band) {
  if (band.state !== 'available') return null;
  if (!quantity(point) || !Number.isFinite(band.lowerResidual) ||
      !Number.isFinite(band.upperResidual) || band.lowerResidual > band.upperResidual)
    throw new RangeError('Invalid residual band');
  const lower = Math.max(0,total([point,band.lowerResidual]));
  const upper = Math.max(0,total([point,band.upperResidual]));
  return {lower,upper};
}

export function intervalScore(actual, lower, upper, alpha) {
  if (![actual,lower,upper].every(quantity) || lower > upper || !Number.isFinite(alpha) || alpha <= 0 || alpha >= 1)
    throw new RangeError('Invalid prediction interval');
  const miss = Math.max(lower - actual, actual - upper, 0);
  return total([upper-lower, 2/alpha * miss]);
}

export function scorePredictionIntervals(rows, level) {
  const alpha = 1-level;
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) throw new RangeError('Invalid interval level');
  const scores = rows.map(({actual,lower,upper})=>intervalScore(actual,lower,upper,alpha));
  const lowerMisses = rows.filter(row=>row.actual < row.lower).length;
  const upperMisses = rows.filter(row=>row.actual > row.upper).length;
  const pinball = (e,p) => e >= 0 ? p*e : (p-1)*e;
  return {level,count:rows.length,coverage:rows.length ? 1-(lowerMisses+upperMisses)/rows.length : null,
    lowerMisses,upperMisses,width:average(rows.map(row=>row.upper-row.lower)),winkler:average(scores),
    lowerQuantileLoss:average(rows.map(row=>pinball(row.actual-row.lower,alpha/2))),
    upperQuantileLoss:average(rows.map(row=>pinball(row.actual-row.upper,1-alpha/2)))};
}
