import * as cephes from 'cephes';

await cephes.compiled;

const isMeasurement = value => Number.isFinite(value) && value >= 0;
const isProbability = value => Number.isFinite(value) && value > 0 && value < 1;
const medianOfSorted = sorted => {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : sorted[middle - 1] + (sorted[middle] - sorted[middle - 1]) / 2;
};

// FL-MM-APS1C-04, REF-STAT-001: sample statistics and Student-t CI/PI.
export function summarizeChangeover(values, { confidence, assumptionsVerified = false } = {}) {
  if (values.some(value => !isMeasurement(value))) return { state: 'invalid' };
  if (!values.length) return { state: 'unknown', n: 0 };
  const sorted = [...values].sort((left, right) => left - right);
  const median = medianOfSorted(sorted);
  const mad = medianOfSorted(sorted.map(value => Math.abs(value - median)).sort((left, right) => left - right));
  let mean = 0, sumSquares = 0;
  for (const [index, value] of values.entries()) {
    const delta = value - mean;
    mean += delta / (index + 1);
    sumSquares += delta * (value - mean);
  }
  const n = values.length;
  const variance = n > 1 ? sumSquares / (n - 1) : null;
  if (!Number.isFinite(mean) || (variance !== null && !Number.isFinite(variance))) return { state: 'invalid' };
  const sd = variance === null ? null : Math.sqrt(variance);
  const description = { state: 'learning', n, mean, variance, sd, median, mad, inference: null };
  if (!assumptionsVerified || !sd || !mad || !isProbability(confidence)) return description;
  const critical = -cephes.stdtri(n - 1, (1 - confidence) / 2);
  const se = sd / Math.sqrt(n);
  const halfWidth = critical * se;
  const predictionWidth = critical * sd * Math.sqrt(1 + 1 / n);
  const meanInterval = [mean - halfWidth, mean + halfWidth];
  const predictionInterval = [mean - predictionWidth, mean + predictionWidth];
  if (![...meanInterval,...predictionInterval].every(Number.isFinite)) return description;
  return {...description, inference: {confidence, critical, se, halfWidth, meanInterval, predictionInterval}};
}

