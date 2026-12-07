// Independent synthetic arithmetic. This file imports no Factory Lean code or data.
import assert from 'node:assert/strict';

const total = values => values.reduce((sum, value) => sum + value, 0);
const mean = values => total(values) / values.length;
const meanError = (actual, predicted, loss) =>
  mean(actual.map((value, index) => loss(predicted[index] - value)));
const mae = (actual, predicted) => meanError(actual, predicted, Math.abs);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≠ ${expected}`);
const results = [];
function verify(id, name, calculate) {
  results.push({id, name, ...calculate()});
}

verify('B01', 'Stable level', () => {
  const training = [10, 10, 10, 10];
  const test = [10, 10];
  const naive = training.at(-1);
  const moving = mean(training.slice(-2));
  const ses = training.slice(1).reduce((level, y) => 0.3 * y + 0.7 * level, training[0]);
  assert.deepEqual([naive, moving, ses], [10, 10, 10]);
  assert.equal(mae(test, [ses, ses]), 0);
  const trainingScale = mean(training.slice(1).map((value, i) => Math.abs(value - training[i])));
  assert.equal(trainingScale, 0);
  return {naive, moving, ses, mae: 0, mase: null};
});

verify('B02', 'Trend and multi-step comparison', () => {
  const training = [4, 7, 10, 13];
  const actual = [16, 19];
  const level = training.at(-1);
  const change = training.at(-1) - training.at(-2);
  const holtLimit = [level + change, level + 2 * change]; // α=β=1 on this exact linear fixture.
  assert.deepEqual(holtLimit, actual);
  assert.equal(mae(actual, [level, level]), 4.5);
  return {holtLimit, naiveMae: 4.5, trendMae: 0};
});

verify('B03', 'Repeated seasonal shape', () => {
  const training = [4, 8, 12, 16, 5, 9, 13, 17];
  const actual = [6, 10, 14, 18];
  const seasonal = training.slice(-4);
  assert.equal(mae(actual, seasonal), 1);
  assert.equal(mae(actual, actual.map(() => training.at(-1))), 5.5);
  return {seasonalMae: 1, naiveMae: 5.5};
});

verify('B04', 'Intermittent size, gap and methods', () => {
  const data = [0, 8, 0, 0, 12, 0, 0, 10];
  const positive = data.filter(value => value > 0);
  const sizeMean = mean(positive);
  const sizeVariance = total(positive.map(v => (v - sizeMean) ** 2)) / (positive.length - 1);
  const adi = data.length / positive.length;
  const cv2 = sizeVariance / sizeMean ** 2;
  near(adi, 8 / 3);
  near(cv2, 0.04);
  let size = 8;
  let interval = 2;
  let probability = 0.5;
  let gap = 0;
  for (const y of data.slice(2)) {
    gap++;
    probability = (probability + Number(y > 0)) / 2;
    if (y > 0) {
      size = (size + y) / 2;
      interval = (interval + gap) / 2;
      gap = 0;
    }
  }
  const croston = size / interval;
  const sba = (1 - 0.5 / 2) * croston;
  const tsb = probability * size;
  near(croston, 40 / 11);
  near(sba, 30 / 11);
  near(tsb, 5.703125);
  return {adi, cv2, croston, sba, tsb};
});

verify('B05', 'Verified zeros and unavailable buckets', () => {
  const series = [0, 0, null, 0, 0, 0, 0];
  let occurrence = 0.5;
  for (const y of series) if (y === 0) occurrence *= (1 - 0.5);
  assert.equal(occurrence * 10, 5 / 64);
  assert.notEqual(occurrence * 10, 5 / 128);
  return {verifiedZeros: 6, missing: 1, conditionalTsb: 5 / 64, qualification: 'withheld on the incomplete span'};
});

verify('B06', 'Insufficient local history', () => {
  const exposure = [null, 90, null];
  const observed = exposure.filter(value => value !== null);
  assert.deepEqual(observed, [90]);
  return {observedBookings: observed.length, observedZeros: 0, evaluableHoldouts: 0, forecast: null};
});

verify('B07', 'New product analogue', () => {
  const eligibleAnalogue = {unit: 'piece', approved: true, history: [40, 30, 50], scale: 0.5};
  const scenario = (source, unit) => source.approved && source.unit === unit
    ? source.history.map(value => source.scale * value) : null;
  assert.deepEqual(scenario(eligibleAnalogue, 'piece'), [20, 15, 25]);
  assert.equal(scenario(eligibleAnalogue, 'meter'), null);
  assert.equal(scenario({...eligibleAnalogue, approved: false}, 'piece'), null);
  return {approvedScenario: [20, 15, 25], unapproved: null, mismatchedUnit: null};
});

verify('B08', 'Stockout-constrained shipment', () => {
  const evidence = {confirmed: 15, shipped: 8, availabilityLimited: true};
  const unfulfilled = evidence.confirmed - evidence.shipped;
  assert.equal(unfulfilled, 7);
  assert.ok(evidence.availabilityLimited && evidence.shipped < evidence.confirmed);
  return {confirmedDemand: 15, shipment: 8, confirmedUnfulfilled: unfulfilled, totalUnconstrainedDemand: null};
});

verify('B09', 'Consumption and two layers of supply', () => {
  const gross = 100;
  const shippedRepresented = 15;
  const openRepresented = 45;
  const openExceptional = 10;
  const consumed = Math.min(gross, shippedRepresented + openRepresented);
  const residual = gross - consumed;
  const open = openRepresented + openExceptional;
  assert.deepEqual([consumed, residual, open, open + residual], [60, 40, 55, 95]);
  const phase3a = {stock: 20, incoming: 25, uncovered: 6, unverified: 4};
  assert.equal(total(Object.values(phase3a)), open);
  const freeDatedStock = 25 - phase3a.stock;
  const freeDatedIncoming = 30 - phase3a.incoming;
  const potentialResidual = residual - freeDatedStock - freeDatedIncoming;
  assert.equal(potentialResidual, 30);
  assert.equal(phase3a.stock + freeDatedStock, 25);
  assert.equal(phase3a.incoming + freeDatedIncoming, 30);
  return {consumed, residual, open, totalOpenDemand: 95, potentialResidual, confirmedUnverified: 4, exactNet: null};
});

verify('B10', 'Bucket boundary and conditional spill', () => {
  const forecast = [100, 90];
  const represented = [120, 40];
  const sameMatch = forecast.map((value, index) => Math.min(value, represented[index]));
  const sameResidual = forecast.map((value, index) => value - sameMatch[index]);
  const spill = Math.min(represented[0] - sameMatch[0], sameResidual[1]);
  assert.deepEqual(sameResidual, [0, 50]);
  assert.equal(spill, 20);
  assert.equal(total(sameMatch) + spill, total(represented));
  assert.equal(total(sameMatch) + spill + sameResidual[1] - spill, total(forecast));
  const unknownElapsedCoverage = null;
  assert.equal(unknownElapsedCoverage, null);
  return {sameResidual, sameTotal: 210, futureForwardResidual: [0, 30], futureForwardTotal: 190,
    partialBucketResidual: unknownElapsedCoverage};
});

verify('B11', 'Accuracy, interval and service measures', () => {
  const actual = [0, 10, 0, 10];
  const predicted = [2, 6, 1, 8];
  const training = [0, 4, 0, 8];
  const intervals = [[0, 4], [4, 8], [0, 4], [4, 12]];
  const absolute = mae(actual, predicted);
  const naiveScale = mean(training.slice(1).map((value, i) => Math.abs(value - training[i])));
  const bias = meanError(actual, predicted, value => value);
  const hits = actual.filter((value, i) => value >= intervals[i][0] && value <= intervals[i][1]).length;
  const width = mean(intervals.map(([lower, upper]) => upper - lower));
  const fill = total(actual.map((value, i) => Math.min(value, predicted[i]))) / total(actual);
  const zeroActual = [0, 0];
  near(absolute, 2.25);
  near(absolute / naiveScale, 27 / 64);
  near(absolute * actual.length / total(actual), 0.45);
  near(bias, -0.75);
  near(hits / actual.length, 0.75);
  near(width, 5);
  near(fill, 0.7);
  assert.equal(total(zeroActual), 0);
  return {mae: absolute, mase: 27 / 64, wape: 0.45, zeroWape: null, bias, hits, width, fill};
});

verify('B12', 'Exceptional demand and correction lineage', () => {
  const observed = [10, 10, 40, 10];
  const receipt = {bucket: 2, quantity: 30, knownAt: 5, approved: true};
  const routine = origin => observed.map((value, bucket) =>
    bucket === receipt.bucket && receipt.approved && receipt.knownAt <= origin
      ? value - receipt.quantity : value);
  assert.equal(mean(routine(4)), 17.5);
  assert.equal(mean(routine(5)), 10);
  assert.equal(total(routine(5)) + 30, total(observed));
  return {original: total(observed), approvedRoutine: total(routine(5)), separatelyRetainedException: 30};
});

verify('B13', 'Rolling origins and late visibility', () => {
  const events = [{effective: 1, recorded: 1, quantity: 10}, {effective: 1, recorded: 4, quantity: 18}];
  const asOf = origin => events.filter(event => event.effective <= origin && event.recorded <= origin).at(-1).quantity;
  assert.deepEqual([asOf(3), asOf(4)], [10, 18]);
  const actual = [10, 12, 14, 16];
  const origins = [2, 3]; // At each origin the next observation is still hidden.
  const predictions = origins.map(origin => actual.slice(0, origin).at(-1));
  const outcomes = origins.map(origin => actual[origin]);
  assert.deepEqual(predictions, [12, 14]);
  assert.equal(mae(outcomes, predictions), 2);
  return {earlyRevision: 10, lateRevision: 18, predictions, outcomes, rollingMae: 2};
});

verify('B14', 'Illustrative calibration evidence', () => {
  const exactLowerAllHits = n => 0.05 ** (1 / n);
  assert.ok(exactLowerAllHits(13) < 0.8);
  assert.ok(exactLowerAllHits(14) > 0.8);
  return {minimumIndependentAllHitIllustration: 14, lowerBoundAt14: exactLowerAllHits(14)};
});

verify('B15', 'Amended, fulfilled and canceled demand', () => {
  const original = 100, amended = 80, dispatch = [10, 20];
  const shipped = total(dispatch);
  const remaining = amended - shipped;
  assert.deepEqual([amended, remaining, shipped], [80, 50, 30]);
  const afterCancellation = shipped;
  assert.equal(afterCancellation, 30);
  assert.equal(afterCancellation + remaining, amended);
  return {original, amended, shipped, remaining, afterCancellation};
});

verify('B16', 'Native precedence and repeated import identity', () => {
  const observations = [
    {key: 'native-A', overlap: false, quantity: 30},
    {key: 'archive:A:1', overlap: true, quantity: 30},
    {key: 'archive:B:1', overlap: false, quantity: 20},
    {key: 'archive:B:1', overlap: false, quantity: 20},
  ];
  const accepted = new Map(observations.filter(row => !row.overlap).map(row => [row.key, row.quantity]));
  assert.equal(total([...accepted.values()]), 50);
  return {rawRows: observations.length, uniqueRetained: accepted.size, demand: 50};
});

verify('B17', 'As-of approval and withdrawal of a correction', () => {
  const versions = [{revision: 1, published: 2, quantity: 100},
    {revision: 2, published: 4, withdrawn: 6, quantity: 80}];
  const read = origin => {
    const latest = versions.filter(row => row.published <= origin).at(-1);
    return latest && (!latest.withdrawn || latest.withdrawn > origin) ? latest.quantity : null;
  };
  const outcomes = [1, 3, 5, 7].map(read);
  assert.deepEqual(outcomes, [null, 100, 80, null]);
  return {outcomes};
});

verify('B18', 'Exact cut conversion and unavailable observations', () => {
  const cut = 6n;
  assert.equal(18n % cut, 0n);
  assert.equal(18n / cut, 3n);
  assert.notEqual(19n % cut, 0n);
  const rows = [{grain: 'month', state: 'positive', quantity: 120},
    {grain: 'week', state: 'zero', quantity: 0}, {grain: 'week', state: 'missing', quantity: null},
    {grain: 'week', state: 'censored', quantity: 15}];
  const weekly = rows.filter(row => row.grain === 'week');
  assert.deepEqual(weekly.map(row => row.state === 'censored' ? null : row.quantity), [0, null, null]);
  return {cutPieces: 3, monthlyQuantity: 120, verifiedWeeklyDemand: 0};
});

console.table(results.map(({id, name}) => ({id, name, result: 'PASS'})));
console.log(JSON.stringify(results, null, 2));
