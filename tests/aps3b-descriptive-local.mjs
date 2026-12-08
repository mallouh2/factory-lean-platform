import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readDemandEvidence} from '../src/services/aps3b-analysis-evidence.mjs';
import {describeDemand} from '../src/services/aps3b-descriptive.mjs';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';
import {databaseGuard,quote} from './production-recording-full-app/local-policy.mjs';

const config=JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
assert.equal(config.root,'D:/FactoryLean/Preview/review-20261108');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(config.database,'factory_lean_quality_local');
const pgArgs=['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',config.database,
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const connect=run=>withDemandEvidenceConnection(path.join(config.bin,'psql.exe'),pgArgs,run,
  Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key))));
const file='supabase/migrations/20261207085412_aps_phase_3b_descriptive_demand.sql';
const installed=process.argv.includes('--installed');
const body=fs.readFileSync(file,'utf8').trim().replace(/^begin;\r?\n/,'').replace(/commit;$/,'');
assert.doesNotMatch(body,/^\s*(begin;|commit;|rollback;)/im);
const factory=config.context.factory,owner=config.context.owner,viewer=config.context.viewer;
const product=randomUUID(),emptyProduct=randomUUID(),order=randomUUID(),line=randomUUID(),batch=randomUUID();
const q=quote;
const useActor=id=>`do $$begin
  perform set_config('request.jwt.claim.sub',${q(id)},true);
  perform set_config('request.jwt.claims',${q(JSON.stringify({sub:id,role:'authenticated'}))},true);
  end$$; set local role authenticated;`;
const read=`select public.aps_demand_analysis_read(${q(factory)},${q(product)});`;
const workFilter=`(factory_id,product_id)=(${q(factory)}::uuid,${q(product)}::uuid)`;
const command=(operation,payload,recordedAt)=>`insert into public.fulfillment_commands
  (factory_id,request_id,actor_id,operation,payload,result_id,created_at)
  values (${q(factory)},gen_random_uuid(),${q(owner)},${q(operation)},${q(JSON.stringify(payload))},${q(order)},${q(recordedAt)});`;