// FL-MM-APS1C-05, REF-STAT-001 and REF-STAT-002. Inputs are effective,
// validated evidence revisions and an approved, frozen chronological evaluation.
export function qualifyChangeover({ observations, policy, review, asOf }) {
  if (!policy?.approved || !policy.epoch || !Number.isFinite(asOf)) return { state: 'learning', reason: 'policyRequired' };
  const { trainThrough, validateThrough, reviewDays, confidence, minTraining, minHoldout,
    absoluteError, relativeError, relativeFloor, maxMae, maxBaselineDeterioration, coverageRisk, minCoverage,
    maxAbsoluteBias } = policy;
  if (![trainThrough, validateThrough].every(Number.isFinite) || trainThrough >= validateThrough || validateThrough > asOf
    || !Number.isInteger(reviewDays) || reviewDays < 1 || !Number.isInteger(minTraining) || minTraining < 2
    || !Number.isInteger(minHoldout) || minHoldout < 1 || !isMeasurement(absoluteError) || absoluteError === 0
    || !isMeasurement(maxMae) || !isMeasurement(maxBaselineDeterioration) || !isProbability(confidence)
    || (relativeError != null && (!isProbability(relativeError) || !Number.isFinite(relativeFloor) || relativeFloor <= 0))
    || ((minCoverage != null || coverageRisk != null) && (!isProbability(minCoverage) || !isProbability(coverageRisk)))
    || (maxAbsoluteBias != null && !isMeasurement(maxAbsoluteBias))) {
    return { state: 'learning', reason: 'policyIncomplete' };
  }
  if (review?.invalidated || (review?.epoch && review.epoch !== policy.epoch))
    return { state: 'reassessment', reason: 'evidenceChanged' };
  const points = observations.filter(point => point.eligible && point.epoch === policy.epoch
    && Number.isFinite(point.observedAt) && point.observedAt <= validateThrough
    && Number.isFinite(point.recordedAt) && point.recordedAt <= validateThrough);
  if (!points.length) return { state: 'unknown', reason: 'noEvidence' };
  if (new Set(points.map(point => point.id)).size !== points.length
    || points.some(point => typeof point.id !== 'string' || !point.id || !point.block || !Number.isInteger(point.revision) || point.revision < 1
      || !isMeasurement(point.value) || point.recordedAt < point.observedAt))
    return { state: 'learning', reason: 'invalidEvidence' };
  points.sort((a,b) => a.observedAt - b.observedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const train = points.filter(point => point.observedAt <= trainThrough && point.recordedAt <= trainThrough);
  const hold = points.filter(point => point.observedAt > trainThrough);
  const blocks = new Set(train.map(point => point.block));
  const assumptionsVerified = review?.epoch === policy.epoch && review?.assumptionsVerified === true && review?.precisionVerified === true;
  const statistics = summarizeChangeover(train.map(point => point.value), { confidence, assumptionsVerified });
  const lastReviewed = Math.max(validateThrough, review?.reviewedAt ?? validateThrough);
  const nextReviewAt = lastReviewed + reviewDays * 86_400_000;
  const evidence = [...train, ...hold].map(({id,revision}) => ({id,revision}));
  const report = {state: 'learning', statistics, evidence, nextReviewAt, reviewDue: nextReviewAt <= asOf};
  if (!Number.isFinite(lastReviewed) || lastReviewed > asOf) return {...report, reason:'invalidReview'};
  if (review?.validUntil != null && (!Number.isFinite(review.validUntil) || review.validUntil <= asOf))
    return {...report, state:'reassessment', reason:'evidenceExpired'};
  if (train.length < minTraining || hold.length < minHoldout || !statistics.inference
    || hold.some(point => blocks.has(point.block) || !isMeasurement(point.baseline)
      || !Number.isFinite(point.baselineAsOf) || point.baselineAsOf > trainThrough))
    return {...report, reason:'inadequateIndependentEvidence'};
  const { halfWidth, predictionInterval } = statistics.inference;
  const useRelative = relativeError != null && Math.abs(statistics.mean) >= relativeFloor;
  if (useRelative ? halfWidth / Math.abs(statistics.mean) > relativeError : halfWidth > absoluteError)
    return {...report, reason:'precision'};
  const averageError = predict => hold.reduce((sum, point) => sum + Math.abs(point.value - predict(point)), 0) / hold.length;
  const mae = averageError(() => statistics.mean);
  const baselineMae = averageError(point => point.baseline);
  if (mae > maxMae || mae > baselineMae + maxBaselineDeterioration)
    return {...report, mae, baselineMae, reason:'predictionError'};
  if (maxAbsoluteBias != null) {
    const bias = hold.reduce((sum, point) => sum + statistics.mean - point.value, 0) / hold.length;
    if (Math.abs(bias) > maxAbsoluteBias) return {...report, mae, baselineMae, bias, reason:'predictionBias'};
    report.bias = bias;
  }
  const covered = hold.filter(point => point.value >= predictionInterval[0] && point.value <= predictionInterval[1]).length;
  const coverage = { covered, total:hold.length, lowerBound:null };
  if (minCoverage != null) {
    if (review?.holdoutTrialsIndependent !== true || new Set(hold.map(point => point.block)).size !== hold.length)
      return {...report, mae, baselineMae, coverage, reason:'coverageAssumptions'};
    coverage.lowerBound = covered ? cephes.incbi(covered, hold.length - covered + 1, coverageRisk) : 0;
    if (!Number.isFinite(coverage.lowerBound) || coverage.lowerBound < minCoverage)
      return {...report, mae, baselineMae, coverage, reason:'coverage'};
  }
  return {...report, state:'qualified', mae, baselineMae, coverage};
}
