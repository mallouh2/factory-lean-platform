// Canonical local only. The draft DDL, observations and all fixture rows always roll back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {databaseGuard,quote,verifyDatabase} from './production-recording-full-app/local-policy.mjs';
import {evaluateFrozenChangeover,qualificationEvidenceStatus} from '../src/utils/changeover-qualification.mjs';
import {resolveAdvisoryChangeover} from '../src/utils/changeover-activation.mjs';
import {changeoverGovernanceResponse} from '../src/utils/changeover-governance.mjs';
import {createChangeoverEstimateHandler} from '../supabase/functions/aps-changeover-estimate/handler.mjs';
import {processChangeoverJobs} from '../src/utils/changeover-worker.mjs';
import {writeChangeoverOwnerReview} from './render-aps-changeover-owner-review.mjs';

const runtime=JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\ufeff/,''));
assert.equal(runtime.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(runtime.databaseHost,'127.0.0.1');
assert.equal(runtime.databasePort,29719);
assert.equal(runtime.database,'factory_lean_quality_local');
assert.equal(path.resolve(runtime.root).toLowerCase(),path.resolve('D:/FactoryLean/Preview/review-20261108').toLowerCase());
assert.equal(path.resolve(runtime.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const migration='20261130053739_aps_phase_1c_qualification_evidence.sql';
const directory=path.join(import.meta.dirname,'../supabase/migrations');
const appliedHashes={
  '20261129091402_aps_phase_1c_changeover_foundation.sql':'b0c67dbcdd42b1925d7bb28422906633a74424e8064b4c251b7beee0bf7bef95',
  '20261129101125_aps_phase_1c_evidence_capture.sql':'68da3812d4a9dd928002778690d43ccfe7b33ed16c3ff1c3253a210cc4c4d165',
  '20261129102617_aps_phase_1c_evidence_readers.sql':'ce2cdad148d5c0485186ed5e4248bea1bfb4dc0bbb2de1e1e3f2c437855d5f11',
  '20261129105141_aps_phase_1c_capture_recipe_alias.sql':'b06a9836e7b13caac6f913b6db9ecfc252ddafcde9c5349228385816d2ed4c27',
  '20261129110047_aps_phase_1c_measured_scrap.sql':'e74f70cb31bbe558f35aea7d89bee871d42f551bd6e9e18d0d83c954128b5bd6',
  '20261130051210_aps_phase_1c_engineering_governance.sql':'680c915464063f7f0de52fe07e938da3abe059d3371a47a2880d715346ccf20b',
};
function verifyHashes() {
  for(const [file,hash] of Object.entries(appliedHashes))
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(directory,file))).digest('hex'),hash,file);
  assert.equal(createHash('sha256').update(fs.readFileSync(path.join(directory,migration))).digest('hex'),
    'a14053fe9ff745fb07870ce1500eda33956994c12a125f776af00f462910ea89',migration);
}
verifyHashes();
const bytes=fs.readFileSync(path.join(directory,migration));
const hash=createHash('sha256').update(bytes).digest('hex');
assert.equal(hash,'a14053fe9ff745fb07870ce1500eda33956994c12a125f776af00f462910ea89');
const installed=process.argv.includes('--installed');
const apply=process.argv.includes('--apply');
const lifecycleInstalled=process.argv.includes('--lifecycle-installed');
const lifecycleApply=process.argv.includes('--lifecycle-apply');
const lifecycle=process.argv.includes('--lifecycle-trial')||lifecycleInstalled||lifecycleApply;
assert.ok(!(installed&&apply));
assert.ok(!lifecycle||installed&&!apply);
const lifecycleFile='20261130060102_aps_phase_1c_estimate_lifecycle.sql';
const lifecycleBytes=lifecycle?fs.readFileSync(path.join(directory,lifecycleFile)):null;
const lifecycleHash='944b2179a82e18c49e9874ff1adad48813c159b8266ecf6fd3b822e844743236';
if(lifecycle) assert.equal(createHash('sha256').update(lifecycleBytes).digest('hex'),lifecycleHash);
assert.ok(!(lifecycleInstalled&&lifecycleApply));
const lifecycleSql=lifecycleBytes&&!lifecycleInstalled?lifecycleBytes.toString('utf8').replace(/^begin;/i,'').replace(/commit;\s*$/i,''):'';
assert.doesNotMatch(lifecycleSql,/^\s*(commit|rollback)\b/im);
const learningApply=process.argv.includes('--learning-apply');
const learningInstalled=process.argv.includes('--learning-installed');
const learning=learningApply||learningInstalled||process.argv.includes('--learning-trial');
const learningFile='20261130075843_aps_phase_1c_learning_and_planning.sql';
const learningBytes=learning?fs.readFileSync(path.join(directory,learningFile)):null;
const learningHash='bf4e6a2eeeac8d514df580dc3ba8378306e4fd78f17ea1c6085c28f95f79b991';
assert.ok(!learning||lifecycleInstalled);
assert.ok(!(learningApply&&learningInstalled));
if(learning) assert.equal(createHash('sha256').update(learningBytes).digest('hex'),learningHash);
const learningSql=learningBytes&&!learningInstalled?learningBytes.toString('utf8').replace(/^begin;/i,'').replace(/commit;\s*$/i,''):'';
assert.doesNotMatch(learningSql,/^\s*(commit|rollback)\b/im);
const configurationApply=process.argv.includes('--configuration-read-apply');
const configurationInstalled=process.argv.includes('--configuration-read-installed');
const configurationTrial=configurationApply||configurationInstalled||process.argv.includes('--configuration-read-trial');
const ownerReview=process.argv.includes('--write-owner-review');
assert.ok(!ownerReview||configurationInstalled);
const configMigration='20261130084726_aps_phase_1c_engineering_configuration_read.sql';
const configHash='d0a7c581298f195b70fd973942d6759c88578fcf4813127444a57461586f7496';
assert.ok(!configurationTrial||learningInstalled);
assert.ok(!(configurationApply&&configurationInstalled));
const configBytes=configurationTrial?fs.readFileSync(path.join(directory,configMigration)):null;
if(configurationTrial) assert.equal(createHash('sha256').update(configBytes).digest('hex'),configHash);
const configSQL=configurationTrial&&!configurationInstalled?configBytes.toString('utf8').replace(/^begin;/i,'').replace(/commit;\s*$/i,''):'';
assert.doesNotMatch(configSQL,/^\s*(commit|rollback)\b/im);
const ddl=bytes.toString('utf8');
assert.match(ddl,/^begin;[\s\S]+commit;\s*$/i);
const trial=ddl.replace(/^begin;/i,'').replace(/commit;\s*$/i,'');
assert.doesNotMatch(trial,/^\s*(commit|rollback)\b/im);
const guard=databaseGuard(runtime);
const {factory,owner,viewer}=runtime.context;
const f=quote(factory);
const auth=user=>`set local request.jwt.claim.sub to ${quote(user)};set local role authenticated;`;
const begin=`begin;${guard}set local lock_timeout='15s';set local statement_timeout='20s';`;
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
function connection(name) {
  const proc=spawn(path.join(runtime.bin,'psql.exe'),[
    '-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',runtime.database,
    '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose',
  ],{env:{...env,PGAPPNAME:name},windowsHide:true});
  let stdout='',stderr='';
  const done=new Promise((resolve,reject)=>{
    proc.on('error',reject);
    proc.stdout.on('data',chunk=>{stdout+=chunk;});
    proc.stderr.on('data',chunk=>{stderr+=chunk;});
    proc.on('close',code=>resolve({code,stdout,stderr}));
  });
  return {proc,done,output:()=>stdout};
}
async function checked(script,name='aps-qualification-rollback') {
  const client=connection(name);
  client.proc.stdin.end(script);
  const {code,stdout,stderr}=await client.done;
  assert.equal(code,0,stderr);
  return stdout.trim().split(/\r?\n/);
}
const [identity]=await checked(`begin read only;${guard}
  select json_build_object('host',inet_server_addr(),'port',inet_server_port(),'database',current_database(),
    'data',current_setting('data_directory'),'cluster',(pg_control_system()).system_identifier::text);rollback;`);
verifyDatabase(runtime,JSON.parse(identity));
assert.equal(JSON.parse(identity).cluster,'7705305281178211340');

const fingerprint=String.raw`begin isolation level repeatable read read only;
  ${guard}
  select format('select json_build_array(%L,count(*),md5(coalesce(string_agg(h,%L order by h),%L))) from (select md5(to_jsonb(t)::text) h from %I.%I t) s;',
    schemaname||'.'||tablename,'','',schemaname,tablename)
  from pg_tables where schemaname in ('public','private','auth')
    ${installed?'':"and tablename not in ('aps_changeover_qualification_protocol','aps_changeover_qualification_snapshot')"}
    ${lifecycleInstalled?'':"and tablename not in ('aps_changeover_lifecycle_requests','aps_changeover_estimate_invalidations')"}
    and tablename not in ('aps_changeover_jobs','aps_changeover_configuration_attestations')
  order by schemaname,tablename
  \gexec
  rollback;`;
const absence=`select to_regclass('private.aps_changeover_qualification_protocol') is null
  and to_regclass('private.aps_changeover_qualification_snapshot') is null
  and not exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like 'aps_changeover_qualification_%');`;
const lifecycleAbsent=`select to_regclass('private.aps_changeover_lifecycle_requests') is null
  and to_regprocedure('public.aps_changeover_estimate_publish(uuid,uuid,uuid,text,bigint,uuid,jsonb)') is null;`;
const learningAbsent=`select to_regclass('private.aps_changeover_jobs') is null
  and to_regclass('private.aps_changeover_configuration_attestations') is null
  and to_regprocedure('public.aps_changeover_plan_advisory(uuid,uuid,integer)') is null;`;
if(learning) assert.deepEqual(await checked(`begin read only;${guard}${learningAbsent}rollback;`),[learningInstalled?'f':'t']);
const configCatalog=`select count(*) from pg_proc where oid in
  (to_regprocedure('public.aps_changeover_configuration_read(uuid,uuid)'),to_regprocedure('public.aps_changeover_matrix_read(uuid,integer)'));`;