await connect(async query=>{
  await query(`begin;${databaseGuard(config)}set local lock_timeout='2s';set local statement_timeout='12s';
    set local timezone='UTC';
    do $$begin if (pg_control_system()).system_identifier::text<>'7705305281178211340' or
      (to_regclass('private.aps_demand_analysis_work') is not null) is distinct from ${installed}
      then raise exception 'Canonical migration state changed';end if;end$$;
    ${installed?'':body}
    update private.aps_demand_analysis_work set ready_at='infinity';
    insert into public.products(id,factory_id,name,code,unit,stage,stock_unit,product_kind) values
      (${q(product)},${q(factory)},'Rollback demand pipe','RB-${product.slice(0,8).toUpperCase()}','meter','finished','meter','FINISHED_PRODUCT'),
      (${q(emptyProduct)},${q(factory)},'Rollback empty pipe','RB-${emptyProduct.slice(0,8).toUpperCase()}','meter','finished','meter','FINISHED_PRODUCT');`);

  await query(`${useActor(owner)}
    do $$begin
      if (public.aps_demand_analysis_read(${q(factory)},${q(emptyProduct)})->>'state')<>'collecting' then
        raise exception 'Empty product status mismatch';end if;
      if has_table_privilege('authenticated','private.aps_demand_analysis_versions','SELECT') then
        raise exception 'Private demand versions are exposed';end if;
      if has_function_privilege('authenticated','private.aps_demand_analysis_claim()','EXECUTE') then
        raise exception 'Worker claim is exposed';end if;
      begin perform public.aps_demand_analysis_read(${q(randomUUID())},null);
        raise exception 'Foreign factory read';exception when insufficient_privilege then null;end;
    end$$; reset role;
    ${useActor(viewer)}
    do $$begin begin perform public.aps_demand_analysis_read(${q(factory)},${q(emptyProduct)});
      raise exception 'Missing Sales permission accepted';exception when insufficient_privilege then null;end;end$$;
    reset role;
    insert into public.sales_orders(id,factory_id,code,requested_by,created_by,requested_delivery,safety_buffer_days,created_at)
    values(${q(order)},${q(factory)},'ROLLBACK-${order}',${q(owner)},${q(owner)},'2025-09-08T02:00:00Z',0,'2025-09-01T02:00:00Z');
    insert into public.sales_order_lines(id,factory_id,order_id,product_id,quantity,unit)
    values(${q(line)},${q(factory)},${q(order)},${q(product)},30,'meter');
    ${command('create',{requested_delivery:'2025-09-08T02:00:00Z',lines:[{product_id:product,quantity:30,unit:'meter'}]},'2025-09-01T02:00:00Z')}
    ${command('approve',{},'2025-09-01T03:00:00Z')}`);

  const claim=async()=> (await query('select coalesce(private.aps_demand_analysis_claim(),\'null\');'))[0];
  const status=async()=>{
    await query(useActor(owner));
    const [result]=await query(read);
    await query('reset role;');
    return result;
  };
  const finish=async(lease,digest,at,analysis)=> (await query(`select to_jsonb(private.aps_demand_analysis_finish(
    ${q(lease)},${digest? q(digest):'null'},${at? q(at):'null'},${analysis?q(JSON.stringify(analysis)):'null'}));`))[0];
  assert.equal((await status()).state,'pending');
  const old=await claim();
  assert.equal(old.product_id,product);
  assert.equal(await claim(),null);
  await query(command('change',{changes:{lines:[{id:line,quantity:'20'}]}},'2025-09-05T00:00:00Z'));
  const next=await claim();
  assert.equal(next.revision,old.revision+1);
  assert.equal(await finish(old.lease,null,null,null),'stale');
  assert.equal(await finish(next.lease,null,null,null),'retry');
  assert.equal(await claim(),null);
  await query(`update private.aps_demand_analysis_work set ready_at=statement_timestamp() where ${workFilter};`);
  const retry=await claim();
  const native=await readDemandEvidence(query,{factory,product});
  const nativeResult=describeDemand(native,retry.unit);
  assert.equal(nativeResult.evidence,'native');
  assert.equal(nativeResult.buckets[0].observed,'20');
  assert.equal(nativeResult.state,'insufficient');
  const [at]=await query('select to_jsonb(clock_timestamp());');
  assert.equal(await finish(retry.lease,native.revision,at,nativeResult),'stored');
  assert.equal(await finish(retry.lease,native.revision,at,nativeResult),'replayed');
  assert.equal(await finish(retry.lease,native.revision,at,{state:'available'}),'stale');
  const visible=await status();
  assert.equal(visible.state,'insufficient');
  assert.ok(visible.last_successful_at);
  assert.equal(visible.analysis.buckets[0].observed,'20');

  await query(`insert into private.aps_demand_import_batches(id,factory_id,source,filename,file_bytes,file_hash,evidence_hash,setup,review,created_by,created_at)
    values (${q(batch)},${q(factory)},'rollback-analysis','rollback-analysis.csv','fixture','fixture',${q(batch)},'{}','[]',${q(owner)},'2025-11-01');
    insert into private.aps_demand_import_rows(factory_id,batch_id,source,record,revision,product,unit,grain,start_date,end_date,quantity,state,evidence)
    values (${q(factory)},${q(batch)},'rollback-analysis','WEEK-1',1,${q(product)},'meter','week','2025-11-03','2025-11-10',
      7,'positive','{"completeness":"complete"}');
    insert into private.aps_demand_import_decisions values (${q(factory)},${q(batch)},'approved','Rollback only',${q(owner)},'2025-12-01');`);
  const stale=await status();
  assert.equal(stale.state,'stale');
  assert.equal(stale.analysis,null);
  assert.ok(stale.last_successful_at);
  const combinedJob=await claim();
  const combined=await readDemandEvidence(query,{factory,product});
  const combinedResult=describeDemand(combined,combinedJob.unit);
  assert.equal(combinedResult.evidence,'combined');
  assert.equal(combinedResult.metrics.average,7);
  const [at2]=await query('select to_jsonb(clock_timestamp());');
  assert.equal(await finish(combinedJob.lease,combined.revision,at2,combinedResult),'stored');

  await query(`insert into private.aps_demand_import_decisions values (${q(factory)},${q(batch)},'invalidated','Rollback only',${q(owner)},'2025-12-02');
    ${command('change',{changes:{cancel:true}},'2025-09-06T00:00:00Z')}`);
  assert.equal((await status()).analysis,null);
  const later=await readDemandEvidence(query,{factory,product});
  assert.equal(later.imported.length,0);
  assert.equal(later.native[0].demand,'0');
  assert.deepEqual(await query(`select to_jsonb(count(*)) from private.aps_demand_analysis_versions where ${workFilter};`),[2]);
  await query('rollback;');
});
assert.deepEqual(await connect(query=>query(`select jsonb_build_array(to_regclass('private.aps_demand_analysis_work') is not null,
  exists(select from public.products where id in (${q(product)},${q(emptyProduct)})));`)),[[installed,false]]);
console.log(`PASS ${installed?'installed migration':'migration rehearsal'} rollback for demand queue, native-only analysis, source revisions, permissions, retries, stale-result suppression and withdrawal. Fixture rows rolled back.`);
