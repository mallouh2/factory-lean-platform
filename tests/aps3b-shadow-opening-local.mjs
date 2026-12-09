import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {collectCanonicalShadowOpening,verifyCanonicalShadowOpening} from '../src/services/aps3b-shadow-opening.mjs';
import {assessProspectiveShadowStudy,reviewCanonicalShadowParity} from '../src/services/aps3b-shadow-parity.mjs';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const cfg=JSON.parse(fs.readFileSync(root+'/runtime.json','utf8').replace(/^\ufeff/,''));
assert.equal(cfg.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(cfg.databaseHost,'127.0.0.1');
assert.equal(cfg.databasePort,29719);
assert.equal(cfg.database,'factory_lean_quality_local');
assert.equal(path.resolve(cfg.root).toLowerCase(),path.resolve(root).toLowerCase());
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const args=['-X','-w','-qAt','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',cfg.database,
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const connect=run=>withDemandEvidenceConnection(path.join(cfg.bin,'psql.exe'),args,run,env);
const reconcile=process.argv.includes('--reconcile');
const scope={factory:'7e38d4d2-bbe8-497e-877b-fc8ee1166864',product:'c785063a-2e2c-4eba-a081-53beb4921d3c',authorization:'owner-local-qa-shadow-3b3d'};
const begin=query=>query("begin isolation level repeatable read read only;set local statement_timeout='6s';set local lock_timeout='2s';");
async function capture(overrides={}){
  return connect(async query=>{
    await begin(query);
    const snapshot=await collectCanonicalShadowOpening(query,{...scope,reconcile,...overrides});
    await query('rollback;');
    return snapshot;
  });
}

const [first,second,small,other]=await Promise.all([capture(),capture(),capture({limit:1}),
  capture({factory:'eafff70a-0dfa-453c-96cf-cffb36aa2895'})]);
verifyCanonicalShadowOpening(first);verifyCanonicalShadowOpening(second);
assert.deepEqual(first.groups,second.groups);
if(reconcile){
  assert.deepEqual(first.operations,second.operations);
  assert.ok(first.operations.execution.filter(row=>row.runs.length).length>=2);
  assert.ok(first.operations.execution.every(row=>row.restriction==='canonical-continuation-unverified'));
  assert.equal(small.operations.execution,null);
  assert.ok(first.operations.output.legacy.every(row=>row.credited===null||row.restriction==='legacy-credit-never-receive-again'));
  assert.ok(first.operations.output.manufactured.every(row=>row.futureAvailableAt===null));
  assert.ok(first.groups.receiptEvents.rows.some(row=>row.finished_movement&&row.finished_credit));
  assert.ok(first.operations.dispatch.every(row=>row.futureDispatchAt===null));
}
assert.equal(first.state,'incomplete');
assert.equal(first.evidenceStatus.code,'APS1B-PIPE');
assert.equal(first.evidenceStatus.verifiedWeeks,0);
assert.equal(first.evidenceStatus.forecastQualified,false);
assert.equal(first.evidenceStatus.replenishmentHorizon,'unresolved');
assert.ok(first.groups.products.rows.some(row=>row.id!==scope.product));
assert.ok(first.groups.jobs.rows.some(row=>row.product_id!==scope.product&&row.line_id));
assert.ok(first.groups.confirmed.rows.some(row=>row.product_id===scope.product));
assert.ok(first.groups.confirmed.rows.every(row=>typeof row.confirmed==='string'&&typeof row.remaining==='string'&&typeof row.reserved==='string'));
assert.ok(first.opening.firstStatement>=first.opening.transactionStarted&&first.opening.firstSample>=first.opening.firstStatement);
assert.equal(first.opening.knownAt,'first-statement-mvcc-visibility');
assert.equal(other.reason,'productOutsideScope');
assert.ok(small.truncation.includes('jobs'));
assert.equal(reviewCanonicalShadowParity(small).rules[0].classification,'missing-authoritative-evidence');
assert.throws(()=>verifyCanonicalShadowOpening({...first,horizonHours:25}),/identity changed/);
await assert.rejects(()=>connect(async query=>{
  await begin(query);
  // No eligible row can change. PostgreSQL must reject the write command itself.
  await query('update public.products set code=code where false;');
}),/25006/);
await assert.rejects(()=>connect(async query=>{
  await query('begin isolation level repeatable read;');
  await collectCanonicalShadowOpening(query,scope);
}),/read-only target/);

const parity=reviewCanonicalShadowParity(first);
assert.ok(parity.rules.some(row=>row.rule==='lineCompatibility'&&row.classification==='exact-agreement'));
assert.ok(parity.rules.some(row=>row.rule.startsWith('protectedInterval:')&&row.classification==='exact-agreement'));
assert.ok(!parity.rules.some(row=>row.classification==='confirmed-implementation-discrepancy'));
const study=assessProspectiveShadowStudy(first,parity);
assert.equal(study.state,'pending');
assert.throws(()=>assessProspectiveShadowStudy(first,{...parity,snapshot:second.id}),/different opening/);

const summary={id:first.id,secondSnapshot:second.id,evidence:first.evidence,state:first.state,timezone:first.site.timezone,opening:first.opening,
  concurrentReadAgreement:true,postgresWriteRejected:'25006',writableAdapterRejected:true,crossFactory:other.reason,
  truncation:first.truncation,forcedTruncation:small.truncation,missing:first.missing,forecast:{verifiedWeeks:first.evidenceStatus.verifiedWeeks,
    qualification:first.evidenceStatus.forecastQualified,horizon:first.evidenceStatus.replenishmentHorizon,fallback:first.evidenceStatus.fallback},
  counts:Object.fromEntries(Object.entries(first.groups).map(([name,collection])=>[name,collection.rows.length])),
  parity:parity.rules.reduce((counts,row)=>({...counts,[row.classification]:(counts[row.classification]??0)+1}),{}),study,
  ...reconcile&&{reconciliation:{execution:first.operations.execution.length,openRuns:first.operations.execution.filter(row=>row.runs.length).length,
    heldCustody:first.operations.custody.filter(row=>row.held!==null).length,
    legacyCredited:first.operations.output.legacy.filter(row=>row.credited!==null).length,
    acceptedPending:first.operations.output.manufactured.filter(row=>row.pendingFinished!==null&&/[1-9]/.test(row.pendingFinished)).length,
    unfinishedGroups:first.operations.output.manufactured.filter(row=>row.missing_operations>0).length,
    datedDispatch:first.operations.dispatch.filter(row=>row.futureDispatchAt!==null).length}}};
if(process.argv.includes('--write-evidence')){
  const report=`D:/FactoryLean/Reports/Project-Continuity/APS-3B3${reconcile?'E':'D'}-20261209`;
  fs.writeFileSync(`${report}/opening-local-qa.json`,JSON.stringify(first,null,2)+'\n');
  fs.writeFileSync(`${report}/rule-parity-local-qa.json`,JSON.stringify(parity,null,2)+'\n');
  fs.writeFileSync(`${report}/opening-summary.json`,JSON.stringify(summary,null,2)+'\n');
}
console.log(JSON.stringify(summary));