if(configurationTrial) assert.deepEqual(await checked(`begin read only;${guard}${configCatalog}rollback;`),[configurationInstalled?'2':'0']);
const pristine=installed?'f':'t';
assert.deepEqual(await checked(`begin read only;${guard}${absence}rollback;`),[pristine]);
if(lifecycle) {
  assert.deepEqual(await checked(`begin read only;${guard}${lifecycleAbsent}rollback;`),[lifecycleInstalled?'f':'t']);
  assert.deepEqual(await checked(`begin read only;${guard}
    select count(*) from pg_tables where schemaname='private' and rowsecurity and tablename in
      ('aps_changeover_qualification_protocol','aps_changeover_qualification_snapshot','aps_changeover_estimate','aps_changeover_adoption');
    select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
      and p.proname in ('aps_changeover_qualification_read','aps_changeover_qualification_freeze','aps_changeover_qualification_seal')
      and has_function_privilege('authenticated',p.oid,'execute') and not has_function_privilege('anon',p.oid,'execute');rollback;`),['4','3']);
}
assert.deepEqual(await checked(`begin read only;${guard}
  select count(*) from pg_tables where schemaname='private' and rowsecurity and tablename in
    ('aps_changeover_settings','aps_changeover_context','aps_changeover_rule','aps_changeover_policy',
      'aps_changeover_observation','aps_changeover_time_bindings','aps_changeover_time_sources',
      'aps_changeover_scrap_bindings','aps_changeover_governance_requests');
  select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
    and p.proname in ('aps_changeover_governance_read','aps_changeover_governance_save','aps_changeover_learning_read')
    and has_function_privilege('authenticated',p.oid,'execute') and not has_function_privilege('anon',p.oid,'execute');
  select count(*) from pg_event_trigger where evtenabled<>'D';rollback;`),['9','3','0']);
const before=await checked(fingerprint);
const sequenceState=`begin read only;${guard}
  select json_build_array(last_value,is_called) from private.production_order_number_seq;rollback;`;
const previousSequence=learning?await checked(sequenceState):null;
const [metadata]=await checked(`begin read only;${guard}
  select json_build_object('item',(select id from public.production_orders where factory_id=f.id order by id limit 1),
    'planned',(select json_build_object('product',o.product_id,'unit',o.unit,'recipe',b.id)
      from public.production_orders o join public.bom_versions b on (b.factory_id,b.product_id)=(o.factory_id,o.product_id)
      where o.factory_id=f.id and o.request_id is not null order by o.id,b.version desc limit 1),
    'demo',f.is_demo,'category',(select category_id from public.work_centers where factory_id=f.id and not archived order by id limit 1),
    'foreign',(select x.id from public.factories x where x.id<>f.id and not exists(select from public.memberships m
      where m.factory_id=x.id and m.user_id=${quote(owner)}) order by x.id limit 1),
    'settings',(select coalesce(max(revision),0) from private.aps_changeover_settings where factory_id=f.id),
    'policy',(select coalesce(max(version),0) from private.aps_changeover_policy where factory_id=f.id and metric='scrap'))
    from public.factories f where id=${f};rollback;`);
const meta=JSON.parse(metadata);
assert.ok(meta.demo&&meta.item&&meta.category&&meta.foreign);
const policy=meta.policy+1;
const ids=Object.fromEntries(['line','center','context','newEpoch','standard','standardRequest','freeze','seal','other',
  'before','after','splitRequest','beforeProduct','beforeRecipe','beforeAttestation','afterAttestation','zero','active','finished',
  'originLine','transferItem','transferRequest','transferOriginRun','transferDestinationRun']
  .map(key=>[key,randomUUID()]));
const q=key=>quote(ids[key]);
const epoch='qualification-fixture-'+ids.context;
const instant=offset=>`(transaction_timestamp()+interval '${offset}')`;
const cutoff=instant('4 seconds');
const end=instant('5 seconds');
const precise='0.125000000000000000000001';
const baseline='0.250000000000000000000001';
const freezeDraft=`jsonb_build_object('baseline',${quote(baseline)},'baseline_reference','Controlled baseline',
  'reason','Synthetic test of frozen evidence', 'groups',jsonb_build_array(
    jsonb_build_object('id','training','from',${instant('-11 minutes')},'until',${instant('-6 minutes')}),
    jsonb_build_object('id','shared','from',${instant('-6 minutes')},'until',${instant('-4 minutes')}),
    jsonb_build_object('id','validation-a','from',${cutoff},'until',${instant('4.2 seconds')}),
    jsonb_build_object('id','validation-b','from',${instant('4.2 seconds')},'until',${instant('4.4 seconds')}),
    jsonb_build_object('id','shared','from',${instant('4.4 seconds')},'until',${instant('4.9 seconds')})))`;
const review=`'{"assumptions_verified":true,"precision_verified":true,"holdout_trials_independent":true,"reason":"Controlled model replay"}'::jsonb`;
const freeze=({request='freeze',expected=0,version=policy,input=freezeDraft,site=f}={})=>
  `public.aps_changeover_qualification_freeze(${site},${q('context')},'scrap',${q(request)},${expected},${version},${input})`;
const seal=(request='seal',input=review)=>`public.aps_changeover_qualification_seal(${f},${q('context')},'scrap',${q(request)},1,${input})`;
const read=(site=f)=>`public.aps_changeover_qualification_read(${site},${q('context')},'scrap',1)`;
const governance=(context='context')=>`public.aps_changeover_governance_read(${f},${q(context)})`;
const rejects=(expression,code)=>`do $$begin perform ${expression};raise exception 'expected ${code}';
  exception when sqlstate '${code}' then null;end$$;`;
const publish=(metric='scrap',evaluation={},request=randomUUID(),site=f,actor=owner,revision=1)=>
  `public.aps_changeover_estimate_publish(${site},${quote(actor)},${q('context')},${quote(metric)},${revision},
    ${quote(request)},${quote(JSON.stringify(evaluation))}::jsonb)`;
const service='reset role;set local role service_role;';
if(learning) assert.ok(meta.planned?.recipe);
const plannedContext=(recipe,product=quote(meta.planned?.product))=>`jsonb_build_object('product_id',${product}::uuid,'recipe_revision_id',${recipe}::uuid)`;
const plannedAdvice=(revision=1,factoryId=f)=>`public.aps_changeover_plan_advisory(${factoryId},${q('after')},${revision})`;
const configurationRead=(factoryId=f,item='after')=>`public.aps_changeover_configuration_read(${factoryId},${q(item)})`;
const attest=(item,recipe,request,expected=0)=>
  `public.aps_changeover_attest_configuration(${f},${q(item)},${q('line')},null,1,${expected},${recipe},
    'Fixture',${quote(epoch)},'Controlled tooling and recipe',${q(request)})`;
// PostgreSQL nextval is not rolled back. A transactional sequence restart gives
// the controlled orders a temporary number stream and restores it on rollback.
const planningFixture=()=>`
  alter sequence private.production_order_number_seq restart with 9000000000000000;
  insert into public.products(id,factory_id,code,name,unit)
    values(${q('beforeProduct')},${f},${quote('QUAL-'+ids.beforeProduct.slice(0,8))},'Controlled split predecessor',${quote(meta.planned.unit)});
  insert into public.bom_versions(id,factory_id,product_id,version,batch_quantity,output_unit)
    select ${q('beforeRecipe')},factory_id,${q('beforeProduct')},1,batch_quantity,output_unit
    from public.bom_versions b where (factory_id,id)=(${f},${quote(meta.planned.recipe)});
  insert into public.work_center_capabilities(factory_id,work_center_id,product_id,rate,rate_unit)
    values(${f},${q('center')},${quote(meta.planned.product)},120,${quote(meta.planned.unit)}),
      (${f},${q('center')},${q('beforeProduct')},120,${quote(meta.planned.unit)});
  insert into public.production_requests(id,factory_id,code,name,priority)
    values(${q('splitRequest')},${f},'','Controlled split production requirement','normal');
  insert into public.production_orders(id,factory_id,product_id,code,status,target_quantity,unit,line_id,start_time,expected_finish,request_id)
    values(${q('before')},${f},${q('beforeProduct')},${quote('QUAL-'+ids.before.slice(0,8))},'planned',150,${quote(meta.planned.unit)},
       ${q('line')},${instant('2 days')},${instant('2 days 1 hour')},${q('splitRequest')}),
      (${q('after')},${f},${quote(meta.planned.product)},${quote('QUAL-'+ids.after.slice(0,8))},'planned',150,${quote(meta.planned.unit)},
       ${q('line')},${instant('2 days 1 hour')},${instant('2 days 2 hours')},${q('splitRequest')});
  insert into public.production_plan_revisions(factory_id,item_id,revision_no,event,after_line_id,after_start,after_finish)
    select factory_id,id,1,'initial',line_id,start_time,expected_finish from public.production_orders where id in (${q('before')},${q('after')})
    on conflict (factory_id,item_id,revision_no) do nothing;
  ${auth(owner)}
  select 'planUnknown:'||${plannedAdvice()}::text;
  ${rejects(plannedAdvice(1,quote(meta.foreign)),'42501')}
  select 'verifiedBefore:'||${attest('before',q('beforeRecipe'),'beforeAttestation')}::text;
  select 'verifiedAfter:'||${attest('after',quote(meta.planned.recipe),'afterAttestation')}::text;
  select 'verifiedReplay:'||${attest('after',quote(meta.planned.recipe),'afterAttestation')}::text;
  ${rejects(attest('after',quote(meta.planned.recipe),'other'),'40001')}
  ${configurationTrial?`
    select 'configurationRead:'||${configurationRead()}::text;
    ${rejects(configurationRead(quote(meta.foreign)),'42501')}
    ${rejects(configurationRead(f,'other'),'P0002')}
    reset role;${auth(viewer)}${rejects(configurationRead(),'42501')}
    reset role;set local role anon;${rejects(configurationRead(),'42501')}`:''}
  reset role;`;

// The draft function itself waits on the already-installed factory lock. Only the
// trial session can see its uncommitted DDL. Stale writers/retries run below in SQL.
const holder=connection('aps-qualification-lock-holder');
const waiterName='aps-qual-waiter-'+ids.context;
let waiter;
async function waitUntil(predicate,attempts=100) {
  for(let i=0;i<attempts;i++) {
    if(await predicate()) return;
    await sleep(25);
  }
  throw new Error('Expected two-session lock was not observed');
}
try {
  holder.proc.stdin.write(`${begin}select 1 from public.factories where id=${f} for update;select 'HELD';\n`);
  await waitUntil(()=>holder.output().includes('HELD'));
  waiter=connection(waiterName);
  waiter.proc.stdin.end(`${begin}${installed?'':trial}${lifecycleSql}${lifecycle?service:auth(owner)}
    ${rejects(lifecycle?publish():freeze({input:"'{}'::jsonb"}),'22023')}rollback;`);
  await Promise.race([waitUntil(async()=> (await checked(`select exists(select from pg_stat_activity where application_name=${quote(waiterName)}
    and cardinality(pg_blocking_pids(pid))>0);`))[0]==='t'),waiter.done.then(result=>{
      throw new Error(`Waiter exited before the lock check. ${result.stderr}`);
    })]);
  holder.proc.stdin.end('rollback;');
  for(const result of await Promise.all([holder.done,waiter.done])) assert.equal(result.code,0,result.stderr);
  console.log(`PASS two sessions: ${lifecycle?'draft publication':installed?'installed qualification':'draft qualification'} writer waits on the existing factory lock.`);
} finally {
  if(!holder.proc.stdin.writableEnded) holder.proc.stdin.end('rollback;');
  await holder.done;
  if(waiter) await waiter.done;
}

