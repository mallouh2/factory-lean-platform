import {createHash} from 'node:crypto';
import {addExact, compareExact, formatExactDecimal, readExactDecimal, subtractExact} from './aps3d-capital.mjs';
import {evaluateControlledOpportunity, reviewCanonicalOpportunity} from './aps3e-opportunity.mjs';
import {verifyCanonicalShadowOpening} from './aps3b-shadow-opening.mjs';
import {historyUuid} from './aps3b-native.mjs';

const version = 'aps3e-continuity-v1';
const identity = ['factory','product','unit','line','run','order','configuration','recipe','specification'];
const terminal = ['shutdown','run-ending-breakdown','product-change','recipe-change','line-transfer','new-setup','new-startup','run-ended'];
const amount = value => typeof value==='string' && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/.test(value);
const exact = readExactDecimal;
const zero = exact('0');
const text = value => typeof value==='string' && value.trim().length>0;
const instant = value => typeof value==='string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString()===value;
const canonical = value => Array.isArray(value)?value.map(canonical):value && typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
export const fixedWorkRevision = rows => Array.isArray(rows)?digest(rows):null;
const same = (a,b) => identity.every(key=>a?.[key]===b[key]);
const min = (a,b) => compareExact(a,b)<=0n?a:b;
const wholeStep = ([n,d],[s,t]) => n*t/(d*s);
const stepQuantity = (count,[n,d]) => [count*n,d];

export function bindControlledContinuity(study) {
  const result = evaluateControlledOpportunity(study,{factory:study.scope.factory,currentSnapshot:study.id});
  if (result.state!=='supported-controlled') throw new RangeError('supported Phase 3E.1 evaluation required');
  const record = {version,scope:Object.freeze(Object.fromEntries(identity.map(key=>[key,study.scope[key]]))),
    sourceEvaluation:study.id,baseline:fixedWorkRevision(study.production.fixedWork),quantity:result.quantity,
    increment:study.production.increment,from:study.from,expires:study.expires,through:study.through,issued:study.asOf};
  return Object.freeze({...record,id:digest(record)});
}

const source = (row, opportunity, cutoff) => Boolean(row && same(row,opportunity.scope) &&
  row.opportunity===opportunity.id && text(row.source) && text(row.revision) &&
  instant(row.at) && instant(row.availableAt) && row.at<=row.availableAt && row.availableAt<=cutoff);

// Preserve effective time and information availability independently. Identical
// re-deliveries are harmless. Conflicting visible identities withhold a result.
function visibleRows(rows, opportunity, cutoff) {
  if (!Array.isArray(rows) || rows.length>250) return null;
  const seen = new Map();
  for (const row of rows) {
    if (!row || !instant(row.availableAt)) return null;
    if (row.availableAt>cutoff) continue;
    if (!source(row,opportunity,cutoff) || !text(row.id)) return null;
    if (seen.has(row.id) && digest(seen.get(row.id))!==digest(row)) return null;
    seen.set(row.id,row);
  }
  return [...seen.values()].sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
}

