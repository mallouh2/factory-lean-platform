export const defaultForecastHorizon = 12;

// Small, predeclared experimental grid. These are candidates, not fitted policy.
export const forecastCandidates = Object.freeze([
  {model:'mean'}, {model:'naive'}, {model:'zero'},
  ...[2, 4, 8].map(window => ({model:'moving-average', window})),
  ...[0.1, 0.3, 0.6].flatMap(alpha => [
    {model:'ses', alpha}, {model:'croston', alpha}, {model:'sba', alpha},
    ...[0.1, 0.3].map(beta => ({model:'tsb', alpha, beta})),
  ]),
].map(Object.freeze));

const mean = values => values.reduce((total, x, i) => total + (x - total) / (i + 1), 0);
const smooth = (previous, current, weight) => (1 - weight) * previous + weight * current;
const validWeight = value => Number.isFinite(value) && value > 0 && value <= 1;
const validQuantity = value => Number.isFinite(value) && value >= 0;

export function fitDemandForecast(values, candidate, horizon = defaultForecastHorizon) {
  if (!Array.isArray(values) || values.some(value => !validQuantity(value)))
    throw new TypeError('Training requires contiguous nonnegative finite weekly quantities');
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 52)
    throw new RangeError('Invalid experimental horizon');
  const {model, alpha, beta, window} = candidate;
  if (!['mean','naive','zero','moving-average','ses','croston','sba','tsb'].includes(model))
    throw new TypeError('Unknown forecast model');
  if (['ses','croston','sba','tsb'].includes(model) && !validWeight(alpha) ||
      model === 'tsb' && !validWeight(beta) ||
      model === 'moving-average' && (!Number.isInteger(window) || window < 2))
    throw new RangeError('Invalid forecast parameters');
  if (!values.length) return null;

  let level;
  switch (model) {
    case 'mean': level = mean(values); break;
    case 'naive': level = values.at(-1); break;
    case 'zero': level = 0; break;
    case 'moving-average':
      if (values.length < window) return null;
      level = mean(values.slice(-window));
      break;
    case 'ses':
      if (values.length < 2) return null;
      level = values.slice(1).reduce((estimate, value) => smooth(estimate, value, alpha), values[0]);
      break;
    default: {
      const first = values.findIndex(value => value > 0);
      if (first < 0 || !values.slice(first + 1).some(value => value > 0)) return null;
      let size = values[first], interval = first + 1, previous = first;
      let probability = 1 / interval;
      for (let i = first + 1; i < values.length; i++) {
        const occurred = values[i] > 0;
        if (model === 'tsb') probability = smooth(probability, Number(occurred), beta);
        if (occurred) {
          size = smooth(size, values[i], alpha);
          interval = smooth(interval, i - previous, alpha);
          previous = i;
        }
      }
      level = model === 'tsb' ? probability * size :
        (model === 'sba' ? 1 - alpha / 2 : 1) * (size / interval);
    }
  }
  if (!validQuantity(level)) throw new RangeError('Forecast numerical failure');
  // Multi-step conditional means are flat. TSB decays on newly observed zeros,
  // not on future periods for which occurrence is still unknown.
  return Array(horizon).fill(level);
}
