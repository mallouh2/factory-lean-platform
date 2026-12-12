import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {demandCoverageSelect,reconcileDemandCoverage} from '../src/services/aps3a-coverage.mjs';
import {collectCanonicalShadowOpening} from '../src/services/aps3b-shadow-opening.mjs';
import {reviewCanonicalOpportunity} from '../src/services/aps3e-opportunity.mjs';
import {readCanonicalContinuity} from '../src/services/aps3e-continuity.mjs';
import {reviewCanonicalComparison} from '../src/services/aps3e-comparison.mjs';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const cfg=JSON.parse(readFileSync(root+'/runtime.json','utf8').replace(/^\ufeff/,''));
assert.equal(cfg.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(path.resolve(cfg.root).toLowerCase(),path.resolve(root).toLowerCase());
assert.equal(cfg.databaseHost,'127.0.0.1');
assert.equal(cfg.databasePort,29719);
assert.equal(cfg.database,'factory_lean_quality_local');
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const args=['-X','-w','-qAt','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',cfg.database,
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const connect=run=>withDemandEvidenceConnection(path.join(cfg.bin,'psql.exe'),args,run,env);
const begin=query=>query("begin isolation level repeatable read read only;set local statement_timeout='6s';set local lock_timeout='2s';");
const focus={factory:'7e38d4d2-bbe8-497e-877b-fc8ee1166864',product:'c785063a-2e2c-4eba-a081-53beb4921d3c'};
const foreign='eafff70a-0dfa-453c-96cf-cffb36aa2895';
const collect=(query,scope=focus)=>collectCanonicalShadowOpening(query,{
  ...scope,authorization:'owner-local-qa-shadow-3b3d',reconcile:true
});

const report=await connect(async query=>{
  await begin(query);
  const opening=await collect(query);
  assert.equal(opening.evidenceStatus.code,'APS1B-PIPE');
  const [source]=await query(demandCoverageSelect(focus)+';');
  const coverage=reconcileDemandCoverage(source);
  const possible=opening.groups.jobs.rows.filter(row=>row.product_id===focus.product &&
    row.unit===opening.evidenceStatus.unit && (row.actual_line_id??row.line_id));
  const active=opening.groups.execution.rows.find(row=>row.state==='ACTIVE' && possible.some(job=>job.id===row.item_id));
  const order=possible.find(row=>row.id===active?.item_id)??possible.find(row=>row.status==='planned')??possible[0];
  assert.ok(order,'a scoped source order is required for this acceptance check');
  const scope={...focus,unit:order.unit,order:order.id,line:order.actual_line_id??order.line_id,run:active?.id??null};
  const result=reviewCanonicalOpportunity(opening,scope,coverage);
  const wrongLine=reviewCanonicalOpportunity(opening,{...scope,line:foreign},coverage);
  const wrongRun=reviewCanonicalOpportunity(opening,{...scope,run:foreign},coverage);
  const wrongFactory=reviewCanonicalOpportunity(opening,{...scope,factory:foreign},coverage);
  const continuity=await readCanonicalContinuity(query,opening,scope,coverage);
  assert.equal(continuity.state,'paused');
  assert.equal(continuity.evidence.activeRun,true);
  assert.equal(continuity.eligibleQuantity,null);
  const comparison=reviewCanonicalComparison(continuity);
  assert.equal(comparison.state,'evidence-incomplete');
  assert.equal(comparison.preferred,null);
  assert.equal(comparison.maxSupportedTestedQuantity,null);
  assert.equal(comparison.operational,false);
  for(const field of ['factory','product','line','run']){
    const invalid=await readCanonicalContinuity(query,opening,{...scope,[field]:foreign},coverage);
    assert.match(invalid.state,/^outside-/);
    assert.equal(reviewCanonicalComparison(invalid).preferred,null);
  }
  await assert.rejects(()=>readCanonicalContinuity(query,{...opening,horizonHours:opening.horizonHours+1},scope,coverage),
    /snapshot identity changed/);
  assert.equal(result.state,'incomplete');
  assert.equal(result.forecastQualified,false);
  assert.equal(result.operational,false);
  assert.equal(result.quantity,null);
  assert.equal(wrongLine.state,'outside-source-scope');
  assert.equal(wrongRun.state,'outside-source-scope');
  assert.deepEqual(wrongFactory,{state:'outside-factory',operational:false});
  const [read]=await query("select jsonb_build_object('readOnly',current_setting('transaction_read_only')='on','visibility',pg_current_snapshot()::text);");
  assert.deepEqual(read,{readOnly:true,visibility:opening.opening.visibility});
  await query('rollback;');
  return {...result,continuityReview:continuity,comparisonReview:comparison,product:opening.evidenceStatus.code,sourceMode:scope.run?'observed-source':'projected-source',
    wrongLine:wrongLine.state,wrongRun:wrongRun.state,truncated:opening.truncation,readOnly:true};
});

const crossFactory=await connect(async query=>{
  await begin(query);
  const opening=await collect(query,{...focus,factory:foreign});
  await query('rollback;');
  return reviewCanonicalOpportunity(opening,{...focus,factory:foreign});
});
assert.deepEqual(crossFactory,{state:'outside-factory',operational:false});
await assert.rejects(()=>connect(async query=>{
  await query('begin isolation level repeatable read;');
  await collect(query);
}),/read-only target/);
await assert.rejects(()=>connect(async query=>{
  await begin(query);
  await query('update public.products set code=code where false;');
}),/25006/);
console.log(JSON.stringify({...report,crossFactory:crossFactory.state,writableReader:'rejected',writeProbe:'25006'},null,2));