const makeFixtureRows=rows=>rows.map(([label,offset,lag,kg])=>({label,offset,lag,kg,occurrence:randomUUID(),event:randomUUID(),
  before:randomUUID(),after:randomUUID(),entry:randomUUID()}));
const fixtureRows=makeFixtureRows([
  ['train1','-10 minutes','0 seconds',precise],['train2','-9 minutes','0 seconds','0.25'],['train3','-8 minutes','0 seconds','0.375'],
  ['sharedTrain','-5 minutes','0 seconds','0.5'],['missing','-1 minute','0 seconds','0.5'],
  ['late','-570 seconds','574.1 seconds','0.5'],['hold1','4.000001 seconds','0 seconds','0.25'],
  ['hold2','4.25 seconds','0 seconds','0.375'],['sharedHold','4.5 seconds','0 seconds','0.5'],
  ['demo','4.6 seconds','0 seconds','0.5'],['lateHold','4.7 seconds','0.5 seconds','0.5'],
  ['stale','4.8 seconds','0 seconds','0.5'],
]);
const byLabel=Object.fromEntries(fixtureRows.map(row=>[row.label,row]));
const seedSources=(fixture,table,at,captureDemo=false)=>`
  create temp table ${table}(label text, observed timestamptz, recorded timestamptz, kg numeric,
    occurrence uuid, event uuid, predecessor uuid, successor uuid, entry uuid) on commit drop;
  insert into ${table} values ${fixture.map(row=>`(${quote(row.label)},${at(row.offset)},
    ${at(row.offset)}+interval '${row.lag}',${quote(row.kg)},${quote(row.occurrence)},${quote(row.event)},
    ${quote(row.before)},${quote(row.after)},${quote(row.entry)})`).join(',')};
  insert into private.production_execution_runs(id,factory_id,item_id,line_id,started_at,ended_at,state,planned,effective_start,effective_finish,recorded_before)
  select r.id,${f},${quote(meta.item)},${q('line')},v.observed+r.starts,v.observed+r.ends,'FINISHED','{}',
    v.observed+r.starts,v.observed+r.ends,'{}' from ${table} v
  cross join lateral (values(v.predecessor,interval '-30 seconds',interval '-2 seconds'),
    (v.successor,interval '1 second',interval '10 seconds')) r(id,starts,ends);
  insert into public.downtime_events(id,factory_id,work_center_id,started_at,ended_at,stop_nature,planned_activity,created_by,approved_by,approved_at)
  select event,${f},${q('center')},observed-${lifecycle?`make_interval(secs=>(trunc(kg,6)+1)::double precision)`:`interval '1 second'`},
    observed,'planned','changeover',${quote(owner)},${quote(owner)},observed
    from ${table};
  insert into private.aps_changeover_time_bindings(factory_id,occurrence_id,context_id,predecessor_run,successor_run,recorded_by)
  select ${f},occurrence,${q('context')},predecessor,successor,${quote(owner)} from ${table};
  insert into private.aps_changeover_time_sources(factory_id,occurrence_id,event_id)
  select ${f},occurrence,event from ${table};
  insert into private.aps_changeover_observation(factory_id,context_id,occurrence_id,metric,revision,observed_at,recorded_at,
    source_kind,evidence,eligible,value,precision,recorded_by)
  select ${f},${q('context')},occurrence,'time',1,observed,recorded,'derived',jsonb_build_object(
    'projection',private.aps_changeover_time_evidence(${f},occurrence),'site_evidence',
    ${lifecycle?"case label when 'demo' then 'demonstration' else 'operational' end":"'demonstration'"}),
    ${lifecycle?"label<>'demo',trunc(kg,6)+1":"false,1"},0.001,${quote(owner)}
    from ${table};
  insert into public.production_entries(id,factory_id,order_id,line_id,produced,good_quantity,scrap_quantity,effective_good,effective_scrap,
    original_scrap_kg,effective_scrap_kg,original_startup_kg,effective_startup_kg,created_by)
  select entry,${f},${quote(meta.item)},${q('line')},0,0,0,0,0,5,5,1,1,${quote(owner)} from ${table};
  insert into private.aps_changeover_scrap_bindings(factory_id,occurrence_id,entry_id,downtime_id,measurement_ref)
  select ${f},occurrence,entry,event,'CONTROLLED-'||occurrence from ${table} ${captureDemo?"where label<>'demo'":''};
  -- Branch coverage only. These generated records leave no persisted plant evidence.
  insert into private.aps_changeover_observation(factory_id,context_id,occurrence_id,metric,revision,observed_at,recorded_at,
    source_kind,evidence,eligible,value,precision,recorded_by)
  select ${f},${q('context')},occurrence,'scrap',1,observed,recorded,'measured',jsonb_build_object(
    'site_evidence',case label when 'demo' then 'demonstration' else 'operational' end,
    'basis',private.aps_changeover_scrap_basis(${f},occurrence,entry,event)),label<>'demo',kg,0.000000000000000000000001,${quote(owner)}
    from ${table} ${captureDemo?"where label<>'demo'":''};
  ${captureDemo?`${auth(owner)}select 'capturedDemo:'||public.aps_changeover_capture_scrap(${f},
    ${quote(byLabel.demo.occurrence)},${quote(randomUUID())},0,${quote(byLabel.demo.entry)},${quote(byLabel.demo.event)},
    'Controlled operational intake fixture',0.5,0.001,true,0,0,true,'Controlled demo capture through the installed workflow')::text;
    reset role;`:''}
  do $$begin if exists(select from private.aps_changeover_observation where factory_id=${f} and context_id=${q('context')}
      and metric='scrap' and (evidence->'basis' is null or evidence->'basis'='null'::jsonb))
    then raise exception 'Missing physical evidence in synthetic fixture';end if;end$$;`;

const scenario=`${begin}${installed?'':trial}${lifecycleSql}${learningSql}${configSQL}
  insert into public.production_lines(id,factory_id,name,code)
    values(${q('line')},${f},'Qualification rollback fixture',${quote('QUAL-'+ids.line.slice(0,8))});
  insert into public.work_centers(id,factory_id,line_id,name,code,category_id,dependency_mode,impact_scope)
    values(${q('center')},${f},${q('line')},'Qualification rollback equipment',${quote('QUAL-'+ids.center.slice(0,8))},
      ${quote(meta.category)},'blocking','whole_line');
  insert into private.aps_changeover_context(factory_id,id,line_id,predecessor,successor,equipment_revision,epoch)
    values(${f},${q('context')},${q('line')},${learning?plannedContext(q('beforeRecipe'),q('beforeProduct')):"'{\"recipe\":\"A\"}'"},
      ${learning?plannedContext(quote(meta.planned?.recipe)):"'{\"recipe\":\"B\"}'"},'Fixture',${quote(epoch)}),
      (${f},${q('newEpoch')},${q('line')},'{"recipe":"A"}','{"recipe":"B"}','Fixture',${quote(epoch+'-next')});
  ${auth(owner)}
  select public.aps_changeover_settings_save(${f},${meta.settings},${q('line')},false,'manual',false,90,null,null);
  select public.aps_changeover_governance_save(${f},${q('standardRequest')},'standard','scrap',0,
    jsonb_build_object('id',${q('standard')},'context_id',${q('context')},'coverage',jsonb_build_array('purge'),
      'value',${quote(precise)},'effective_at',${instant(learning?'10 days':'1 day')},'reason','Synthetic precise value'));
  reset role;
  insert into private.aps_changeover_policy(factory_id,version,metric,epoch,train_through,validate_through,confidence,
    min_training,min_holdout,absolute_error,maximum_mae,maximum_baseline_deterioration,approved_by)
  values(${f},${policy},'scrap',${quote(epoch)},${cutoff},${end},0.9,3,2,1,1,1,${quote(owner)});
  ${auth(owner)}
  select 'governance:'||${governance()}::text;
  select 'newEpoch:'||${governance('newEpoch')}::text;
  ${rejects(freeze({input:`(${freezeDraft})||'{"baseline":0.25}'::jsonb`}), '22023')}
  ${rejects(freeze({input:`(${freezeDraft})||jsonb_build_object('groups',(${freezeDraft})->'groups'||((${freezeDraft})->'groups'->0))`}), '22023')}
  ${rejects(freeze({version:policy+1}),'40001')}
  ${rejects(freeze({site:quote(meta.foreign)}),'42501')}${rejects(read(quote(meta.foreign)),'42501')}
  select 'frozen:'||${freeze()}::text;
  /* PAUSE:FREEZE */
  select 'freezeReplay:'||${freeze()}::text;
  ${rejects(freeze({request:'other'}),'40001')}${rejects(freeze({expected:1}),'40001')}
  select 'open:'||${read()}::text;
  ${rejects(seal(),'22023')}
  reset role;${auth(viewer)}
  ${rejects(read(),'42501')}${rejects(freeze(),'42501')}${rejects(seal(),'42501')}
  reset role;set local role anon;${rejects(read(),'42501')}reset role;
  do $$begin
    if has_table_privilege('authenticated','private.aps_changeover_qualification_snapshot','select')
      or has_table_privilege('authenticated','private.aps_changeover_qualification_protocol','insert')
      or has_function_privilege('service_role','public.aps_changeover_qualification_seal(uuid,uuid,text,uuid,bigint,jsonb)','execute')
      or (select count(*) from pg_tables where schemaname='private' and tablename in
        ('aps_changeover_qualification_protocol','aps_changeover_qualification_snapshot') and rowsecurity)<>2
    then raise exception 'Qualification permissions changed';end if;end$$;
  insert into public.user_permissions(factory_id,user_id,module,action)
  values(${f},${quote(viewer)},'lean','view'),(${f},${quote(viewer)},'lean_standards','edit') on conflict do nothing;
  ${auth(viewer)}select 'engineeringOnly:'||${governance()}::text;${rejects(freeze(),'42501')}reset role;
  insert into private.aps_changeover_policy(factory_id,version,metric,epoch,train_through,validate_through,confidence,
    min_training,min_holdout,absolute_error,maximum_mae,maximum_baseline_deterioration,approved_by)
  values${lifecycle?'':`(${f},${policy+1},'scrap',${quote(epoch)},${cutoff},${instant('1 day')},0.9,3,2,1,1,1,${quote(owner)}),`}
    (${f},${policy+1},'time',${quote(epoch)},${cutoff},${end},0.9,3,2,1,1,1,${quote(owner)});
  ${auth(owner)}
  ${lifecycle?'':rejects(freeze({request:'other',expected:1,version:policy+1}),'22023')}
  ${rejects(freeze({request:'other',version:policy+1}).replace("'scrap'","'time'"),'22023')}
  select ${freeze({request:'other',version:policy+1,input:`(${freezeDraft})||'{"baseline":"1.250001"}'::jsonb`}).replace("'scrap'","'time'")};
  reset role;
  select pg_sleep(greatest(0,extract(epoch from ${end}-clock_timestamp())+0.4));
  ${seedSources(fixtureRows,'fixture_qualification',instant,lifecycleInstalled)}
  update public.production_entries set effective_scrap_kg=5.125 where id=${quote(byLabel.stale.entry)};
  ${auth(owner)}
  select 'sealed:'||${seal()}::text;
  /* PAUSE:SEAL */
  select 'sealReplay:'||${seal()}::text;
  ${rejects(seal('other'),'40001')}${rejects(seal('seal',`(${review})||'{"precision_verified":false}'::jsonb`),'40001')}
  select 'result:'||${read()}::text;
  select 'currentEvidence:'||public.aps_changeover_learning_read(${f},${q('context')})::text;
  select ${seal('other').replace("'scrap'","'time'")};
  select 'duration:'||${read().replace("'scrap'","'time'")}::text;
  ${learning?`reset role;${planningFixture()}${auth(owner)}`:''}
  /* PAUSE:LIFECYCLE */
  ${rejects('(select count(*) from private.aps_changeover_qualification_snapshot)','42501')}
  reset role;
  update public.production_entries set effective_scrap_kg=5.25 where id=${quote(byLabel.train1.entry)};
  ${auth(owner)}
  select 'liveCorrection:'||((select value from jsonb_array_elements(public.aps_changeover_learning_read(${f},${q('context')})->'observations')
    where value->>'id'=${quote(byLabel.train1.occurrence)} and value->>'metric'='scrap')->>'current');
  select 'afterCorrection:'||${read()}::text;
  select 'correctedEvidence:'||public.aps_changeover_learning_read(${f},${q('context')})::text;
  select 'settings:'||public.aps_changeover_settings_read(${f})::text;
  /* PAUSE:CORRECTED */
  rollback;`;

