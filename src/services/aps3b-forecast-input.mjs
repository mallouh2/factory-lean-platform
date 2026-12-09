import {createHash} from 'node:crypto';
import {historyDate, historyUuid} from './aps3b-native.mjs';
import {describeDemand, describeRecordedDemand} from './aps3b-descriptive.mjs';
import {readDemandEvidence, readNativeDemandCoverage} from './aps3b-analysis-evidence.mjs';

export const forecastInputVersion = 'weekly-as-of-v1';
export const forecastTargets = ['gross-bookings','net-demand','delivery-requirements'];
const dayMs = 86400000;
export const offsetWeeks = (date, weeks) => new Date(Date.parse(date) + weeks * 7 * dayMs).toISOString().slice(0, 10);
export function weekStart(date) {
  if (!historyDate(date)) throw new RangeError('Invalid factory date');
  const value = new Date(date);
  value.setUTCDate(value.getUTCDate() - (value.getUTCDay() + 6) % 7);
  return value.toISOString().slice(0, 10);
}
const dateInZone = (at, zone) => new Intl.DateTimeFormat('sv-SE', {
  timeZone:zone, year:'numeric', month:'2-digit', day:'2-digit',
}).format(new Date(at));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const statesWithoutQuantity = ['missing','censored','unknown','unfulfilled'];

// The caller owns the canonical guarded, permission-scoped repeatable-read
// connection. Every cutoff is replayed through the existing Phase 3B.2 readers.
export async function readForecastInputs(query, request, targets = forecastTargets) {
  const {source, namespace, unit} = request;
  if (!['native','imported'].includes(source) || source === 'imported' && !namespace)
    throw new TypeError('Use one native or named imported evidence population');
  const scope = {factory:request.factory, product:request.product, origin:request.origin, source, namespace};
  const evidence = await readDemandEvidence(query, scope);
  const coverage = evidence.status === 'complete' && source === 'native' ?
    await readNativeDemandCoverage(query, scope) : null;
  return Object.fromEntries(targets.map(target => [target, buildForecastInput(evidence, coverage, {unit, target})]));
}

