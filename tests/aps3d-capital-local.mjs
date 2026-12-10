import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {readCanonicalCapitalReadiness} from '../src/services/aps3d-capital-canonical.mjs';
import {historyUuid} from '../src/services/aps3b-native.mjs';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const config=JSON.parse(readFileSync(root+'/runtime.json','utf8').replace(/^\uFEFF/,''));
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(config.database,'factory_lean_quality_local');
assert.equal(path.resolve(config.root).toLowerCase(),path.resolve(root).toLowerCase());
const {factory,viewer,owner}=config.context;
assert.ok([factory,viewer,owner].every(value=>historyUuid.test(value)));
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const args=['-X','-w','-qAt','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',config.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const connect=run=>withDemandEvidenceConnection(path.join(config.bin,'psql.exe'),args,run,env);

const report=await connect(async query=>{
  await query("begin isolation level repeatable read read only; set local lock_timeout='2s'; set local statement_timeout='6s';");
  const scope={factory,authorizedFactory:factory};
  const capture=await readCanonicalCapitalReadiness(query,scope);
  assert.deepEqual(await readCanonicalCapitalReadiness(query,scope),capture);
  assert.equal(capture.compliance,null);
  assert.equal(capture.valuation,null);
  const bounded=await readCanonicalCapitalReadiness(query,{...scope,limit:1});
  assert.ok(bounded.truncatedSources.length>0);
  assert.ok(Object.values(bounded.groups).every(group=>group.observed<=2));
  const [other]=await query(`select to_jsonb(id) from public.factories where id<>'${factory}' order by id limit 1;`);
  assert.match(other,historyUuid);
  assert.deepEqual(await readCanonicalCapitalReadiness(()=>assert.fail('out-of-scope read'),{...scope,factory:other}),
    {state:'unavailable',reason:'outsideAuditFactory'});
  const missing=randomUUID();
  assert.equal((await readCanonicalCapitalReadiness(query,{factory:missing,authorizedFactory:missing})).reason,'unknownAuditFactory');
  const financialVisibility={};
  const hasLegacyGrants=capture.metadata.legacyVisibility.every(table=>table.authenticatedSelect&&table.rls);
  for(const [label,actor] of Object.entries({viewer,owner})){
    await query(`reset role; do $$ begin perform set_config('request.jwt.claim.sub','${actor}',true); end $$; set local role authenticated;`);
    // Count only scope-visible rows. The legacy policy may grant general factory
    // readers access if costs are later populated, so zero rows is no approval.
    if(hasLegacyGrants){
      const [visible]=await query(`select jsonb_build_object('inScopeCosts',(select count(*) from public.cost_estimates where factory_id='${factory}'),
        'inScopeReceiptCosts',(select count(*) from public.goods_receipts where factory_id='${factory}'),
        'outsideScopeCosts',(select count(*) from public.cost_estimates where factory_id='${other}'),
        'outsideScopeReceiptCosts',(select count(*) from public.goods_receipts where factory_id='${other}'));`);
      assert.equal(visible.outsideScopeCosts,0);
      assert.equal(visible.outsideScopeReceiptCosts,0);
      financialVisibility[label]=visible;
    }
  }
  await query('reset role; rollback;');
  return {capture,financialVisibility,boundedTruncation:bounded.truncatedSources,crossFactoryDenied:true,stableReplay:true};
});

await assert.rejects(connect(async query=>{
  await query("begin isolation level repeatable read read only; set local statement_timeout='6s';");
  const capture=await readCanonicalCapitalReadiness(query,{factory,authorizedFactory:factory,limit:1});
  assert.equal(capture.readOnly,true);
  // Select a zero-row write so even a failed transaction guard cannot modify data.
  await query('update public.factories set id=id where false;');
}),/25006/);

console.log(JSON.stringify({...report,writeRejected:'25006'},null,2));
