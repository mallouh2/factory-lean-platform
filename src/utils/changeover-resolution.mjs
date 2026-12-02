import { decimalCompare, decimalMultiply, decimalSubtract } from './quality-quantities.mjs';

const known = value => typeof value === 'string' && value.length > 0 || typeof value === 'number' && Number.isFinite(value);
const finiteNonnegative = value => Number.isFinite(value) && value >= 0;
const owns = (o, k) => Object.hasOwn(o,k);
const same = (a,b) => a.length === b.length && a.every((value,index) => value === b[index]);
const decimalAdd = (a,b) => decimalSubtract(a,decimalMultiply(b,'-1'));

export function validChangeoverPredicate(predicate) {
  if (Array.isArray(predicate)) return predicate.length > 0 && predicate.every(known);
  return predicate && Number.isFinite(predicate.min) && Number.isFinite(predicate.max) && predicate.min <= predicate.max;
}
const matches = (predicate, value) => Array.isArray(predicate)
  ? predicate.includes(value) : typeof value === 'number' && value >= predicate.min && value <= predicate.max;
function subset(left, right) {
  if (Array.isArray(left)) return left.every(value => matches(right,value));
  if (Array.isArray(right)) return left.min === left.max && right.includes(left.min);
  return left.min >= right.min && left.max <= right.max;
}
function scopeSubset(left, right) {
  return Object.keys(right).every(key => owns(left,key) && subset(left[key],right[key]));
}
function stricter(left,right) {
  return scopeSubset(left.scope,right.scope) && !scopeSubset(right.scope,left.scope);
}
function activityResult(value, state, remaining, ruleIds = []) {
  return { value, state, remaining, ruleIds };
}

// FL-MM-APS1C-01. REF-OR-001/002 and REF-IND-001/002 inform directed, sparse transitions.
export function resolveChangeover({ compatible, mandatoryVerified, before, after, context = {}, characteristics,
  obligations = {}, mandatory = [], rules, metric, at }) {
  if (!['time','scrap'].includes(metric) || !Number.isFinite(at) || compatible !== true || mandatoryVerified !== true)
    return activityResult(null,'blocked',[]);
  const keys = [...new Set(characteristics)];
  const unresolved = keys.filter(key => !owns(before,key) || !owns(after,key) || !known(before[key]) || !known(after[key]));
  if (unresolved.length) return activityResult(null,'unknown',unresolved);
  const changed = keys.filter(key => before[key] !== after[key]);
  const unmapped = changed.filter(key => !owns(obligations,key) || !Array.isArray(obligations[key]));
  if (unmapped.length) return activityResult(null,'unknown',unmapped);
  const required = [...new Set([...mandatory,...changed.flatMap(key => obligations[key])])].sort();
  const scope = Object.fromEntries([
    ...Object.entries(before).map(([key,value]) => ['before.'+key,value]),
    ...Object.entries(after).map(([key,value]) => ['after.'+key,value]),
    ...Object.entries(context).map(([key,value]) => ['context.'+key,value]),
  ]);
  const eligible = rules.filter(rule => rule.metric === metric && rule.approved === true
    && Number.isFinite(rule.from) && rule.from <= at && (rule.until == null || Number.isFinite(rule.until) && at < rule.until));
  if (eligible.some(rule => !rule.id || !rule.scope || !Array.isArray(rule.covers)
      || Object.values(rule.scope).some(predicate => !validChangeoverPredicate(predicate))))
    return activityResult(null,'invalid',required);
  const candidate = eligible.filter(rule => rule.covers.every(key => required.includes(key)) && !Object.entries(rule.scope)
    .some(([key,predicate]) => owns(scope,key) && known(scope[key]) && !matches(predicate,scope[key])));
  if (candidate.some(rule => Object.keys(rule.scope).some(key => !owns(scope,key) || !known(scope[key]))))
    return activityResult(null,'unknown',required);
  const groups = new Map();
  for (const rule of candidate) {
    const covers = [...new Set(rule.covers)].sort();
    const id = JSON.stringify(covers);
    if (!covers.length && required.length) continue;
    groups.set(id,[...(groups.get(id) ?? []),{...rule,covers}]);
  }
  const winners = new Map();
  for (const [coverage, alternatives] of groups) {
    const maximal = alternatives.filter(rule => !alternatives.some(other => stricter(other,rule)));
    const evaluated = maximal.map(rule => metric==='time' && rule.method==='parallel'
      ? {...rule,value:rule.schedule ? plannedParallelChangeover(rule.schedule) : null} : rule);
    const first = evaluated[0];
    const valid = metric === 'time' ? Number.isSafeInteger(first.value) && first.value >= 0
      : typeof first.value === 'string' && decimalCompare(first.value,'0') >= 0 && decimalCompare(first.value,'0') !== null;
    const equal = rule => (metric === 'time' ? rule.value === first.value : decimalCompare(rule.value,first.value) === 0)
      && (rule.method ?? null) === (first.method ?? null)
      && same(rule.uncertainty ?? [],first.uncertainty ?? []);
    winners.set(coverage,{...first, valid, conflict:!evaluated.every(equal), ids:maximal.map(rule=>rule.id).sort()});
  }
  const combined = [...winners.values()].filter(rule => rule.covers.length > 1);
  const clashes = combined.filter(rule => combined.some(other => other !== rule && other.covers.some(key => rule.covers.includes(key))));
  if (clashes.length) return activityResult(null,'conflict',required,clashes.flatMap(rule => rule.ids).sort());
  const remaining = required.filter(key => !combined.some(rule => rule.covers.includes(key)));
  const components = remaining.map(key => winners.get(JSON.stringify([key])));
  const active = required.length ? [...combined,...components.filter(Boolean)] : [...winners.values()];
  const ids = active.flatMap(rule => rule.ids).sort();
  if (active.some(rule => rule.conflict)) return activityResult(null,'conflict',required,ids);
  if (active.some(rule => !rule.valid))
    return activityResult(null,'invalid',required,ids);
  const missing = remaining.filter((_,index) => !components[index]);
  if (missing.length || !active.length) return activityResult(null,'unknown',missing,ids);
  const value = metric === 'time' ? active.reduce((sum,rule) => sum + rule.value,0)
    : active.reduce((sum,rule) => decimalAdd(sum,rule.value),'0');
  if (value == null || (metric === 'time' && !Number.isSafeInteger(value))) return activityResult(null,'invalid',required,ids);
  return {...activityResult(value,'approved',[],ids), parts:active.map(({covers,value,ids,uncertainty}) => ({covers,value,ids,uncertainty}))};
}