function replay(events, opportunity, cutoff) {
  let started = false, stopped = null, resumeAt = null;
  const ends = events.filter(row=>terminal.includes(row.kind) && row.at>=opportunity.issued && row.at<opportunity.expires);
  if (ends.length) return {end:ends[0].at,reason:ends[0].kind};
  const spans = events.filter(row=>row.kind==='continuity-span');
  if (spans.some(row=>!instant(row.from) || row.from>row.at || row.from<opportunity.from))
    return {reason:'invalid-physical-coverage'};
  const covers = (start,end) => spans.some(row=>row.from<=start && row.at===end);
  const ordered = events.filter(row=>row.kind!=='continuity-span' && row.kind!=='shift-boundary');
  if (ordered.some((row,i)=>i>0 && ordered[i-1].at===row.at)) return {reason:'ambiguous-event-order'};
  for (const row of events) {
    if (row.at>=opportunity.expires) continue;
    if (row.kind==='shift-boundary' || row.kind==='continuity-span') continue;
    if (row.kind==='physical-start' && !started && !stopped) {
      started = true;
      resumeAt = row.at<opportunity.from?opportunity.from:row.at;
    } else if (row.kind==='stop' && started && !stopped) {
      if (row.at>=opportunity.from && !covers(resumeAt,row.at)) return {reason:'pre-stop-coverage-incomplete'};
      stopped = row;
    } else if (row.kind==='physical-resume' && stopped && started && row.stop===stopped.id &&
        row.disposition==='verified-preserved' && text(row.engineeringEvidence)) {
      stopped = null;
      resumeAt = row.at<opportunity.from?opportunity.from:row.at;
    } else return {reason:'ambiguous-event-sequence'};
  }
  if (!started) return {reason:'physical-start-unverified',conditional:events.every(row=>row.kind==='shift-boundary')};
  if (stopped) return {reason:'stop-open-or-continuity-unknown'};
  if (!covers(resumeAt,cutoff)) return {reason:'continuity-coverage-incomplete'};
  return {running:true};
}

function attribution(rows, coverage, opportunity, cutoff, boundary) {
  if (!rows || !source(coverage,opportunity,cutoff) || coverage.from!==opportunity.from ||
      coverage.at<boundary || coverage.kind!=='complete-optional-attribution') return null;
  const latest = new Map();
  for (const row of rows) {
    if (row.at<opportunity.from || row.at>boundary) continue;
    if (row.purpose!=='optional' || !text(row.entry) || !text(row.allocation) || !text(row.allocationSource) ||
        !text(row.qualityRevision) ||
        !Number.isSafeInteger(row.sequence) || row.sequence<1 ||
        ![row.good,row.rejected,row.unfinished,row.usableFinished].every(value => amount(value) &&
          (opportunity.scope.unit!=='piece' || exact(value)[1]===1n)) || !amount(row.scrapKg) ||
        compareExact(exact(row.usableFinished),exact(row.good))>0n ||
        (exact(row.usableFinished)[0]>0n && !text(row.receipt))) return null;
    const prior = latest.get(row.entry);
    if (prior && (prior.allocation!==row.allocation || prior.at!==row.at || prior.sequence===row.sequence)) return null;
    if (!prior || row.sequence>prior.sequence) latest.set(row.entry,row);
  }
  const rowsUsed = [...latest.values()];
  if (new Set(rowsUsed.map(row=>row.allocation)).size!==rowsUsed.length ||
      new Set(rowsUsed.filter(row=>row.receipt).map(row=>row.receipt)).size!==rowsUsed.filter(row=>row.receipt).length)
    return null;
  const totals = Object.fromEntries(['good','rejected','unfinished','usableFinished','scrapKg']
    .map(key=>[key, rowsUsed.reduce((total,row)=>addExact(total,exact(row[key])),zero)]));
  const physical = addExact(addExact(totals.good,totals.rejected),totals.unfinished);
  if (compareExact(physical,exact(opportunity.quantity))>0n) return null;
  return {physical,remaining:subtractExact(exact(opportunity.quantity),physical),
    breakdown:Object.fromEntries(Object.entries(totals).map(([key,value])=>[key,formatExactDecimal(value)]))};
}

