import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {historyFields,historyPreview,parseHistoryFile} from '../src/services/aps3b-import.mjs';
import {nativeHistorySql} from '../src/services/aps3b-native.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const cfg=JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
assert.equal(cfg.root,root);
assert.equal(cfg.repo,'D:/FactoryLean/Repository/factory-lean-platform');
assert.equal(cfg.database,'factory_lean_quality_local');
assert.equal(cfg.databaseHost,'127.0.0.1');
assert.equal(cfg.databasePort,29719);
assert.equal(cfg.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
const quote=value=>"'"+String(value).replaceAll("'","''")+"'";
const json=value=>quote(JSON.stringify(value))+'::jsonb';
const uuid=value=>{assert.match(value,/^[a-f\d-]{36}$/i);return quote(value)+'::uuid';};
const f=uuid(cfg.context.factory),owner=cfg.context.owner,viewer=cfg.context.viewer;
const installed=process.argv.includes('--installed');
const reviewArg=process.argv.indexOf('--review-json');
const product='c785063a-2e2c-4eba-a081-53beb4921d3c';
const products=[{code:'APS1B-PIPE',id:product,unit:'meter',length:null,parent:null}];
const pgArgs=['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',cfg.database,
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const pgEnv=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const sql=body=>{
  const pg=spawnSync(path.join(cfg.bin,'psql.exe'),pgArgs,
    {input:body,windowsHide:true,encoding:'utf8',env:pgEnv,timeout:35000});
  if(pg.error)throw pg.error;
  assert.equal(pg.status,0,pg.stderr);
  return pg.stdout.trim();
};

const guard=`
  set local statement_timeout='20s';set local lock_timeout='1500ms';set local timezone='UTC';
  do $guard$begin
    if inet_server_addr() is distinct from inet '127.0.0.1' or inet_server_port() is distinct from 29719
      or current_database()<>'factory_lean_quality_local' or
      replace(current_setting('data_directory'),chr(92),'/')<>'D:/FactoryLean/Preview/review-20261108/data'
      or (pg_control_system()).system_identifier::text<>'7705305281178211340'
    then raise exception 'Canonical cluster guard failed'; end if;
  end$guard$;`;
const migration=fs.readFileSync('supabase/migrations/20261206060600_aps_phase_3b_historical_demand.sql','utf8');
assert.match(migration,/^begin;$/m);
assert.match(migration,/^commit;$/m);
const ddl=migration.replace(/^begin;$/m,'').replace(/^commit;$/m,'');
assert.doesNotMatch(ddl,/^\s*(commit|rollback)\s*;/im);
const id=uuid(randomUUID()),line=uuid(randomUUID()),key=()=>uuid(randomUUID());
const command=(operation,at,payload)=>`insert into public.fulfillment_commands values
  (${f},${key()},${uuid(owner)},${quote(operation)},${json(payload)},${id},${quote(at)});`;
const dataTestId='ROLLBACK-'+randomUUID().slice(0,8);
const nativeAt=origin=>nativeHistorySql(cfg.context.factory,origin,true);
const checkNative=(origin,demand,open,shipmentCount,due)=>`
  select x into sample from jsonb_array_elements((${nativeAt(origin)})->'native') x where x->>'id'=${line}::text;
  if sample is null or sample->>'demand' is distinct from ${quote(demand)} or sample->>'open' is distinct from ${quote(open)}
    or sample->>'original'<>'100' or sample->>'due'<>${quote(due)}
    or jsonb_array_length(sample->'shipments')<>${shipmentCount}
  then raise exception 'Native demand mismatch %',sample;end if;`;

const mapping=Object.fromEntries(historyFields.map((field,index)=>[field,index]));
const base={sheet:'CSV',grain:'event',source:'rollback-evidence',start:'2025-01-01',end:'2025-02-28',mapping,aliases:{},attested:true};
const event=(record,date,quantity,state,revision,shipped='',notes='',completeness='unknown')=>
  [record,'APS1B-PIPE',date,'',quantity,'meter',state,revision,shipped,'','',completeness,notes];
async function prepare(setup,rows){
  const bytes=Buffer.from([historyFields,...rows].map(row=>row.join(',')).join('\n'));
  const file=await parseHistoryFile('rollback.csv',bytes);
  const preview=historyPreview(file,setup,{products,native:[],today:'2026-12-06',asOf:'2026-12-06T12:00:00Z',canApprove:true});
  return {setup,preview,bytes};
}
const earlier=await prepare(base,[event('O-1','2025-02-01','100','confirmed',1)]);
assert.equal(earlier.preview.ready,true);
const corrected=await prepare(base,[
  event('O-1','2025-02-01','100','confirmed',1),event('O-1','2025-02-03','80','amended',2)]);
assert.equal(corrected.preview.ready,true);
corrected.preview.rows[0].disposition='duplicate'; // Already approved in the same rollback.
const monthly=await prepare({...base,source:'rollback-months',grain:'month',start:'2025-03-01',end:'2025-08-31'},[
  event('M-1','2025-03-01','30','censored',1,'','Known stockout','partial'),
  event('M-2','2025-04-01','0','zero',1,'','Complete source statement','complete'),
  event('M-3','2025-05-01','','missing',1),
  event('M-4','2025-06-01','20','exceptional',1,'','Authorized unusual project','complete'),
  event('M-5','2025-07-01','','unknown',1),
  event('M-6','2025-08-01','12','positive',1)]);
assert.equal(monthly.preview.ready,true);
const overlap=await prepare({...base,source:'rollback-overlap',start:'2026-11-25',end:'2026-11-25'},[
  event('O-OVER','2026-11-25','20','confirmed',1)]);
const stage=item=>`public.aps_demand_import_stage(${f},'rollback.csv',${quote(item.bytes.toString('base64'))},
  ${json(item.setup)},${json(item.preview.rows)})`;
const decide=(variable,decision,reason='Evidence checked')=>
  `public.aps_demand_import_decide(${f},(${variable}->>'id')::uuid,${variable}->>'token',${quote(decision)},${quote(reason)})`;
const view=origin=>`public.aps_demand_import_read(${f},${origin},null,null)->'imported'`;
const actor=id=>`perform set_config('request.jwt.claim.sub',${quote(id)},true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claims',${quote(JSON.stringify({sub:id,role:'authenticated'}))},true);`;
const before=sql(`begin read only;${guard}select jsonb_build_array(last_value,
  to_regclass('private.aps_demand_import_rows') is null) from private.production_order_number_seq;rollback;`);
assert.deepEqual(JSON.parse(before),[1641,!installed]);
const counts=`select jsonb_build_array(
  (select count(*) from public.sales_orders),
  (select count(*) from public.sales_order_lines),
  (select count(*) from public.fulfillment_commands),
  (select count(*) from public.production_orders),
  (select count(*) from public.production_plan_revisions),
  (select count(*) from public.finished_goods_movements),
  (select md5(coalesce(string_agg(to_jsonb(b)::text,',' order by to_jsonb(b)::text),'')) from public.finished_goods_balances b),
  (select count(*) from public.inventory_transactions),
  (select count(*) from public.purchase_requisitions),
  (select last_value from private.production_order_number_seq))`;
const result=sql(`begin;${guard}
  ${installed?'':ddl}
  insert into public.sales_orders(id,factory_id,code,requested_by,created_by,requested_delivery,safety_buffer_days,created_at)
  values(${id},${f},${quote(dataTestId)},${uuid(owner)},${uuid(owner)},'2025-01-10T10:00:00Z',2,'2025-01-01T10:00:00Z');
  insert into public.sales_order_lines(id,factory_id,order_id,product_id,quantity,unit)
  values(${line},${f},${id},${uuid(product)},100,'meter');
  ${command('create','2025-01-01T10:00:01Z',{lines:[{product_id:product,unit:'meter',quantity:'100'}],
    requested_delivery:'2025-01-10T10:00:00Z'})}
  ${command('approve','2025-01-02T11:00:00Z',{})}
  ${command('change','2025-01-05T11:00:00Z',{changes:{lines:[{id:line.slice(1,37),quantity:'80'}],
    requested_delivery:'2025-01-12T10:00:00Z'}})}
  insert into public.finished_goods_movements(factory_id,product_id,unit,kind,stock_delta,sales_line_id,created_at)
  values(${f},${uuid(product)},'meter','opening_balance',30,null,'2025-01-05T12:00:00Z'),
        (${f},${uuid(product)},'meter','dispatch',-10,${line},'2025-01-06T10:00:00Z'),
        (${f},${uuid(product)},'meter','dispatch',-20,${line},'2025-01-07T10:00:00Z');
  ${command('change','2025-01-08T11:00:00Z',{changes:{cancel:true}})}
  do $native$declare sample jsonb;begin
    if not exists(select from private.aps_demand_native_identity where (factory_id,line_id)=(${f},${line})) then
      raise exception 'Native identity trigger did not capture the Sales create';
    end if;
    ${checkNative('2025-01-03T12:00:00Z','100','100',0,'2025-01-10')}
    ${checkNative('2025-01-06T12:00:00Z','80','70',1,'2025-01-12')}
    ${checkNative('2025-01-07T12:00:00Z','80','50',2,'2025-01-12')}
    ${checkNative('2025-01-09T12:00:00Z','30','0',2,'2025-01-12')}
  end$native$;
  create temporary table history_unchanged as ${counts} as snapshot;
  create temporary table history_review_proof (stage text, evidence jsonb);
  grant insert on history_review_proof to authenticated;
  set local role authenticated;
  do $verify$
  declare first_batch jsonb; corrected_batch jsonb; month_batch jsonb;
    first_view jsonb; result jsonb; first_at timestamptz;
  begin
    ${actor(viewer)}
    begin perform ${stage(earlier)};raise exception 'Viewer staged evidence';exception when insufficient_privilege then null;end;
    ${actor(owner)}
    if has_table_privilege('authenticated','private.aps_demand_import_batches','SELECT') then
      raise exception 'Private raw files exposed';
    end if;
    begin perform public.aps_demand_import_read('00000000-0000-4000-8000-000000000000',null,null,null);
      raise exception 'Foreign factory read';exception when insufficient_privilege then null;end;
    begin perform ${stage(overlap)};raise exception 'Native overlap accepted';
      exception when sqlstate '22023' then if sqlerrm<>'historyNativeOverlap' then raise;end if;end;
    begin perform public.aps_demand_import_stage(${f},'rollback.csv',${quote(Buffer.from('factory_lean_synthetic\nyes').toString('base64'))},
      ${json(earlier.setup)},${json(earlier.preview.rows)});
      raise exception 'Marked synthetic file reached staging';
      exception when sqlstate '22023' then if sqlerrm<>'historySynthetic' then raise;end if;end;
    first_batch:=${stage(earlier)};
    if first_batch is distinct from ${stage(earlier)} then raise exception 'Stage did not replay';end if;
    if jsonb_array_length(${view('clock_timestamp()')})<>0 then raise exception 'Unapproved draft visible';end if;
    insert into history_review_proof values('staged',
      public.aps_demand_import_read(${f},clock_timestamp(),null,(first_batch->>'id')::uuid));
    begin perform public.aps_demand_import_decide(${f},(first_batch->>'id')::uuid,'changed','approved','Reason');
      raise exception 'Stale token approved';exception when serialization_failure then null;end;
    ${actor(viewer)}
    begin perform ${decide('first_batch','approved')};raise exception 'Viewer approved evidence';
      exception when insufficient_privilege then null;end;
    ${actor(owner)}
    result:=${decide('first_batch','approved')};
    if result is distinct from ${decide('first_batch','approved')} then raise exception 'Approval did not replay';end if;
    first_at:=(result->>'at')::timestamptz;
    first_view:=${view('clock_timestamp()')};
    if jsonb_array_length(first_view)<>1 or first_view#>>'{0,demand}'<>'100' then raise exception 'Initial import quantity wrong';end if;
    insert into history_review_proof values('approved',
      public.aps_demand_import_read(${f},clock_timestamp(),null,(first_batch->>'id')::uuid));
    if jsonb_array_length(${view("'2025-02-10'::timestamptz")})<>0 then raise exception 'Import leaked before approval';end if;
    corrected_batch:=${stage(corrected)};
    perform ${decide('corrected_batch','approved')};
    result:=${view('clock_timestamp()')};
    if jsonb_array_length(result)<>1 or result#>>'{0,demand}'<>'80' or
       jsonb_array_length(result#>'{0,revisions}')<>2 then raise exception 'Correction merged or lost lineage';end if;
    result:=${view('first_at')};
    if result#>>'{0,demand}'<>'100' then raise exception 'Correction leaked into the earlier origin';end if;
    perform ${decide('corrected_batch','invalidated','Source withdrawn')};
    if jsonb_array_length(${view('clock_timestamp()')})<>0 then raise exception 'Retired version was resurrected';end if;
    insert into history_review_proof values('withdrawn',
      public.aps_demand_import_read(${f},clock_timestamp(),null,(corrected_batch->>'id')::uuid));
    month_batch:=${stage(monthly)};
    perform ${decide('month_batch','approved')};
    result:=${view('clock_timestamp()')};
    if jsonb_array_length(result)<>6
      or (select count(*) from jsonb_array_elements(result) row where row->>'grain'='month')<>6
      or not exists(select from jsonb_array_elements(result) row where row->>'state'='zero' and row->>'demand'='0')
      or not exists(select from jsonb_array_elements(result) row where row->>'state'='missing' and row->>'demand' is null)
      or not exists(select from jsonb_array_elements(result) row where row->>'state'='censored' and row->>'demand' is null and row->>'quantity'='30')
      or not exists(select from jsonb_array_elements(result) row where row->>'state'='exceptional' and row->>'demand'='20')
      or not exists(select from jsonb_array_elements(result) row where row->>'state'='unknown' and row->>'demand' is null)
      or not exists(select from jsonb_array_elements(result) row where row->>'state'='positive' and row->>'demand'='12')
    then raise exception 'Observation grain or state changed %',result;end if;
    result:=public.aps_demand_import_read(${f},null,null,(month_batch->>'id')::uuid);
    if result->>'fileHash' is null or jsonb_array_length(result->'decisions')<>1 or result->'setup'->>'attested'<>'true' then
      raise exception 'Approval provenance missing';end if;
  end$verify$;
  reset role;
  do $accounting$begin
    if (${counts}) is distinct from (select snapshot from history_unchanged) then
      raise exception 'Import touched operational records';
    end if;
  end$accounting$;
  select 'PASS ${installed?'installed schema':'guarded DDL'} and populated native, import, authorization and accounting checks';
  ${reviewArg>0?"select jsonb_object_agg(stage,evidence) from history_review_proof;":""}
  rollback;`);
assert.match(result,/^PASS/);
assert.equal(sql(`begin read only;${guard}
  select jsonb_build_array(last_value,to_regclass('private.aps_demand_import_rows') is null)
  from private.production_order_number_seq;rollback;`),before);
console.log(result.split(/\r?\n/)[0]);
if(reviewArg>0){
  assert.ok(installed);
  const data=JSON.parse(result.split(/\r?\n/).at(-1));
  fs.writeFileSync(process.argv[reviewArg+1],JSON.stringify(data,null,2));
}

if(installed){
  // The marked synthetic spreadsheet cannot be staged live. Retain both SQL
  // sessions inside rollback while exercising the installed approval lock.
  const open=()=>{
    const process=spawn(path.join(cfg.bin,'psql.exe'),pgArgs,{windowsHide:true,env:pgEnv});
    const output={out:'',error:''};
    process.stdout.setEncoding('utf8').on('data',part=>{output.out+=part;});
    process.stderr.setEncoding('utf8').on('data',part=>{output.error+=part;});
    const completion=new Promise((resolve,reject)=>{
      process.on('error',reject);process.on('close',resolve);
    });
    return {process,output,completion};
  };
  const until=async(predicate,what)=>{
    for(let attempts=0;attempts<40;attempts++){
      if(predicate())return;
      await delay(100);
    }
    throw Error(what);
  };
  const holder=open(),waiter=open();
  const marker='aps-demand-rollback-'+randomUUID();
  const auth=`set local role authenticated;do $actor$begin ${actor(owner)} end$actor$;`;
  try{
    holder.process.stdin.write(`begin;${guard}${auth}
      select ${stage(earlier)} as draft \\gset
      select public.aps_demand_import_decide(${f},(:'draft'::jsonb->>'id')::uuid,
        :'draft'::jsonb->>'token','approved','Rollback lock holder');
      select 'HELD:'||:'draft';\n`);
    await until(()=>holder.output.out.includes('HELD:')||holder.output.error,'Approval session did not get the lock');
    assert.equal(holder.output.error,'');
    const receipt=JSON.parse(holder.output.out.split(/\r?\n/).find(line=>line.startsWith('HELD:')).slice(5));
    waiter.process.stdin.write(`begin;${guard}
      set local application_name=${quote(marker)};set local lock_timeout='8s';${auth}
      do $waiter$begin
        perform public.aps_demand_import_decide(${f},${uuid(receipt.id)},${quote(receipt.token)},'approved','Rollback waiter');
        raise exception 'Waiter approved an absent draft';
      exception when serialization_failure then
        if sqlerrm<>'historyReviewChanged' then raise;end if;
      end$waiter$;
      select 'WAITED_AND_REJECTED';rollback;\n`);
    await until(()=>sql(`begin read only;${guard}select count(*) from pg_stat_activity
      where application_name=${quote(marker)} and lower(wait_event)='advisory';rollback;`)==='1',
    'Did not observe the second approval waiting on the factory advisory lock');
    holder.process.stdin.end('rollback;\n');
    assert.equal(await holder.completion,0,holder.output.error);
    await until(()=>waiter.output.out.includes('WAITED_AND_REJECTED')||waiter.output.error,'Approval waiter did not finish');
    assert.equal(waiter.output.error,'');
    waiter.process.stdin.end();
    assert.equal(await waiter.completion,0,waiter.output.error);
    const residue=sql(`begin read only;${guard}select count(*) from private.aps_demand_import_batches
      where id=${uuid(receipt.id)};rollback;`);
    assert.equal(residue,'0');
    console.log('PASS two-session installed approval lock and stale waiter rejection. Both sessions rolled back.');
  }finally{
    for(const session of [holder,waiter])if(!session.process.stdin.writableEnded)session.process.stdin.end('rollback;\n');
  }
}