export function buildForecastInput(evidence, coverage, {unit, target}) {
  const {scope, snapshot} = evidence;
  if (evidence.status !== 'complete' || coverage?.status === 'incomplete')
    return {state:'incomplete', reason:coverage?.reason ?? evidence.reason};
  if (!forecastTargets.includes(target) || typeof unit !== 'string' || !unit ||
      !historyUuid.test(scope.factory) || !historyUuid.test(scope.product) ||
      !['native','imported'].includes(scope.source) || scope.source === 'imported' && !scope.namespace)
    throw new TypeError('Invalid forecast input scope');
  const cutoff = Date.parse(snapshot.asOf);
  if (!Number.isFinite(cutoff) || scope.origin && Date.parse(scope.origin) !== cutoff)
    return {state:'incomplete', reason:'cutoffUnavailable'};
  const localDate = dateInZone(cutoff, snapshot.zone);
  const currentWeek = weekStart(localDate);
  const spec = {factory:scope.factory, product:scope.product, unit, target, zone:snapshot.zone,
    source:scope.source, namespace:scope.namespace ?? null};
  const unavailable = reason => ({state:'insufficient', reason, ...spec});
  const knownAt = value => value != null && Number.isFinite(Date.parse(value)) && Date.parse(value) <= cutoff;
  const pending = new Set();
  let description, values, deliveries = null, lineage;

  if (scope.source === 'native') {
    if (!historyDate(coverage?.eligibleFrom) || coverage.eligibleFrom > localDate)
      return unavailable('productCoverageNotEligibleAtCutoff');
    if (evidence.native.some(row => row.product !== scope.product || !knownAt(row.recordedAt) ||
        row.confirmedAt && !knownAt(row.confirmedAt) ||
        [...(row.revisions ?? []), ...(row.shipments ?? [])].some(event => !knownAt(event.knownAt))) ||
        coverage.events.some(event => !knownAt(event.recordedAt)))
      return {state:'incomplete', reason:'nativeEvidenceAfterCutoffOrOutsideScope'};

    const recorded = describeRecordedDemand(evidence, unit, coverage);
    if (recorded.state === 'incomplete' || recorded.unitMismatch || coverage.unwitnessed ||
        target === 'net-demand' && recorded.revisions?.unresolved)
      return {state:'incomplete', reason:recorded.reason ?? 'unresolvedNativeEvidence'};
    if (target === 'delivery-requirements') {
      const rows = evidence.native.filter(row => row.confirmedAt && !row.cancelled)
        .map(row => ({...row, demand:row.ordered}));
      description = describeDemand({...evidence, imported:[], native:rows}, unit, coverage);
      const requirements = recorded.delivery;
      deliveries = {
        historical:requirements.dated.filter(([date]) => date < currentWeek),
        currentWeek:requirements.dated.filter(([date]) => date >= currentWeek && date < offsetWeeks(currentWeek, 1)),
        confirmedFuture:requirements.dated.filter(([date]) => date >= offsetWeeks(currentWeek, 1)),
        undated:requirements.undated, undatedCount:requirements.undatedCount,
        unresolved:requirements.unresolved, futureUnknown:null,
      };
      if (requirements.undatedCount || requirements.unresolved)
        return {...unavailable('unresolvedDeliveryDates'), deliveries};
    } else {
      description = recorded;
      if (target === 'net-demand') values = new Map(recorded.revisions.net);
    }
    // A draft already registered at this origin can be confirmed later and
    // change an earlier week. Do not certify that week as a zero or a total.
    for (const row of evidence.native) {
      const date = target === 'delivery-requirements' ? row.due : row.booked;
      if (!row.confirmedAt && !row.cancelled) {
        if (target === 'delivery-requirements' && !historyDate(date)) return unavailable('unresolvedDeliveryDates');
        if (historyDate(date)) pending.add(weekStart(date));
      }
    }
    lineage = {digest:evidence.revision, coverage:coverage.events, eligibleFrom:coverage.eligibleFrom};
  } else {
    if (target === 'net-demand') return unavailable('importedNetRevisionContractRequired');
    const basis = target === 'gross-bookings' ? 'registration' : 'delivery';
    if (evidence.imported.some(row => row.source !== scope.namespace || row.product !== scope.product ||
        !knownAt(row.availableAt) || (row.revisions ?? []).some(revision => !knownAt(revision.availableAt))))
      return {state:'incomplete', reason:'importEvidenceAfterCutoffOrOutsideScope'};
    // Period totals retain their native grain. Monthly and event imports do not
    // certify a full week. Shipment and restatement states cannot proxy demand.
    const compatible = evidence.imported.filter(row => row.dateBasis === basis && ['day','week'].includes(row.grain) &&
      row.unit === unit && historyDate(row.date) && historyDate(row.end) &&
      row.end > row.date && row.end <= localDate && historyDate(row.coverageStart) && historyDate(row.coverageEnd) &&
      row.coverageStart <= row.date && Date.parse(row.coverageEnd) + dayMs >= Date.parse(row.end) &&
      (row.grain === 'day' ? Date.parse(row.end) - Date.parse(row.date) === dayMs
        : weekStart(row.date) === row.date && offsetWeeks(row.date, 1) === row.end));
    // A competing state, unsupported row or overlapping period is kept as a
    // blocker. Dropping it could let a separate complete row mask uncertainty.
    const accepted = new Set(compatible);
    for (const row of evidence.imported.filter(row => row.dateBasis === basis)) {
      if (['amended','cancelled','fulfilled','exceptional',...statesWithoutQuantity].includes(row.state) ||
          !accepted.has(row)) {
        if (!historyDate(row.date) || !historyDate(row.end) ||
            Date.parse(row.end) - Date.parse(row.date) > 31 * dayMs || row.end <= row.date)
          return unavailable('unresolvedImportPeriod');
        for (let week = weekStart(row.date); week < row.end && week < currentWeek; week = offsetWeeks(week, 1))
          pending.add(week);
      }
    }
    const occupied = new Set();
    for (const row of compatible) {
      for (let day = Date.parse(row.date); day < Date.parse(row.end); day += dayMs) {
        if (occupied.has(day)) pending.add(weekStart(new Date(day).toISOString().slice(0, 10)));
        occupied.add(day);
      }
    }
    description = describeDemand({...evidence, native:[], imported:compatible.filter(row =>
      !['amended','cancelled','fulfilled'].includes(row.state))}, unit);
    lineage = {digest:evidence.revision, records:compatible.map(row => ({
      record:row.record, revision:row.revision, batchId:row.batchId, availableAt:row.availableAt,
    }))};
  }
  if (description.state === 'incomplete') return unavailable(description.reason ?? 'unresolvedForecastEvidence');
  const buckets = description.buckets.map(bucket => {
    const verified = bucket.verified && !pending.has(bucket.start) && !bucket.flags.includes('exceptional');
    const observed = values ? values.get(bucket.start) ?? (verified ? '0' : null) : bucket.observed;
    return {...bucket, end:offsetWeeks(bucket.start, 1), observed, verified,
      flags:pending.has(bucket.start) ? [...bucket.flags,'unresolved'] : bucket.flags};
  });
  const payload = {version:forecastInputVersion, ...spec, asOf:new Date(cutoff).toISOString(),
    currentWeek, buckets, lineage, deliveries};
  return {state:'complete', ...payload, snapshotId:hash(payload)};
}