export function replayControlledContinuity(opportunity, study, {compareMenu=false,observeChecks}={}) {
  const {id,...binding}=opportunity;
  const {cutoff,scope,events,output,outputCoverage,reassessment,currentSnapshot,currentBaseline,previous} = study;
  const base = {version,opportunity:id,cutoff,advisoryOnly:true,eligibleQuantity:null,produced:null,
    remaining:null,expiredQuantity:null,breakdown:null,terminal:null};
  if (digest(binding)!==id || !same(scope,binding.scope) || !instant(cutoff) || cutoff<binding.issued)
    return {...base,state:'paused',reason:'scope-or-cutoff-mismatch'};
  const prior = previous?.terminal;
  if (prior && (previous.opportunity!==id || !instant(previous.cutoff) || previous.cutoff>cutoff ||
      !instant(prior.at) || prior.at<binding.issued || prior.at>previous.cutoff ||
      (prior.reason==='window-expired'?prior.at!==binding.expires:!terminal.includes(prior.reason)||prior.at>=binding.expires)))
    return {...base,state:'paused',reason:'terminal-history-mismatch'};
  const history = visibleRows(events,opportunity,cutoff);
  const quantities = visibleRows(output,opportunity,cutoff);
  base.evidenceRevision = digest({history,quantities,outputCoverage,currentSnapshot,currentBaseline,prior});
  const physical = history?replay(history,opportunity,cutoff):{reason:'event-evidence-conflict'};
  // A separately established terminal event survives later benign evidence.
  // A review of a prior advisory receipt may revise attribution, never re-open it.
  const endpoints = [prior,physical.end?{at:physical.end,reason:physical.reason}:null,
    cutoff>=binding.expires?{at:binding.expires,reason:'window-expired'}:null].filter(Boolean);
  const end = endpoints.sort((a,b)=>a.at.localeCompare(b.at))[0]??null;
  const counts = attribution(quantities,outputCoverage,opportunity,cutoff,end?.at??cutoff);
  if (counts) {
    base.produced = formatExactDecimal(counts.physical);
    base.remaining = formatExactDecimal(counts.remaining);
    base.breakdown = counts.breakdown;
  }
  if (end) return {...base,state:'expired',reason:end.reason,terminal:end,expiredQuantity:base.remaining,remaining:counts?'0':null};
  if (physical.conditional && cutoff<=binding.from) return {...base,state:'conditional',reason:'physical-run-not-observed'};
  if (!physical.running || !counts) return {...base,state:'paused',reason:physical.reason??'optional-attribution-unknown'};
  if (counts.remaining[0]===0n) return {...base,state:'exhausted',reason:'no-unproduced-quantity',eligibleQuantity:'0'};
  if (!reassessment || !same(reassessment.scope,scope) || reassessment.continuity?.mode!=='observed' ||
      reassessment.sourceBoundary!==binding.from || reassessment.asOf!==cutoff || reassessment.from!==cutoff ||
      reassessment.expires>binding.expires || reassessment.through!==binding.through ||
      reassessment.production?.increment!==binding.increment || !text(currentBaseline) ||
      fixedWorkRevision(reassessment.production?.fixedWork)!==currentBaseline)
    return {...base,state:'paused',reason:'current-reassessment-required'};
  const next = evaluateControlledOpportunity(reassessment,{factory:scope.factory,currentSnapshot,compareMenu,
    remaining:base.remaining,observeChecks});
  if (compareMenu && !['stale','outside-factory','expired'].includes(next.state))
    return {...base,state:'comparison-ready',reason:'same-run-current-evidence',menu:next};
  if (next.state!=='supported-controlled') return {...base,state:'paused',reason:'current-feasibility-unresolved',
    constraint:next.missing?.[0]??next.binding??next.state};
  const increment = exact(binding.increment);
  const quantity = stepQuantity(wholeStep(min(counts.remaining,exact(next.quantity)),increment),increment);
  if (quantity[0]===0n) return {...base,state:'paused',reason:'remaining-below-increment'};
  return {...base,state:'eligible',reason:'same-run-current-evidence',eligibleQuantity:formatExactDecimal(quantity),
    availableMs:next.availableMs,assessment:next.snapshot};
}