async function installedScenario() {
  const first=connection('aps-qual-installed-winner');
  const contenders=[];
  const sections=scenario.split(/\/\* PAUSE:(?:FREEZE|SEAL) \*\//);
  assert.equal(sections.length,3);
  async function compete(marker,expression) {
    await Promise.race([waitUntil(()=>first.output().includes(marker),400),first.done.then(result=>{throw new Error(result.stderr);})]);
    const label='aps-qual-compete-'+randomUUID();
    const competitor=connection(label);
    contenders.push(competitor);
    competitor.proc.stdin.end(`${begin}${auth(owner)}${rejects(expression,'P0002')}rollback;`);
    await waitUntil(async()=>(await checked(`select exists(select from pg_stat_activity where application_name=${quote(label)}
      and cardinality(pg_blocking_pids(pid))>0);`))[0]==='t');
  }
  try {
    first.proc.stdin.write(sections[0]+'\n');
    await compete('frozen:',freeze({request:'other'}));
    first.proc.stdin.write(sections[1]+'\n');
    await compete('sealed:',seal('other'));
    first.proc.stdin.end(sections[2]);
    const [winner,...others]=await Promise.all([first.done,...contenders.map(client=>client.done)]);
    for(const result of [winner,...others]) assert.equal(result.code,0,result.stderr);
    console.log('PASS competing calls to the installed freeze and seal RPCs waited, then refused rolled-back evidence.');
    return winner.stdout.trim().split(/\r?\n/);
  } finally {
    if(!first.proc.stdin.writableEnded) first.proc.stdin.end('rollback;');
    await Promise.all([first.done,...contenders.map(client=>client.done)]);
  }
}
async function lifecycleScenario() {
  const client=connection('aps-lifecycle-populated-trial');
  let contender;
  const [start,pastCorrection,finish]=scenario.split(/\/\* PAUSE:(?:LIFECYCLE|CORRECTED) \*\//);
  const row=key=>JSON.parse(client.output().split(/\r?\n/).find(line=>line.startsWith(key+':')).slice(key.length+1));
  const waitFor=tag=>Promise.race([waitUntil(()=>{
    try { row(tag); return true; } catch { return false; }
  },900),client.done.then(result=>{throw new Error(result.stderr);})]);
  const scrapKey="current_setting('aps.trial_scrap_key')";
  const timeKey="current_setting('aps.trial_time_key')";
  const priorTimeKey="current_setting('aps.trial_prior_time_key')";
  const decide=(action,metric,revision,key='null',request=randomUUID())=>`public.aps_changeover_estimate_decide(${f},${q('context')},${quote(metric)},
    ${revision},${quote(request)},${quote(action)},${key},'Controlled lifecycle review')`;
  const advisory=`public.aps_changeover_estimate_advisory(${f},${q('context')})`;
  const history=metric=>`public.aps_changeover_estimate_history(${f},${q('context')},'${metric}')`;
  const setting=(mode,revision,automatic=false,timePolicy=policy+1,scrapPolicy=policy)=>`select public.aps_changeover_settings_save(${f},${revision},${q('line')},true,
    '${mode}',${automatic},90,${automatic?timePolicy:'null'},${automatic?scrapPolicy:'null'});`;
  let workerRead=0;
  const sqlValue=async(expression,prefix=service,suffix='')=>{
    const tag='worker-'+(++workerRead);
    client.proc.stdin.write(`${prefix}select '${tag}:'||to_jsonb(${expression})::text;${suffix}\n`);
    await waitFor(tag);
    return row(tag);
  };
  const claim="public.aps_changeover_claim_jobs(20)";
  const popJobs=async(metric)=>{
    const jobs=await sqlValue(claim);
    const target=jobs.find(job=>job.context_id===ids.context&&job.metric===metric);
    assert.ok(target,`No pending ${metric} job for the controlled transition`);
    return {jobs,target};
  };
  const complete=(lease,result={},retry=false)=>sqlValue(`public.aps_changeover_finish_job(${quote(lease)},${quote(JSON.stringify(result))}::jsonb,${retry})`);
  async function runLearning(metric,group) {
    let outcome;
    assert.equal(await processChangeoverJobs({
      claim:async()=>[group.target],
      read:lease=>sqlValue(`public.aps_changeover_read_job(${quote(lease)})`),
      publish:async(job,actor,revision,evaluation)=>{
        assert.equal(actor,owner);
        outcome=await sqlValue(publish(metric,evaluation,job.request_id,f,actor,Number(revision)));
        return outcome;
      },
      finish:async(...args)=>assert.equal(await complete(...args),'complete'),
    }),1);
    assert.ok(outcome,`Worker did not publish ${metric}`);
    for(const job of group.jobs.filter(job=>job!==group.target)) await complete(job.lease);
    return outcome;
  }
  try {
    client.proc.stdin.write(start+'\n\\echo qualification-ready\n');
    await waitFor(learning?'verifiedReplay':'duration');
    const scrap=evaluateFrozenChangeover(row('result'));
    const time=evaluateFrozenChangeover(row('duration'));
    assert.equal(scrap.state,'qualified');
    assert.equal(time.state,'qualified');
    let off;
    if(learning) {
      assert.equal(row('planUnknown').state,'configurationUnverified');
      assert.deepEqual(row('verifiedAfter'),row('verifiedReplay'));
      await sqlValue('true',`${rejects(claim,'42501')}reset role;`);
      const abandoned=await popJobs('scrap');
      assert.deepEqual(await sqlValue(claim),[]);
      const expired=abandoned.jobs.map(job=>quote(job.lease)).join(',');
      await sqlValue('true',`reset role;update private.aps_changeover_jobs set lease_until=clock_timestamp()-interval '1 second'
        where lease in (${expired});`);
      assert.equal(await complete(abandoned.target.lease),'expired');
      const restarted=await popJobs('scrap');
      assert.equal(restarted.target.request_id,abandoned.target.request_id);
      assert.notEqual(restarted.target.lease,abandoned.target.lease);
      assert.equal(await complete(restarted.target.lease,{state:'retry'},true),'retry');
      assert.ok(!(await sqlValue(claim)).some(job=>job.request_id===restarted.target.request_id));
      await sqlValue('true',`reset role;update private.aps_changeover_jobs set ready_at=clock_timestamp()
        where (factory_id,context_id,metric)=(${f},${q('context')},'scrap');`);
      const retried=await popJobs('scrap');
      assert.equal(retried.target.request_id,restarted.target.request_id);
      off=await runLearning('scrap',{target:retried.target,jobs:[...retried.jobs,...restarted.jobs.filter(job=>job!==restarted.target)]});
      assert.equal(off.published,true);
      assert.equal(off.adopted,false);
      await sqlValue('true',`reset role;${auth(owner)}`);
    }
    const id=learning?(await sqlValue(`(select request_id from private.aps_changeover_jobs where (factory_id,context_id,metric)=(${f},${q('context')},'scrap'))`,'reset role;',auth(owner))):randomUUID();
    const adoptRequest=randomUUID();
    const initial=publish('scrap',scrap,id);
    const edgeInput={factory,context:ids.context,metric:'scrap',revision:'1',request:id};
    const edgeRequest=body=>new Request('http://127.0.0.1/fixture',{
      method:'POST',headers:{authorization:'Bearer fixture-user','content-type':'application/json'},body:JSON.stringify(body),
    });
    const requests=[];
    const handler=createChangeoverEstimateHandler({url:'http://127.0.0.1',key:'fixture-public',service:'fixture-private',fetch:async(url,init)=>{
      const route=new URL(url).pathname;
      requests.push(route);
      if(route==='/auth/v1/user') return Response.json({id:owner,email_confirmed_at:'2026-01-01'});
      if(route==='/rest/v1/rpc/aps_changeover_qualification_read') return Response.json(row('result'));
      assert.equal(route,'/rest/v1/rpc/aps_changeover_estimate_publish');
      assert.equal(init.headers.authorization,'Bearer fixture-private');
      assert.deepEqual(JSON.parse(init.body).p_evaluation,scrap);
      client.proc.stdin.write(`${rejects(initial,'42501')}${service}select 'publishedOff:'||${initial}::text;\n`);
      await waitFor('publishedOff');
      return Response.json(row('publishedOff'));
    }});
    assert.equal((await handler(edgeRequest({...edgeInput,p_evaluation:{state:'qualified'}}))).status,400);
    assert.deepEqual(requests,[]);
    assert.equal((await handler(edgeRequest(edgeInput))).status,200);
    assert.equal(requests.length,3);
    if(lifecycleInstalled) {
      const name='aps-lifecycle-race-'+randomUUID();
      contender=connection(name);
      contender.proc.stdin.end(`${begin}${service}${rejects(initial,'40001')}rollback;`);
      await Promise.race([waitUntil(async()=>(await checked(`select exists(select from pg_stat_activity
        where application_name=${quote(name)} and cardinality(pg_blocking_pids(pid))>0);`))[0]==='t'),
        contender.done.then(result=>{throw new Error(`Publication contender exited before waiting. ${result.stderr}`);})]);
    }
    const protectedRule=randomUUID();
    const standard=`public.aps_changeover_governance_save(${f},${quote(randomUUID())},'standard','time',0,jsonb_build_object(
      'id',${quote(protectedRule)},'context_id',${q('context')},'coverage',jsonb_build_array('purge'),
      'value','180','effective_at',clock_timestamp()+interval '50 milliseconds','until_at',clock_timestamp()+interval '350 milliseconds',
      'reason','Synthetic engineering protection'))`;
    const freshStart="current_setting('aps.trial_fresh_start')::timestamptz";
    const freshAt=offset=>`(${freshStart}+interval '${offset}')`;
    const freshEnd=freshAt('1 second');
    const freshRows=makeFixtureRows([['fresh1','0.1 seconds','0 seconds','0.25'],['fresh2','0.3 seconds','0 seconds','0.375']]);
    const freshProtocol=`jsonb_build_object('baseline','1.25','baseline_reference','Controlled prospective baseline','reason','New validation window',
      'groups',jsonb_build_array(jsonb_build_object('id','training','from',${instant('-12 minutes')},'until',${instant('-7 minutes')}),
      jsonb_build_object('id','fresh A','from',${freshStart},'until',${freshAt('0.2 seconds')}),
      jsonb_build_object('id','fresh B','from',${freshAt('0.2 seconds')},'until',${freshEnd})))`;
    client.proc.stdin.write(`
      ${rejects(publish('scrap',scrap,randomUUID(),quote(meta.foreign)),'42501')}
      ${rejects(publish('scrap',scrap,randomUUID(),f,viewer),'42501')}
      ${rejects(publish('scrap',{...scrap,evidence:[]}), '22023')}
      ${rejects(publish('scrap',{...scrap,state:'learning'}),'22023')}
      select 'publishReplay:'||${initial}::text;
      select 'deduplicated:'||${publish('scrap',scrap)}::text;
      ${rejects(publish('scrap',{...scrap,statistics:{...scrap.statistics,mean:100}},id),'40001')}
      do $$begin perform set_config('aps.trial_scrap_key',${initial}->>'id',true);end$$;
      reset role;${auth(owner)}
      select 'advisoryOff:'||${advisory}::text;
      ${learning?`select 'planOff:'||${plannedAdvice()}::text;`:''}
      ${configurationTrial?`
        select 'matrixOff:'||public.aps_changeover_matrix_read(${f},0)::text;
        select 'matrixEmpty:'||public.aps_changeover_matrix_read(${f},1)::text;
        ${rejects(`public.aps_changeover_matrix_read(${f},5)`,'22023')}
        ${rejects(`public.aps_changeover_matrix_read(${quote(meta.foreign)},0)`,'42501')}`:''}
      ${rejects(decide('adopt','scrap',0,scrapKey),'22023')}
      ${setting('assisted',meta.settings+1)}
      select 'manualAdopt:'||${decide('adopt','scrap',0,scrapKey,adoptRequest)}::text;
      select 'manualReplay:'||${decide('adopt','scrap',0,scrapKey,adoptRequest)}::text;
      ${rejects(decide('adopt','scrap',0,scrapKey),'40001')}
      select ${decide('reassess','scrap',1)};
      select 'held:'||${advisory}::text;
      select 'restored:'||${decide('rollback','scrap',2,scrapKey)}::text;
      ${learning?`select 'planScrapOnly:'||${plannedAdvice()}::text;`:''}
      ${setting('automatic',meta.settings+2,true,policy+1,'null')}
      select 'workerActivation:'||to_jsonb(true)::text;
    `);
    await waitFor('workerActivation');
    if(learning) {
      const activation=await runLearning('time',await popJobs('time'));
      assert.equal(activation.adopted,true);
      await sqlValue('true',`${service}select 'automatic:'||${quote(JSON.stringify(activation))}::jsonb::text;`);
    }
    client.proc.stdin.write(`
      ${service}
      ${learning?'':`select 'automatic:'||${publish('time',time)}::text;`}
      do $$begin perform set_config('aps.trial_prior_time_key',${publish('time',time)}->>'id',true);end$$;
      reset role;${auth(owner)}
      select 'timeOnly:'||${advisory}::text;
      ${learning?`select 'planTimeOnly:'||${plannedAdvice()}::text;`:''}
      ${configurationTrial?`select 'matrixPartial:'||public.aps_changeover_matrix_read(${f},0)::text;`:''}
      ${setting('automatic',meta.settings+3,true)}
      select 'both:'||${advisory}::text;
      ${learning?`
        select 'planBoth:'||${plannedAdvice()}::text;
        select 'planStale:'||${plannedAdvice(2)}::text;
        savepoint planned_zero;
        select public.aps_changeover_governance_save(${f},${quote(randomUUID())},'standard','time',0,jsonb_build_object(
          'id',${q('zero')},'context_id',${q('context')},'coverage',jsonb_build_array('whole_transition'),
          'value','0','effective_at',${instant('1 day')},'reason','Controlled approved zero setup'));
        select 'planZero:'||${plannedAdvice()}::text;
        rollback to planned_zero;
        savepoint planned_actual;
        reset role;
        insert into private.production_execution_runs(id,factory_id,item_id,line_id,started_at,ended_at,state,planned,effective_start,effective_finish,recorded_before)
          values(${q('finished')},${f},${q('before')},${q('line')},clock_timestamp()-interval '1 second',statement_timestamp(),'FINISHED',
            '{}',clock_timestamp()-interval '1 second',statement_timestamp(),'{}');
        ${auth(owner)}
        select 'actualUnknown:'||${plannedAdvice()}::text;
        select public.aps_changeover_attest_configuration(${f},${q('before')},${q('line')},${q('finished')},
          0,1,${q('beforeRecipe')},'Fixture',${quote(epoch)},'Controlled completed equipment state',${quote(randomUUID())});
        select 'actualKnown:'||${plannedAdvice()}::text;
        ${configurationTrial?`select 'actualConfiguration:'||${configurationRead(f,'before')}::text;`:''}
        rollback to planned_actual;
        savepoint planned_transfer;
        reset role;
        update public.production_orders set status='cancelled' where (factory_id,id)=(${f},${q('before')});
        insert into public.production_lines(id,factory_id,name,code)
          values(${q('originLine')},${f},'Controlled transfer origin',${quote('QUAL-'+ids.originLine.slice(0,8))});
        insert into public.production_requests(id,factory_id,code,name,priority)
          values(${q('transferRequest')},${f},'','Controlled alternate-line predecessor','normal');
        insert into public.production_orders(id,factory_id,product_id,code,status,target_quantity,unit,line_id,start_time,expected_finish,request_id)
          values(${q('transferItem')},${f},${q('beforeProduct')},'','planned',150,${quote(meta.planned.unit)},${q('originLine')},
            statement_timestamp()-interval '4 seconds',statement_timestamp(),${q('transferRequest')});
        insert into private.production_execution_runs(id,factory_id,item_id,line_id,started_at,ended_at,state,planned,effective_start,effective_finish,recorded_before)
          select x.id,${f},${q('transferItem')},x.line,statement_timestamp()+x.starts,statement_timestamp()+x.ends,
            x.state,'{}',statement_timestamp()+x.starts,statement_timestamp()+x.ends,'{}' from (values
              (${q('transferOriginRun')}::uuid,${q('originLine')}::uuid,interval '-4 seconds',interval '-2 seconds','INTERRUPTED'),
              (${q('transferDestinationRun')}::uuid,${q('line')}::uuid,interval '-2 seconds',interval '0 seconds','FINISHED')
            ) x(id,line,starts,ends,state);
        ${auth(owner)}
        select 'transferUnknown:'||${plannedAdvice()}::text;
        select public.aps_changeover_attest_configuration(${f},${q('transferItem')},${q('line')},${q('transferDestinationRun')},
          0,0,${q('beforeRecipe')},'Fixture',${quote(epoch)},'Controlled destination equipment state',${quote(randomUUID())});
        select 'transferKnown:'||${plannedAdvice()}::text;
        rollback to planned_transfer;
        savepoint planned_continuous;
        reset role;
        insert into private.production_execution_runs(id,factory_id,item_id,line_id,started_at,state,planned,effective_start,effective_finish,recorded_before)
          values(${q('active')},${f},${q('after')},${q('line')},clock_timestamp(),'ACTIVE','{}',clock_timestamp(),clock_timestamp()+interval '1 hour','{}');
        ${auth(owner)}
        select 'planContinuous:'||${plannedAdvice()}::text;
        rollback to planned_continuous;`:''}
      select set_config('aps.trial_fresh_start',(clock_timestamp()+interval '3 seconds')::text,true);
      select public.aps_changeover_governance_save(${f},${quote(randomUUID())},'policy','time',${policy+1},jsonb_build_object(
        'epoch',${quote(epoch)},'train_through',${freshStart},'validate_through',${freshEnd},'confidence',0.9,
        'min_training',3,'min_holdout',2,'absolute_error',1,'maximum_mae',1,'maximum_baseline_deterioration',1,
        'reason','Controlled new policy and independent holdout'));
      ${setting('automatic',meta.settings+4,true,policy+2)}
      select 'priorPolicy:'||${advisory}::text;
      select public.aps_changeover_qualification_freeze(${f},${q('context')},'time',${quote(randomUUID())},1,${policy+2},${freshProtocol});
      select pg_sleep(greatest(0,extract(epoch from ${freshEnd}-clock_timestamp())+0.2));
      reset role;${seedSources(freshRows,'fixture_qualification_fresh',freshAt)}${auth(owner)}
      select public.aps_changeover_qualification_seal(${f},${q('context')},'time',${quote(randomUUID())},2,${review});
      select 'fresh:'||public.aps_changeover_qualification_read(${f},${q('context')},'time',2)::text;
      \\echo holdout-ready
    `);
    await waitFor('fresh');
    const fresh=evaluateFrozenChangeover(row('fresh'));
    assert.equal(fresh.state,'qualified',fresh.reason);
    let nextPublication;
    if(learning) nextPublication=await runLearning('time',await popJobs('time'));
    const latestPublish=publish('time',fresh,randomUUID(),f,owner,2);
    const supersession=learning?`${quote(JSON.stringify(nextPublication))}::jsonb`:latestPublish;
    client.proc.stdin.write(`
      ${service}
      select 'supersession:'||${supersession}::text;
      do $$begin perform set_config('aps.trial_time_key',${supersession}->>'id',true);end$$;
      reset role;${auth(owner)}
      select 'bothAfter:'||${advisory}::text;
      ${rejects(decide('rollback','time',2,priorTimeKey),'40001')}
      select ${standard};select pg_sleep(0.12);
      select 'protected:'||${advisory}::text;
      ${rejects(decide('rollback','time',2,timeKey),'22023')}
      select pg_sleep(0.36);
      select ${decide('invalidate','time',2,timeKey)};
      select 'invalidated:'||${advisory}::text;
      select 'timeHistory:'||${history('time')}::text;
      ${rejects(decide('rollback','time',3,timeKey),'40001')}
      ${learning?`
        reset role;
        do $$begin
          perform private.aps_changeover_enqueue(${f},${q('context')},'scrap');
          perform private.aps_changeover_enqueue(${f},${q('context')},'scrap');
        end$$;
        select 'pendingAfterReplay:'||to_jsonb(count(*))::text from private.aps_changeover_jobs
          where (factory_id,context_id,metric)=(${f},${q('context')},'scrap') and completed<generation;
        ${service}
        select set_config('aps.trial_inflight',lease,true) from (
          select x->>'lease' lease from jsonb_array_elements(${claim}) x
          where x->>'context_id'=${q('context')}::text and x->>'metric'='scrap'
        ) j;
        reset role;${auth(owner)}`:''}
      ${pastCorrection}
      select 'correctedAdvisory:'||${advisory}::text;
      ${learning?`select 'planCorrected:'||${plannedAdvice()}::text;`:''}
      ${configurationTrial?`select 'matrixCorrected:'||public.aps_changeover_matrix_read(${f},0)::text;`:''}
      ${learning?`
        ${service}
        select 'supersededRead:'||public.aps_changeover_read_job(current_setting('aps.trial_inflight')::uuid)::text;
        select 'supersededFinish:'||to_jsonb(public.aps_changeover_finish_job(current_setting('aps.trial_inflight')::uuid,'{}',false))::text;
        reset role;${auth(owner)}`:''}
      ${rejects(decide('rollback','scrap',3,scrapKey),'40001')}
      ${service}${rejects(publish('scrap',scrap),'40001')}reset role;
      insert into public.production_entry_corrections(factory_id,entry_id,previous_good,previous_scrap,corrected_good,
        corrected_scrap,created_by,request_id,reason)
        values(${f},${quote(byLabel.train1.entry)},0,0,0,0,${quote(owner)},${quote(randomUUID())},'Controlled posting correction');
      update public.production_entries set effective_scrap_kg=5 where id=${quote(byLabel.train1.entry)};
      ${auth(owner)}select 'restoredQuantity:'||${advisory}::text;reset role;
      insert into private.aps_changeover_policy(factory_id,version,metric,epoch,train_through,validate_through,confidence,
        min_training,min_holdout,absolute_error,maximum_mae,maximum_baseline_deterioration,approved_by)
        values(${f},${policy+1},'scrap',${quote(epoch)},${instant('1 day')},${instant('2 days')},0.9,3,2,1,1,1,${quote(owner)});
      ${auth(owner)}select 'policyChanged:'||${advisory}::text;
      select ${decide('rollback','scrap',3)};
      select 'baseline:'||${advisory}::text;
      select 'scrapHistory:'||${history('scrap')}::text;
      reset role;
      select 'counts:'||jsonb_build_array((select count(*) from private.aps_changeover_estimate where (factory_id,context_id)=(${f},${q('context')})),
        (select count(*) from private.aps_changeover_adoption where (factory_id,context_id)=(${f},${q('context')})))::text;
      ${finish}`);
    client.proc.stdin.end();
    const result=await client.done;
    assert.equal(result.code,0,result.stderr);
    if(contender) {
      const competing=await contender.done;
      assert.equal(competing.code,0,competing.stderr);
      console.log('PASS simultaneous installed publication: the second valid request waited on the first and refused its rolled-back source.');
    }
    assert.equal(row('publishedOff').published,true);
    assert.equal(row('publishedOff').adopted,false);
    assert.deepEqual(row('publishReplay'),row('publishedOff'));
    assert.equal(row('deduplicated').id,row('publishedOff').id);
    assert.equal(row('deduplicated').published,false);
    assert.equal(row('advisoryOff').scrap.reason,'disabled');
    assert.deepEqual(row('manualAdopt'),row('manualReplay'));
    assert.equal(row('held').scrap.reason,'reassessment');
    assert.equal(row('restored').revision,'3');
    assert.equal(row('automatic').adopted,true);
    assert.equal(row('timeOnly').time.state,'active');
    assert.equal(row('timeOnly').scrap.reason,'policyChanged');
    assert.equal(row('both').time.state,'active');
    assert.equal(row('both').scrap.state,'active');
    assert.equal(row('priorPolicy').time.reason,'policyChanged');
    assert.equal(row('supersession').adopted,true);
    assert.notEqual(row('supersession').id,row('automatic').id);
    assert.equal(row('bothAfter').time.id,row('supersession').id);
    assert.equal(row('bothAfter').scrap.id,row('publishedOff').id);
    assert.equal(row('protected').time.reason,'engineeringStandard');
    assert.equal(row('protected').scrap.state,'active');
    assert.equal(row('invalidated').time.reason,'invalidated');
    assert.equal(row('invalidated').scrap.state,'active');
    assert.equal(row('correctedAdvisory').scrap.reason,'evidenceChanged');
    assert.equal(row('restoredQuantity').scrap.reason,'evidenceChanged');
    assert.equal(row('policyChanged').scrap.reason,'policyChanged');
    assert.equal(row('baseline').scrap.reason,'baseline');
    assert.equal(row('timeHistory').estimates[0].invalidation.actor_id,owner);
    assert.deepEqual(row('timeHistory').estimates.map(item=>item.qualification_revision),[2,1]);
    assert.equal(row('timeHistory').estimates[1].adoption_key,row('automatic').id);
    assert.deepEqual(row('scrapHistory').estimates[0].evaluation,scrap);
    assert.deepEqual(row('scrapHistory').decisions.map(item=>item.action),['rollback','rollback','suspend','adopt']);
    assert.deepEqual(row('counts'),[3,7]);
    if(learning) {
      assert.equal(row('planOff').state,'resolved');
      assert.equal(row('planOff').estimates.scrap.reason,'disabled');
      assert.equal(row('planScrapOnly').estimates.scrap.id,row('publishedOff').id);
      assert.equal(row('planScrapOnly').estimates.time.reason,'baseline');
      assert.equal(row('planTimeOnly').estimates.time.id,row('automatic').id);
      assert.equal(row('planTimeOnly').estimates.scrap.reason,'policyChanged');
      assert.equal(row('planBoth').estimates.time.source,'learned');
      assert.equal(row('planBoth').estimates.scrap.source,'learned');
      assert.equal(row('planStale').state,'planChanged');
      assert.equal(row('planZero').estimates.time.source,'engineering');
      assert.equal(row('planZero').estimates.time.value,'0');
      assert.equal(row('actualUnknown').state,'configurationUnverified');
      assert.equal(row('actualKnown').estimates.time.source,'learned');
      assert.equal(row('transferUnknown').state,'configurationUnverified');
      assert.equal(row('transferKnown').estimates.time.source,'learned');
      assert.notEqual(row('transferKnown').predecessor,row('planBoth').predecessor);
      assert.equal(row('planContinuous').state,'continuous');
      assert.equal(row('planCorrected').estimates.scrap.reason,'evidenceChanged');
      assert.equal(row('pendingAfterReplay'),1);
      assert.equal(row('supersededRead').state,'superseded');
      assert.equal(row('supersededFinish'),'superseded');
      console.log('PASS automatic Planning discovery from approved sequence and attested configuration: unknown, disabled, partial metrics, explicit engineering zero, continuous run, stale plan, and source-correction fallback.');
    }
    if(configurationTrial) {
      assert.equal(row('configurationRead').revision,'1');
      assert.equal(row('configurationRead').plan.revision,1);
      assert.ok(row('configurationRead').recipes.some(recipe=>recipe.id===meta.planned.recipe));
      assert.equal(row('configurationRead').history[0].reason,'Controlled tooling and recipe');
      assert.equal(row('configurationRead').history[0].actor_id,owner);
      assert.equal(row('actualConfiguration').revision,'2');
      assert.equal(row('actualConfiguration').runs[0].id,ids.finished);
      assert.equal(row('actualConfiguration').history[0].run_id,ids.finished);
      assert.deepEqual(row('matrixEmpty').rows,[]);
      assert.equal(row('matrixOff').rows.find(direction=>direction.id===ids.context).advice.time.reason,'disabled');
      assert.equal(row('matrixPartial').rows.find(direction=>direction.id===ids.context).advice.time.state,'active');
      assert.equal(row('matrixPartial').rows.find(direction=>direction.id===ids.context).advice.scrap.reason,'policyChanged');
      assert.equal(row('matrixCorrected').rows.find(direction=>direction.id===ids.context).advice.scrap.reason,'evidenceChanged');
      console.log('PASS draft configuration reader: populated plan, actual run, exact recipe options, current revision, actor lineage, denied/cross-factory and missing-order branches.');
      console.log('PASS draft matrix reader: populated disabled, partially active, corrected, out-of-range, cross-factory and empty-page cases.');
    }
    console.log('PASS trusted publication from evaluated sealed candidates, disabled learning, duplicate/stale requests, assisted and automatic adoption, supersession, manual protection, invalidation, current rollback, baseline rollback and policy changes.');
    if(learning) console.log('PASS installed-contract worker processing with Planning disabled, lease recovery after interruption, exclusive leases, stable request identity, and progressive automatic adoption.');
    return result.stdout.trim().split(/\r?\n/);
  } finally {
    if(!client.proc.stdin.writableEnded) client.proc.stdin.end('rollback;');
    await client.done;
    if(contender) await contender.done;
  }
}
const results=lifecycle?await lifecycleScenario():installed?await installedScenario():await checked(scenario);
const parsed=key=>JSON.parse(results.find(row=>row.startsWith(key+':')).slice(key.length+1));
assert.deepEqual(parsed('frozen'),parsed('freezeReplay'));
assert.deepEqual(parsed('sealed'),parsed('sealReplay'));
assert.equal(parsed('open').snapshot,null);
assert.equal(parsed('governance').standards[0].value,precise);
assert.equal(parsed('governance').standards[0].unit,'kg');
assert.equal(JSON.parse(JSON.stringify(changeoverGovernanceResponse(parsed('governance')))).standards[0].value,precise);
assert.deepEqual(changeoverGovernanceResponse({standards:[{value:Number(precise)}]}),{available:false});
assert.equal(parsed('newEpoch').policy_heads.scrap,String(policy));
assert.deepEqual(parsed('newEpoch').policies,[]);
assert.equal(parsed('engineeringOnly').policy_heads,null);
const result=parsed('result');
assert.equal(result.protocol.baseline,baseline);
assert.equal(result.protocol.unit,'kg');
assert.equal(result.protocol.policy_version,policy);
assert.equal(result.snapshot.actor_id,owner);
assert.equal(result.snapshot.observations.length,fixtureRows.length);
assert.equal(parsed('duration').protocol.unit,'s');
assert.equal(parsed('duration').protocol.baseline,'1.250001');
if(!lifecycle) assert.ok(parsed('duration').snapshot.observations.every(row=>!row.eligible));
const observations=new Map(result.snapshot.observations.map(row=>[row.id,row]));
const lookup=label=>observations.get(byLabel[label].occurrence);
assert.equal(lookup('train1').value,precise);
assert.equal(lookup('train1').precision,'0.000000000000000000000001');
assert.equal(lookup('hold1').sample,'validation');
for(const [label,reason] of Object.entries({sharedTrain:'groupOverlap',sharedHold:'groupOverlap',missing:'missingGroup',
  late:'lateTrainingEvidence',demo:'nonoperational',lateHold:'afterValidation',stale:'stale'})) {
  assert.equal(lookup(label).eligible,false,label);
  assert.equal(lookup(label).exclusion,reason,label);
}
if(lifecycleInstalled) assert.deepEqual(parsed('capturedDemo'),{revision:1,kg:'0.5',eligible:false});
assert.deepEqual(result.snapshot.observations.filter(row=>row.eligible).map(row=>row.sample),
  ['training','training','training','validation','validation']);
assert.equal(parsed('liveCorrection'),false);
assert.deepEqual(parsed('afterCorrection'),result);
const evaluation=evaluateFrozenChangeover(result);
assert.equal(evaluation.state,'qualified');
assert.equal(evaluation.evidence.length,5);
assert.deepEqual(evaluateFrozenChangeover(parsed('afterCorrection')),evaluation);
assert.deepEqual(qualificationEvidenceStatus(result,parsed('currentEvidence')),{state:'current'});
const corrected=qualificationEvidenceStatus(result,parsed('correctedEvidence'));
assert.deepEqual(corrected,{state:'reassessment',reason:'evidenceChanged'});
assert.deepEqual(qualificationEvidenceStatus(result,{complete:false}),{state:'reassessment',reason:'evidenceUnavailable'});
const advisory={enabled:true,mandatoryVerified:true,baselineSeconds:480,at:1,
  scrap:{id:'fixture',state:'active',fullCoverage:true,from:0,value:precise,evidenceStatus:corrected.state}};
assert.equal(resolveAdvisoryChangeover(advisory).scrapKg,null);
assert.equal(resolveAdvisoryChangeover({...advisory,scrap:{...advisory.scrap,evidenceStatus:'current'}}).scrapKg,precise);
assert.equal(parsed('settings').planning_enabled,lifecycle);
assert.equal(parsed('settings').automatic_opt_in,lifecycle);
const after=await checked(fingerprint);
if(learning) {
  assert.deepEqual(await checked(`begin read only;${guard}${learningAbsent}rollback;`),[learningInstalled?'f':'t']);
  assert.deepEqual(await checked(sequenceState),previousSequence);
  console.log(`PASS ${learningFile} ${createHash('sha256').update(learningBytes).digest('hex')}. ${learningInstalled?'Installed test records':'Draft objects and test records'} rolled back.`);
}
if(configurationTrial) {
  assert.deepEqual(await checked(`begin read only;${guard}${configCatalog}rollback;`),[configurationInstalled?'2':'0']);
  console.log(`PASS ${configMigration} ${configHash}. ${configurationInstalled?'Installed reads verified with rollback fixtures':'Read-only draft rolled back'}.`);
}
const rows=new Map(before.map(JSON.parse).map(row=>[row[0],row]));
const changed=after.map(JSON.parse).filter(row=>JSON.stringify(row)!==JSON.stringify(rows.get(row[0]))).map(row=>row[0]);
assert.equal(before.length,after.length);
assert.ok(changed.every(table=>['private.material_preparation_jobs','private.production_stock_reservations'].includes(table)),changed.join(', '));
assert.deepEqual(await checked(`begin read only;${guard}${absence}rollback;`),[pristine]);
if(lifecycle) {
  assert.deepEqual(await checked(`begin read only;${guard}${lifecycleAbsent}rollback;`),[lifecycleInstalled?'f':'t']);
  console.log(`PASS ${lifecycleFile} ${createHash('sha256').update(lifecycleBytes).digest('hex')}. ${lifecycleInstalled?'Fixtures':'Draft and fixtures'} rolled back.`);
}
verifyHashes();
console.log(`PASS ${migration} ${hash}.`);
console.log('PASS exact decimals, version heads, permission separation, factory isolation, stale revisions, retries, chronological and group exclusions, immutable replay after source correction and default-off settings.');
console.log(`Verified ${before.length} existing table fingerprints across rollback. Independent worker differences: ${changed.join(', ')||'none'}.`);
if(ownerReview) {
  writeChangeoverOwnerReview(path.join(import.meta.dirname,'../public/aps-phase-1c-review.html'),results,ids.context);
  console.log('Rendered the owner walkthrough from the installed rollback trial.');
}
if(configurationApply) {
  verifyHashes();
  for(const [file,expected] of [[lifecycleFile,lifecycleHash],[learningFile,learningHash],[configMigration,configHash]])
    assert.equal(createHash('sha256').update(fs.readFileSync(path.join(directory,file))).digest('hex'),expected,file);
  assert.deepEqual(await checked(sequenceState),previousSequence);
  assert.deepEqual(await checked(`begin read only;${guard}${configCatalog}rollback;`),['0']);
  const script=configBytes.toString('utf8').replace(/^begin;/i,()=>begin).replace(/commit;\s*$/i,
    "select 'MIGRATION_TX:'||txid_current()||':'||pg_current_wal_insert_lsn();commit;");
  console.log((await checked(script,'aps-configuration-read-approved-apply')).at(-1));
  const afterApply=await checked(fingerprint);
  const differences=afterApply.map(JSON.parse).filter(row=>JSON.stringify(row)!==JSON.stringify(rows.get(row[0]))).map(row=>row[0]);
  assert.equal(afterApply.length,before.length);
  assert.ok(differences.every(table=>['private.material_preparation_jobs','private.production_stock_reservations'].includes(table)),differences.join(', '));
  assert.deepEqual(await checked(sequenceState),previousSequence);
  assert.deepEqual(await checked(`begin read only;${guard}${configCatalog}
    select count(*) from pg_proc where oid in
      (to_regprocedure('public.aps_changeover_configuration_read(uuid,uuid)'),to_regprocedure('public.aps_changeover_matrix_read(uuid,integer)'))
      and provolatile='s' and has_function_privilege('authenticated',oid,'execute')
      and not has_function_privilege('anon',oid,'execute') and not has_function_privilege('service_role',oid,'execute');
    rollback;`),['2','2']);
  const installedReads=await checked(`begin read only;${guard}${auth(owner)}
    select public.aps_changeover_configuration_read(${f},
      (select id from public.production_orders where factory_id=${f} and code='PO-0000493'))->>'code';
    select jsonb_typeof(public.aps_changeover_matrix_read(${f},0)->'rows');rollback;`);
  assert.deepEqual(installedReads,['PO-0000493','array']);
  console.log(`Installed ${configMigration}; verified ${before.length} prior tables. Independent worker differences: ${differences.join(', ')||'none'}.`);
}
if(learningApply) {
  const approved=fs.readFileSync(path.join(directory,learningFile));
  assert.equal(createHash('sha256').update(approved).digest('hex'),learningHash);
  assert.equal(createHash('sha256').update(fs.readFileSync(path.join(directory,lifecycleFile))).digest('hex'),lifecycleHash);
  verifyHashes();
  assert.deepEqual(await checked(sequenceState),previousSequence);
  const script=approved.toString('utf8').replace(/^begin;/i,()=>begin).replace(/commit;\s*$/i,
    "select 'MIGRATION_TX:'||txid_current()||':'||pg_current_wal_insert_lsn();commit;");
  const output=await checked(script,'aps-learning-approved-apply');
  console.log(output.at(-1));
  const afterApply=await checked(fingerprint);
  const differences=afterApply.map(JSON.parse).filter(row=>JSON.stringify(row)!==JSON.stringify(rows.get(row[0]))).map(row=>row[0]);
  assert.equal(afterApply.length,before.length);
  assert.ok(differences.every(table=>['private.material_preparation_jobs','private.production_stock_reservations'].includes(table)),differences.join(', '));
  assert.deepEqual(await checked(sequenceState),previousSequence);
  assert.deepEqual(await checked(`begin read only;${guard}
    select count(*) from pg_tables where schemaname='private' and rowsecurity and tablename in
      ('aps_changeover_jobs','aps_changeover_configuration_attestations');
    select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
      and p.proname in ('aps_changeover_claim_jobs','aps_changeover_read_job','aps_changeover_finish_job')
      and has_function_privilege('service_role',p.oid,'execute') and not has_function_privilege('authenticated',p.oid,'execute');
    select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
      and p.proname in ('aps_changeover_attest_configuration','aps_changeover_plan_advisory')
      and has_function_privilege('authenticated',p.oid,'execute') and not has_function_privilege('anon',p.oid,'execute');
    select count(*) from private.aps_changeover_jobs;
    select count(*) from private.aps_changeover_configuration_attestations;
    select count(*) from private.aps_changeover_settings s where (s.planning_enabled or s.automatic_opt_in)
      and s.revision=(select max(t.revision) from private.aps_changeover_settings t where t.factory_id=s.factory_id);rollback;`),['2','3','2','0','0','0']);
  verifyHashes();
  console.log(`Installed ${learningFile}; verified ${before.length} prior tables. Independent worker differences: ${differences.join(', ')||'none'}.`);
}
if(learningInstalled&&process.argv.includes('--job-race')) {
  const fixture=quote(randomUUID());
  const one='public.aps_changeover_claim_jobs(1)';
  const currentJob=(metric)=>`(factory_id,context_id,metric)=(${f},${fixture},'${metric}')`;
  const winner=connection('aps-job-committing-winner');
  const ownedOutput=async()=>{
    await Promise.race([waitUntil(()=>winner.output().includes('CLAIMED:')),
      winner.done.then(result=>{throw new Error(result.stderr);})]);
    return JSON.parse(winner.output().trim().split('CLAIMED:').at(-1))[0];
  };
  try {
    await checked(`${begin}
      do $$begin if exists(select from private.aps_changeover_jobs where completed<generation)
        or not exists(select from public.factories where id=${f} and is_demo) then
          raise exception 'Synthetic claim trial requires an idle queue and verified local demo factory';end if;end$$;
      insert into private.aps_changeover_context(factory_id,id,line_id,predecessor,successor,equipment_revision,epoch)
      select ${f},${fixture},id,'{"fixture":"before"}','{"fixture":"after"}','Controlled queue only','CONTROLLED-QUEUE'
        from public.production_lines where factory_id=${f} and not archived order by id limit 1;
      select private.aps_changeover_enqueue(${f},${fixture},'time');
      select private.aps_changeover_enqueue(${f},${fixture},'time');
      select private.aps_changeover_enqueue(${f},${fixture},'scrap');commit;`);
    winner.proc.stdin.write(`${begin}${service}select 'CLAIMED:'||${one}::text;\n`);
    const first=await ownedOutput();
    const [other]=JSON.parse((await checked(`${begin}${service}`+
      `select ${one};commit;`,'aps-job-competing-claimer'))[0]);
    assert.equal(first.context_id,JSON.parse(fixture.replaceAll("'",'"')));
    assert.equal(other.context_id,first.context_id);
    assert.notEqual(first.metric,other.metric);
    assert.deepEqual(await checked(`${begin}${service}select ${one};rollback;`),['[]']);
    winner.proc.stdin.end('commit;');
    const committed=await winner.done;
    assert.equal(committed.code,0,committed.stderr);
    const finishJob=(job,retry)=>`public.aps_changeover_finish_job(${quote(job.lease)},'{"state":"controlled"}',${retry})`;
    assert.deepEqual(await checked(`${begin}${service}select ${finishJob(other,true)};commit;`),['retry']);
    assert.deepEqual(await checked(`${begin}${service}select ${one};rollback;`),['[]']);
    await checked(`${begin}update private.aps_changeover_jobs set lease_until=clock_timestamp()-interval '1 second'
      where ${currentJob(first.metric)} and lease=${quote(first.lease)};commit;`);
    const [recovered]=JSON.parse((await checked(`${begin}${service}select ${one};commit;`,'aps-job-restarted-claimer'))[0]);
    assert.equal(recovered.request_id,first.request_id);
    assert.notEqual(recovered.lease,first.lease);
    assert.deepEqual(await checked(`${begin}${service}select ${finishJob(first,false)};select ${finishJob(recovered,false)};commit;`),['expired','complete']);
    assert.deepEqual(await checked(`${begin}select generation from private.aps_changeover_jobs where ${currentJob('time')};rollback;`),['2']);
    console.log('PASS installed queue with a committed winner: independent claims, expiry, separate-session recovery, retry backoff, and duplicate delivery coalescing.');
  } finally {
    if(!winner.proc.stdin.writableEnded) winner.proc.stdin.end('rollback;');
    await winner.done;
    await checked(`${begin}
      delete from private.aps_changeover_jobs where (factory_id,context_id)=(${f},${fixture});
      delete from private.aps_changeover_context where (factory_id,id)=(${f},${fixture}) and epoch='CONTROLLED-QUEUE';
      select count(*) from private.aps_changeover_context where (factory_id,id)=(${f},${fixture});commit;`);
  }
}
if(learningInstalled&&process.argv.includes('--restart-worker')) {
  const processFile=path.join(runtime.root,'owned-processes-current.json');
  const workerPid=()=>JSON.parse(fs.readFileSync(processFile,'utf8')).changeoverLearning;
  const pid=workerPid();
  assert.ok(Number.isInteger(pid)&&pid>0);
  const inspect=spawnSync('powershell.exe',['-NoProfile','-Command',
    `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`],
    {encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(inspect.status,0);
  assert.match(inspect.stdout,/local-aps-changeover-worker\.mjs.*review-20261108.*runtime\.json.*--watch/i);
  const fixture=quote(randomUUID());
  const restart=()=>{
    const result=spawnSync(process.execPath,[
      path.join(import.meta.dirname,'../scripts/local-integrated-preview.mjs'),process.argv[2],'--learning-worker-only',
    ],{encoding:'utf8',windowsHide:true,timeout:15000});
    assert.equal(result.status,0,result.stderr);
    return workerPid();
  };
  process.kill(pid);
  try {
    await checked(`${begin}
      do $$begin if exists(select from private.aps_changeover_jobs where completed<generation)
        or not exists(select from public.factories where id=${f} and is_demo) then
          raise exception 'Synthetic restart trial requires an idle queue and verified local demo factory';end if;end$$;
      insert into private.aps_changeover_context(factory_id,id,line_id,predecessor,successor,equipment_revision,epoch)
      select ${f},${fixture},id,'{"fixture":"before"}','{"fixture":"after"}','Controlled restart only','CONTROLLED-RESTART'
        from public.production_lines where factory_id=${f} and not archived order by id limit 1;
      select private.aps_changeover_enqueue(${f},${fixture},'time');
      update private.aps_changeover_jobs set lease=gen_random_uuid(),leased_generation=generation,
        lease_until=clock_timestamp()+interval '2 seconds',attempts=1
        where (factory_id,context_id,metric)=(${f},${fixture},'time');
      commit;`);
    const restarted=restart();
    assert.notEqual(restarted,pid);
    await waitUntil(async()=>(await checked(`begin read only;${guard}
      select exists(select from private.aps_changeover_jobs where (factory_id,context_id,metric)=(${f},${fixture},'time')
        and completed=generation and attempts=2 and lease is null and result->>'state'='contextChanged');rollback;`))[0]==='t',1800);
    console.log(`PASS restarted canonical worker ${restarted} reclaimed and completed an expired controlled lease without publishing evidence.`);
  } finally {
    restart();
    await checked(`${begin}
      delete from private.aps_changeover_jobs where (factory_id,context_id)=(${f},${fixture});
      delete from private.aps_changeover_context where (factory_id,id)=(${f},${fixture}) and epoch='CONTROLLED-RESTART';commit;`);
  }
}
if(lifecycleApply) {
  const priorEstimates=before.map(JSON.parse).find(([table])=>table==='private.aps_changeover_estimate');
  assert.equal(priorEstimates[1],0,'Canonical estimates were expected to be empty before install');
  const approved=fs.readFileSync(path.join(directory,lifecycleFile));
  assert.equal(createHash('sha256').update(approved).digest('hex'),lifecycleHash);
  const script=approved.toString('utf8').replace(/^begin;/i,()=>begin).replace(/commit;\s*$/i,
    `select 'MIGRATION_TX:'||txid_current()||':'||pg_current_wal_insert_lsn();commit;`);
  const result=await checked(script,'aps-lifecycle-approved-apply');
  console.log(result.at(-1));
  const afterApply=await checked(fingerprint);
  assert.equal(afterApply.length,before.length);
  const changedAtInstall=afterApply.map(JSON.parse).filter(row=>JSON.stringify(row)!==JSON.stringify(rows.get(row[0]))).map(row=>row[0]);
  assert.ok(changedAtInstall.every(table=>['private.material_preparation_jobs','private.production_stock_reservations'].includes(table)),changedAtInstall.join(', '));
  assert.deepEqual(await checked(`begin read only;${guard}
    select has_function_privilege('service_role','public.aps_changeover_estimate_publish(uuid,uuid,uuid,text,bigint,uuid,jsonb)','execute')
      and not has_function_privilege('authenticated','public.aps_changeover_estimate_publish(uuid,uuid,uuid,text,bigint,uuid,jsonb)','execute');
    select count(*) from private.aps_changeover_lifecycle_requests;
    select count(*) from private.aps_changeover_estimate_invalidations;rollback;`),['t','0','0']);
  verifyHashes();
  console.log(`Verified ${before.length} prior table fingerprints across application. Worker-managed differences: ${changedAtInstall.join(', ')||'none'}.`);
}
if(apply) {
  // Execute only the approved statement bytes in a guarded, committing transaction.
  const output=await checked(`${begin}${trial}select 'MIGRATION_TX:'||txid_current()||':'||pg_current_wal_insert_lsn();commit;`,
    'aps-qualification-approved-apply');
  console.log(output.at(-1));
  const afterApply=await checked(fingerprint);
  const changedAtInstall=afterApply.map(JSON.parse).filter(row=>JSON.stringify(row)!==JSON.stringify(rows.get(row[0]))).map(row=>row[0]);
  assert.equal(afterApply.length,before.length);
  assert.ok(changedAtInstall.every(table=>['private.material_preparation_jobs','private.production_stock_reservations'].includes(table)),changedAtInstall.join(', '));
  assert.deepEqual(await checked(`begin read only;${guard}select count(*) from private.aps_changeover_qualification_protocol;
    select count(*) from private.aps_changeover_qualification_snapshot;rollback;`),['0','0']);
  verifyHashes();
  console.log(`Verified ${before.length} prior table fingerprints across application. Worker-managed differences: ${changedAtInstall.join(', ')||'none'}.`);
}
