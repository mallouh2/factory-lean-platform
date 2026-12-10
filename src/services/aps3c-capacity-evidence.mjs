import {fixed, freezeCapacityStudy} from './aps3c-capacity-contract.mjs';
import {evaluateCapacity} from './aps3c-occupancy.mjs';

const iso = value => new Date(value).toISOString();
const day = 86400000;
const exact = value => String(value).replace(/(\.[0-9]*[1-9])0+$|\.0+$/, '$1');

export function reviewCapacityEvidence({factory, warehouse, approved, movements = [], truncated, asOf, coverageThrough}) {
  const result = {state: 'unconfigured', opening: null, projection: null, knownBreach: null, missing: [], advisoryOnly: true};
  if (!approved || approved.state !== 'approved') return result;
  if (approved.factory_id !== factory || approved.warehouse_id !== warehouse) throw new RangeError('capacity evidence outside scope');

  const {scope, limits, conversions, opening} = approved.evidence;
  const cutoff = iso(asOf);
  const effective = iso(approved.effective_at);
  const published = iso(approved.recorded_at);
  if (effective > cutoff || published > cutoff) return result;
  result.state = 'incomplete';
  if (!opening) return {...result, missing: ['reconcile-opening']};
  const opened = iso(opening.at);
  if (opened < effective || opened > cutoff || Date.parse(cutoff) - Date.parse(opened) >= 45 * day) {
    return {...result, missing: ['refresh-opening']};
  }

  const zone = scope.kind === 'warehouse' ? warehouse : scope.name;
  const row = (id, fields) => ({id, factory, warehouse, ...fields});
  const load = (id, product, unit, packaging, source) => row(id, {product, unit, packaging, source});
  const loads = new Map(opening.loads.map(item => [item.id, load(item.id, item.product, item.unit, item.packaging, item.source)]));
  const bound = new Set();
  const events = [];
  const missing = new Set();
  if (!opening.complete) missing.add('reconcile-opening');
  if (truncated) missing.add('movement-scope-truncated');
  if (!coverageThrough || iso(coverageThrough) < cutoff) missing.add('reconcile-movement-coverage');
  for (const m of movements) {
    const movement = `${m.ledger}:${m.movement}`;
    if (bound.has(movement)) throw new RangeError('duplicate source movement');
    bound.add(movement);
    if (m.kind === 'opening_reference') continue;
    const candidates = limits.filter(limit => !limit.product || limit.product === m.item);
    const nativeRules = candidates.map(limit => {
      const matches = conversions.filter(rule => rule.constraint === limit.id && rule.product === m.item && rule.unit === m.unit && rule.nativeReceipt);
      return matches.length === 1 ? matches[0] : null;
    });
    const inferredGroup = !m.attribution && scope.kind === 'warehouse' && m.kind === 'receipt' && m.warehouse === warehouse &&
      nativeRules.length && nativeRules.every(rule => rule && !rule.unitsPerPackage && rule.packaging === nativeRules[0].packaging);
    const attribution = m.attribution ?? (inferredGroup ? {scope, group: movement, packaging: nativeRules[0].packaging,
      source: 'posted Warehouse receipt', at: m.posted_at} : null);
    const attributed = attribution && (m.attributed_warehouse === warehouse || inferredGroup) && attribution.scope?.kind === scope.kind &&
      (scope.kind === 'warehouse' || attribution.scope.name === scope.name);
    const postingTime = iso(m.posted_at);
    const availableAt = attributed ? iso(inferredGroup ? m.posted_at : m.attribution_at) : null;
    const at = attributed ? iso(attribution.at) : postingTime;
    if (postingTime > cutoff) continue;
    if (!attributed || availableAt > cutoff) {
      if (postingTime > opened) missing.add(m.kind === 'receipt' ? 'attribute-receipts' : 'attribute-departures');
      continue;
    }
    if (at <= opened) {
      if (postingTime > opened) missing.add('reconcile-late-posting');
      continue;
    }
    if (at > cutoff || !['receipt', 'departure'].includes(m.kind)) {
      missing.add('verify-physical-timing');
      continue;
    }
    const quantity = exact(m.quantity);
    try {
      if (fixed(quantity) === 0n) {
        missing.add('verify-movement-quantity');
        continue;
      }
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      missing.add('verify-movement-quantity');
      continue;
    }

    const prior = loads.get(attribution.group);
    if (prior && (prior.product !== m.item || prior.unit !== m.unit || prior.packaging !== attribution.packaging)) {
      missing.add('reconcile-packing-groups');
      continue;
    }
    loads.set(attribution.group, prior ?? load(attribution.group, m.item, m.unit, attribution.packaging, attribution.source));
    events.push(row(movement, {movement, load: attribution.group, zone, unit: m.unit, quantity,
      kind: m.kind === 'receipt' ? 'inbound' : 'outbound', classification: 'actual',
      timing: {earliest: at, latest: at}, after: [], source: attribution.source,
      revision: String(inferredGroup ? m.movement : m.attribution_revision), availableAt}));
  }

  const horizon = iso(Date.parse(cutoff) + 1);
  const interval = {zone, from: effective, until: iso(Date.parse(cutoff) + day), authority: 'authorized',
    revision: String(approved.revision), availableAt: published};
  const model = evaluateCapacity(freezeCapacityStudy({
    scope: {factory, warehouse, zone}, evidence: 'verified-physical', asOf: cutoff, until: horizon,
    opening: {at: opened, coverage: opening.complete ? 'complete' : 'incomplete', reference: opening.reference,
      positions: opening.loads.map(item => row(item.id, {zone, load: item.id, unit: item.unit, quantity: item.quantity,
        physicallyPresent: true, source: item.source, revision: String(approved.revision), availableAt: published}))},
    locations: [row(zone, {})], loads: [...loads.values()], movements: events,
    constraints: limits.map(limit => row(limit.id, {resource: zone, dimension: limit.dimension, unit: limit.unit,
      product: limit.product || undefined, mandatory: true})),
    limits: limits.map(limit => row(limit.id, {...interval, constraint: limit.id, value: limit.value, source: limit.source,
      precision: (limit.value.split('.')[1] ?? '').length, coverage: 'complete'})),
    conversions: conversions.map((rule, index) => row(String(index), {...interval, constraint: rule.constraint, product: rule.product,
      packaging: rule.packaging, source: rule.source, stockUnit: rule.unit, factor: rule.factor,
      unitsPerPackage: rule.unitsPerPackage, positionsPerPackage: rule.positionsPerPackage, stackingRule: rule.stackingRule,
      method: rule.unitsPerPackage ? 'packing' : 'linear'})),
  }));
  for (const reason of model.missing) missing.add(reason);
  const measurements = model.known.measurements;
  const openingMeasurements = measurements.every(m => !m.opening.subtotal) ?
    measurements.map(m => ({dimension: m.dimension, unit: m.unit, ...m.opening})) : null;
  const openingBreach = measurements.find(m => m.firstBreach?.at === opened);
  const available = !missing.size && model.conservative.complete;
  if (openingMeasurements && available) result.state = 'advisory-ready';
  return {...result, opening: openingMeasurements, projection: available ? model : null,
    knownBreach: openingBreach ? {dimension: openingBreach.dimension, unit: openingBreach.unit, ...openingBreach.firstBreach} : null,
    missing: [...missing]};
}