export function reviewCanonicalContinuity(opening, scope, coverage) {
  verifyCanonicalShadowOpening(opening);
  const opportunity = reviewCanonicalOpportunity(opening,scope,coverage);
  if (opportunity.state!=='incomplete') return opportunity;
  const {groups} = opening;
  const run = groups.execution.rows.find(row=>row.id===scope.run && row.item_id===scope.order &&
    row.line_id===scope.line && row.state==='ACTIVE');
  const counts = (name, matches) => groups[name].truncated?null:groups[name].rows.filter(matches).length;
  const line = row=>row.line_id===scope.line;
  return {version,state:run?'paused':'conditional',reason:run?'physical-continuity-and-attribution-unverified':'physical-run-not-observed',
    snapshot:opening.id,eligibleQuantity:null,produced:null,remaining:null,advisoryOnly:true,operational:false,
    forecastQualified:opportunity.forecastQualified,verifiedWeeks:opportunity.verifiedWeeks,
    evidence:{activeRun:!!run,actualRunStart:run?.started_at!=null,openStops:counts('openStops',line),
      approvedPlanRevisions:counts('planRevisions',row=>row.item_id===scope.order),
      openTransfers:counts('transfers',row=>row.order_id===scope.order),shiftRevisions:counts('shifts',()=>true)},
    missing:['complete-physical-continuity-history','unique-optional-output-lineage',...opportunity.missing]};
}

export async function readCanonicalContinuity(query, opening, scope, coverage) {
  const review = reviewCanonicalContinuity(opening,scope,coverage);
  if (!review.evidence?.activeRun) return review;
  const guards = [scope.factory,scope.product,scope.line,scope.order,scope.run];
  if (!guards.every(id=>typeof id==='string' && historyUuid.test(id))) throw new RangeError('invalid continuity source');
  const [f,p,l,o,r] = guards.map(id=>`'${id}'::uuid`);
  const [summary] = await query(`with guard as materialized (
      select pg_current_snapshot()::text visibility, current_setting('transaction_read_only')='on'
        and current_setting('transaction_isolation')='repeatable read'
        and current_database()='factory_lean_quality_local' and host(inet_server_addr())='127.0.0.1'
        and inet_server_port()=29719 and (pg_control_system()).system_identifier::text='7705305281178211340' valid
    ), run as materialized (
      select x.*,encode(sha256(convert_to(jsonb_build_array(1,x.factory_id,x.item_id,x.line_id,
        to_char(x.started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text,'UTF8')),'hex') execution_key
      from private.production_execution_runs x join public.production_orders j
        on (j.factory_id,j.id)=(x.factory_id,x.item_id)
      where (x.factory_id,x.item_id,x.line_id,x.id)=(${f},${o},${l},${r}) and j.product_id=${p}
        and x.state='ACTIVE' and exists(select from guard where valid)
    ), stops as (
      select d.ended_at,d.reason_id from run x join public.downtime_events d
        on (d.factory_id,d.line_id)=(x.factory_id,x.line_id)
      where d.started_at<=statement_timestamp() and coalesce(d.ended_at,statement_timestamp())>=x.started_at
        and (d.order_id=x.item_id or d.order_id is null) order by d.started_at,d.id limit 101
    ), recordings as (
      select e.id,e.accepted_at from run x join public.production_entries e
        on (e.factory_id,e.order_id,e.execution_key)=(x.factory_id,x.item_id,x.execution_key)
      order by e.id limit 101
    )
    select jsonb_build_object('valid',valid,'visibility',visibility,'run',exists(select from run),
      'stopRows',(select count(*) from stops),'closedStops',(select count(*) from stops where ended_at is not null),
      'stopsWithReason',(select count(*) from stops where reason_id is not null),
      'recordingRows',(select count(*) from recordings),
      'recordingsWithAcceptance',(select count(*) from recordings where accepted_at is not null),
      'linkedStartup',exists(select from run x join public.lean_startups s on
        (s.factory_id,s.execution_run_id,s.item_id,s.line_id)=(x.factory_id,x.id,x.item_id,x.line_id))) from guard;`);
  if (!summary?.valid || summary.visibility!==opening.opening.visibility || !summary.run)
    throw Error('continuity snapshot changed or is outside the guarded run');
  const {valid,visibility,run,...evidence} = summary;
  return {...review,evidence:{...review.evidence,...evidence,
    truncated:evidence.stopRows>100||evidence.recordingRows>100}};
}
