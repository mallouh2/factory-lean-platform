import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readDemandEvidence} from '../src/services/aps3b-analysis-evidence.mjs';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';

const runtime=JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
assert.equal(runtime.root,'D:/FactoryLean/Preview/review-20261108');
const connect=run=>withDemandEvidenceConnection(path.join(runtime.bin,'psql.exe'),[
  '-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d','factory_lean_quality_local',
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose',
],run);
const uuid=id=>{assert.match(id,/^[a-f\d-]{36}$/i);return `'${id}'::uuid`;};
const factory=randomUUID(),product=randomUUID(),otherProduct=randomUUID(),otherFactory=randomUUID(),batch=randomUUID();
const f=uuid(factory),p=uuid(product),other=uuid(otherProduct),b=uuid(batch),actor=uuid(runtime.context.owner);
const origin='2026-11-30T00:00:00Z';
const scope={factory,product,origin};

await connect(async query=>{
  await query(`begin isolation level repeatable read;
    set local statement_timeout='12s';set local lock_timeout='1s';set local timezone='UTC';set local jit=off;
    do $$begin
      if (pg_control_system()).system_identifier::text<>'7705305281178211340' or
        to_regclass('private.aps_demand_import_rows') is null then raise exception 'Canonical installed history required';end if;
    end$$;
    insert into public.factories(id,name,is_demo) values
      (${f},'Rollback evidence fixture',true),(${uuid(otherFactory)},'Rollback isolation fixture',true);
    insert into public.products(id,factory_id,name,code,unit,stage,stock_unit,product_kind) values
      (${p},${f},'Synthetic pipe','ROLLBACK-PIPE','meter','finished','meter','FINISHED_PRODUCT'),
      (${other},${f},'Synthetic empty product','ROLLBACK-EMPTY','meter','finished','meter','FINISHED_PRODUCT');
    create temporary table test_demand on commit drop as select n,gen_random_uuid() order_id,gen_random_uuid() line_id
      from generate_series(1,501) n;
    insert into public.sales_orders(id,factory_id,code,requested_by,created_by,requested_delivery,safety_buffer_days,created_at)
      select order_id,${f},'ROLLBACK-'||n,${actor},${actor},'2026-10-02T22:00:00Z',0,'2026-10-01T04:00:00Z' from test_demand;
    insert into public.sales_order_lines(id,factory_id,order_id,product_id,quantity,unit)
      select line_id,${f},order_id,${p},n,'meter' from test_demand;
    insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
      select ${f},gen_random_uuid(),${actor},'create',jsonb_build_object('requested_delivery','2026-10-02T22:00:00Z',
        'lines',jsonb_build_array(jsonb_build_object('product_id',${p},'unit','meter','quantity',n))),
        order_id,'2026-10-01T04:00:00Z' from test_demand;
    insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
      select ${f},gen_random_uuid(),${actor},'approve','{}',order_id,'2026-10-01T05:00:00Z' from test_demand;
    insert into private.aps_demand_import_batches(id,factory_id,source,filename,file_bytes,file_hash,evidence_hash,setup,review,created_by,created_at)
      values (${b},${f},'rollback-only','rollback-fixture.csv','synthetic','fixture','fixture',
        '{"start":"2025-01-01","end":"2025-02-28"}','[]',${actor},'2026-11-01T00:00:00Z');
    insert into private.aps_demand_import_decisions values (${f},${b},'approved','Rollback only',${actor},'2026-11-02T00:00:00Z');
    insert into private.aps_demand_import_rows(factory_id,batch_id,source,record,revision,product,unit,grain,start_date,end_date,due_date,quantity,state,evidence)
      select ${f},${b},'rollback-only','SOURCE-'||n,1,${p},'meter','event','2025-01-03','2025-01-04',
        case when n=501 then date '2025-01-08' else date '2025-01-07' end,n,
        'confirmed','{"completeness":"unknown","sourceAvailable":"2025-02-01T00:00:00Z"}' from generate_series(1,501) n;`);

  const both=await readDemandEvidence(query,scope);
  assert.equal(both.status,'complete',JSON.stringify(both));
  assert.equal(both.expected,1002);
  assert.equal(both.snapshot.zone,'Asia/Qatar');
  assert.equal(both.native.length,501);
  assert.equal(both.imported.length,501);
  assert.equal(new Set(both.native.map(row=>row.recordedAt)).size,1);
  assert.ok(both.native.every(row=>row.due==='2026-10-03'&&row.unit==='meter'));
  assert.deepEqual(both.native.map(row=>row.id),(await query('select to_jsonb(line_id) from test_demand order by line_id;')));
  assert.equal(new Set(both.imported.map(row=>row.record)).size,501);
  assert.ok(both.imported.every(row=>row.revisions.length===1&&row.coverageEnd==='2025-02-28'&&row.grain==='event'));
  assert.equal((await readDemandEvidence(query,scope)).revision,both.revision);

  let fetches=0;
  const imported=await readDemandEvidence(async statement=>{
    if(statement.startsWith('fetch'))fetches++;
    return query(statement);
  },{...scope,source:'imported',namespace:'rollback-only',from:'2025-01-07',to:'2025-01-07'});
  assert.equal(imported.expected,500);
  assert.equal(fetches,3);
  assert.equal((await readDemandEvidence(query,{...scope,source:'imported',namespace:'other'})).expected,0);
  assert.equal((await readDemandEvidence(query,{...scope,from:'2026-10-03',to:'2026-10-03'})).expected,501);
  assert.equal((await readDemandEvidence(query,{...scope,from:'2026-10-02',to:'2026-10-02'})).expected,0);
  assert.equal((await readDemandEvidence(query,{...scope,product:otherProduct})).expected,0);
  assert.equal((await readDemandEvidence(query,{...scope,factory:otherFactory})).expected,0);
  assert.equal((await readDemandEvidence(query,{...scope,origin:'2026-09-01T00:00:00Z'})).expected,0);

  let first=true;
  const active=await readDemandEvidence(async statement=>{
    const rows=await query(statement);
    if(statement.startsWith('fetch')&&first){
      first=false;
      await query(`insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
        select ${f},gen_random_uuid(),${actor},'change','{"changes":{"cancel":true}}',order_id,
          '2026-10-05T00:00:00Z' from test_demand where n=501;
        insert into private.aps_demand_import_decisions values (${f},${b},'invalidated','Rollback only',${actor},'2026-11-10T00:00:00Z');`);
    }
    return rows;
  },scope);
  assert.equal(active.revision,both.revision);
  const updated=await readDemandEvidence(query,scope);
  assert.equal(updated.expected,501);
  assert.equal(updated.native.find(row=>row.order==='ROLLBACK-501').demand,'0');
  assert.notEqual(updated.revision,active.revision);

  for(const mode of ['duplicate','omission']){
    let injected=false;
    const incomplete=await readDemandEvidence(async statement=>{
      const rows=await query(statement);
      if(statement.startsWith('fetch')&&!injected){
        injected=true;
        return mode==='duplicate'?[...rows.slice(1),rows[1]]:rows.slice(1);
      }
      return rows;
    },scope);
    assert.equal(incomplete.status,'incomplete');
    assert.equal(incomplete.reason,'historyEvidenceMismatch');
    assert.equal('native' in incomplete,false);
  }
  const parityBatch=uuid(randomUUID());
  await query(`insert into private.aps_demand_import_batches(id,factory_id,source,filename,file_bytes,file_hash,evidence_hash,setup,review,created_by,created_at)
    values (${parityBatch},${f},'rollback-parity','rollback-fixture.csv','synthetic','fixture','parity','{}','[]',${actor},'2026-10-06T00:00:00Z');
    insert into private.aps_demand_import_decisions values (${f},${parityBatch},'approved','Rollback only',${actor},'2026-10-06T00:00:00Z');
    insert into private.aps_demand_import_rows(factory_id,batch_id,source,record,revision,product,unit,grain,start_date,end_date,due_date,quantity,state,evidence)
    select ${f},${parityBatch},'rollback-parity',record,1,${p},'meter','event',lo,lo+1,due,10,'confirmed','{}' from (values
      ('ROLLBACK-1',date '2025-01-03',null::date),('BOOKING-OVERLAP',date '2026-10-01',null),
      ('QATAR-DUE-OVERLAP',date '2025-01-03',date '2026-10-03'),('BEFORE-QATAR-DUE',date '2026-10-02',null),
      ('NO-OVERLAP',date '2025-01-03',date '2025-01-08')) inputs(record,lo,due);`);
  const parityOrigin='2026-10-31T00:00:00Z';
  const parity=await readDemandEvidence(query,{...scope,origin:parityOrigin,source:'imported'});
  const legacy=await query(`select to_jsonb(record) from private.aps_demand_import_visible(${f},'${parityOrigin}') order by record collate "C";`);
  assert.deepEqual(parity.imported.map(row=>row.record).sort(),legacy);
  assert.deepEqual(legacy,['BEFORE-QATAR-DUE','NO-OVERLAP']);
  await query('rollback;');
});
assert.deepEqual(await connect(query=>query(`select to_jsonb(count(*)) from public.factories where id in (${f},${uuid(otherFactory)});`)),[0]);
console.log('PASS 1,002 isolated observations, exact cursor boundary, tied timestamps, date/source/product/factory filters, in-cursor evidence stability, and incomplete transport checks. Fixtures rolled back.');
