import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {readCanonicalRecovery} from '../src/services/aps3e-recovery-local.mjs';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const cfg=JSON.parse(readFileSync(root+'/runtime.json','utf8').replace(/^\ufeff/,''));
assert.equal(cfg.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(path.resolve(cfg.root).toLowerCase(),path.resolve(root).toLowerCase());
assert.equal(cfg.databaseHost,'127.0.0.1');
assert.equal(cfg.databasePort,29719);
assert.equal(cfg.database,'factory_lean_quality_local');
const args=['-X','-w','-qAt','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',cfg.database,
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const read=run=>withDemandEvidenceConnection(path.join(cfg.bin,'psql.exe'),args,run,env);
const begin=query=>query("begin isolation level repeatable read read only;set local statement_timeout='6s';set local lock_timeout='2s';");
const scope={factory:'7e38d4d2-bbe8-497e-877b-fc8ee1166864',product:'c785063a-2e2c-4eba-a081-53beb4921d3c',
  order:'PO-0001205',lot:'b3bf5350-a085-49e5-9010-a4c525c0b635'};
const foreign='eafff70a-0dfa-453c-96cf-cffb36aa2895';
const receipt=await read(async query=>{
  await begin(query);
  const result=await readCanonicalRecovery(query,scope);
  assert.equal(result.source.order,scope.order);
  assert.equal(result.state,'evidence-incomplete');
  assert.equal(result.supportedCustomerRecovery,null);
  assert.equal(result.preferred,null);
  for (const field of ['factory','product','lot','order']){
    const invalid=await readCanonicalRecovery(query,{...scope,[field]:field==='order'?'PO-0001207':foreign});
    assert.deepEqual(invalid,{state:'outside-source-scope',operational:false});
  }
  await query('rollback;');
  return result;
});
await assert.rejects(()=>read(async query=>{
  await query('begin isolation level repeatable read;');
  await readCanonicalRecovery(query,scope);
}),/canonical read-only target required/);
console.log(JSON.stringify({...receipt,scopeChecks:['factory','product','lot','order'],writableReader:'rejected'},null,2));