// FL-MM-APS1C-02. Use one integer time unit per calculation. Intervals are half-open.
export function observedChangeoverTime(intervals, complete) {
  if (!complete) return null;
  const points = [];
  for (const [start,end] of intervals) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
    if (end>start) points.push([start,end]);
  }
  points.sort(([a,ae],[b,be]) => a-b || ae-be);
  let total=0, limit=-Infinity;
  for (const [start,end] of points) {
    total+=Math.max(0,end-Math.max(start,limit));
    limit=Math.max(end,limit);
  }
  return Number.isSafeInteger(total) ? total : null;
}

// A Planning replacement is allowed only for verified, equivalent coverage of
// the legacy allowance. Intervals use integer microseconds on one line clock.
export function restartPlanOccupancy({enabled, equivalentCoverage, timingConflict, basicMicros, intervals}) {
  const baseline=Number.isSafeInteger(basicMicros)&&basicMicros>=0?basicMicros:null;
  const occupied=enabled===true&&equivalentCoverage===true&&!timingConflict&&Array.isArray(intervals)
    ?observedChangeoverTime(intervals,true):null;
  return occupied===null?{micros:baseline,source:'basic'}:{micros:occupied,source:'verifiedUnion'};
}

// REF-OR-003: validate a supplied feasible activity schedule; no scheduling solver.
export function plannedParallelChangeover({ approved, compatible, activities, resources, holds = [] }) {
  if (!approved || !compatible || !activities.length) return null;
  const byId = new Map(activities.map(activity => [activity.id,activity]));
  if (byId.size !== activities.length || activities.some(activity => !activity.id
      || observedChangeoverTime([[activity.start,activity.end]],true) === null
      || !Array.isArray(activity.after) || !activity.resources)) return null;
  for (const activity of activities) {
    if (activity.after.some(id => !byId.has(id) || byId.get(id).end > activity.start)
      || Object.entries(activity.resources).some(([name,count]) => !finiteNonnegative(count) || !owns(resources,name))) return null;
  }
  // A zero-duration precedence cycle is invalid even when clock constraints happen to hold.
  const released = new Set();
  for (let pass=0; pass<activities.length; pass++)
    for (const activity of activities) if (activity.after.every(id => released.has(id))) released.add(activity.id);
  if (released.size !== activities.length) return null;
  for (const [name,windows] of Object.entries(resources)) {
    const jobs = activities.filter(activity => owns(activity.resources,name) && activity.resources[name] > 0);
    if (windows.some(({start,end,capacity}) => !finiteNonnegative(capacity) || observedChangeoverTime([[start,end]],true)===null)) return null;
    const points = [...new Set([...jobs,...windows].flatMap(({start,end}) => [start,end]))].sort((a,b)=>a-b);
    for (const tick of points) {
      const load = jobs.reduce((sum,job)=>sum+(job.start<=tick && tick<job.end ? job.resources[name] : 0),0);
      const live = windows.filter(window => window.start<=tick && tick<window.end);
      if (live.length>1 || load > (live[0]?.capacity ?? 0)) return null;
    }
  }
  return observedChangeoverTime([...activities.filter(activity=>activity.blocking).map(a=>[a.start,a.end]),...holds],true);
}

// FL-MM-APS1C-03. Keep exact decimal kg and one effective physical component.
export function observedChangeoverScrap({ components, total, occurrence, complete, explicitZero = false }) {
  if (total!=null && (decimalCompare(total,'0')===null || decimalCompare(total,'0')<0)) return null;
  const amounts = new Map();
  for (const item of components) {
    const comparison = decimalCompare(item.kg,'0');
    if (!item.id || comparison===null || comparison<0) return null;
    const old = amounts.get(item.id);
    if (old && (decimalCompare(old.kg,item.kg)!==0 || old.category!==item.category || old.occurrence!==item.occurrence)) return null;
    amounts.set(item.id,item);
  }
  const sum = values => values.reduce((added,item)=>decimalAdd(added,item.kg),'0');
  const records = [...amounts.values()];
  const knownTotal = sum(records);
  if (knownTotal===null || total!=null && decimalCompare(knownTotal,total)>0) return null;
  if (!complete || !occurrence || records.some(item=>item.category==='unclassified')) return null;
  const attributed=records.filter(item=>item.category==='changeover' && item.occurrence===occurrence);
  return attributed.length ? sum(attributed) : explicitZero ? '0' : null;
}
