import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {readWarehouseCapacityEvidence} from '../src/services/aps3c-capacity-canonical.mjs';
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
const scope={factory:'7e38d4d2-bbe8-497e-877b-fc8ee1166864',warehouse:'1f8dd424-db86-4dee-bed1-0944f7631ead',product:'c785063a-2e2c-4eba-a081-53beb4921d3c'};
const begin=query=>query("begin isolation level repeatable read read only;set local statement_timeout='6s';set local lock_timeout='2s';");
const capture=(overrides={})=>connect(async query=>{
  await begin(query);
  const report=await readWarehouseCapacityEvidence(query,{...scope,...overrides});
  await query('rollback;');
  return report;
});

const [first,second,outside,limited]=await Promise.all([capture(),capture(),capture({factory:'eafff70a-0dfa-453c-96cf-cffb36aa2895'}),capture({limit:1})]);
assert.deepEqual(first.groups,second.groups);
assert.equal(first.snapshot.readOnly,true);
assert.equal(first.candidate.productCode,'APS1B-PIPE');
assert.equal(first.candidate.storageClass,'FINISHED');
assert.equal(first.state,'incomplete');
assert.equal(first.openingOccupancy,null);assert.equal(first.measuredCapacity,null);assert.equal(first.compliance,null);
assert.equal(first.knownBreach,null);assert.equal(first.zone,null);
assert.equal(outside.reason,'warehouseOrProductOutsideScope');
assert.ok(limited.truncation.includes('products'));
assert.equal(limited.compliance,null);
assert.ok(first.groups.inbound.rows.some(row=>row.product_id===scope.product&&row.warehouse_id===scope.warehouse));
assert.ok(first.groups.inbound.rows.some(row=>row.product_id!==scope.product));
assert.ok(first.groups.departures.rows.every(row=>row.verified_outbound_warehouse===null));
assert.ok(first.groups.futureProduction.rows.every(row=>row.verified_receipt_at===null));
assert.ok(first.groups.futureDispatch.rows.every(row=>row.verified_departure_at===null));
await assert.rejects(()=>connect(async query=>{
  await begin(query);
  await query('update public.factory_warehouses set revision=revision where false;');
}),/25006/);
await assert.rejects(()=>connect(async query=>{
  await query('begin isolation level repeatable read;');
  await readWarehouseCapacityEvidence(query,scope);
}),/read-only capacity transaction/);

const amounts={};
for(const r of first.groups.inbound.rows){
  const k=r.product_id===scope.product?'focus':'other';
  amounts[k]=(amounts[k]??0)+1;
}
const summary={id:first.id,scope:first.scope,state:first.state,candidate:first.candidate,zone:first.zone,snapshot:first.snapshot,
  opening:first.openingOccupancy,limit:first.measuredCapacity,compliance:first.compliance,breach:first.knownBreach,missing:first.missing,
  catalogCandidates:first.catalogCandidates,counts:Object.fromEntries(Object.entries(first.groups).map(([name,g])=>[name,g.rows.length])),
  warehouses:first.groups.warehouses.rows.map(row=>({name:row.name,class:row.storage_class,active:row.active})),
  inbound:amounts,departures:{unattributed:first.groups.departures.rows.filter(row=>!row.verified_outbound_warehouse).length,
    withoutIdentifiedSource:first.groups.departures.rows.filter(row=>!row.identified_source).length},
  truncation:first.truncation,deliberateTruncation:limited.truncation,crossFactory:outside.reason,concurrentAgreement:true,
  postgresWriteRejected:'25006',writableCallerRejected:true};
if(process.argv.includes('--write-evidence')){
  const out='D:/FactoryLean/Reports/Project-Continuity/APS-3C1-20261209';
  fs.writeFileSync(`${out}/canonical-capacity-local-qa.json`,JSON.stringify(first,null,2)+'\n');
  fs.writeFileSync(`${out}/canonical-capacity-summary.json`,JSON.stringify(summary,null,2)+'\n');
}
console.log(JSON.stringify(summary));
