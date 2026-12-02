// Explicit canonical preview test. All synthetic inputs and capture rows roll back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { databaseGuard, quote, verifyDatabase } from './production-recording-full-app/local-policy.mjs';

const file = process.argv[2];
assert.ok(file,'Pass the canonical preview runtime JSON explicitly');
const config = JSON.parse(fs.readFileSync(file,'utf8').replace(/^\ufeff/,''));
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(config.database,'factory_lean_quality_local');
assert.equal(path.resolve(config.root).toLowerCase(),path.resolve('D:/FactoryLean/Preview/review-20261108').toLowerCase());
assert.equal(path.resolve(config.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const {factory,owner,viewer} = config.context;
const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const names = ['line','machine','before','after','first','second','incomplete','maintenance','occurrence','request','revisionRequest','nextRecipe','lateRecipe'];
const ids = Object.fromEntries(names.map(key=>[key,randomUUID()]));
const as = value => `set local request.jwt.claim.sub to ${quote(value)};set local role authenticated;`;

function connect(name) {
  const proc = spawn(path.join(config.bin,'psql.exe'),['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture',
    '-d',config.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{env:{...env,PGAPPNAME:name},windowsHide:true});
  let stdout='',stderr='';
  const result = new Promise((resolve,reject)=>{
    proc.on('error',reject);
    proc.stdout.on('data',chunk=>{stdout+=chunk;});
    proc.stderr.on('data',chunk=>{stderr+=chunk;});
    proc.on('close',code=>resolve({code,stdout,stderr}));
  });
  return {proc,result,output:()=>stdout};
}
async function sql(script,name='aps-changeover-capture-check') {
  const client = connect(name);
  client.proc.stdin.end(script);
  return client.result;
}
async function checked(script) {
  const result = await sql(script);
  assert.equal(result.code,0,result.stderr);
  return result.stdout.trim().split(/\r?\n/);
}
const [identity] = await checked("select json_build_object('host',inet_server_addr(),'port',inet_server_port(),'database',current_database(),'data',current_setting('data_directory'));");
verifyDatabase(config,JSON.parse(identity));
const start = `begin;${databaseGuard(config)}set local statement_timeout='12s';set local lock_timeout='8s';`;
const [meta] = await checked(`${start}
  select json_build_object('item',o.id,'recipe',v.id,'product',o.product_id,'is_demo',f.is_demo,'existing',
    (select count(*) from private.aps_changeover_observation where factory_id=f.id),
    'center_category',(select w.category_id from public.work_centers w where w.factory_id=f.id and not w.archived order by w.id limit 1),
    'foreign',(select x.id from public.factories x where x.id<>f.id and not exists(
      select from public.memberships m where m.factory_id=x.id and m.user_id=${quote(owner)}
    ) order by x.id limit 1))
  from public.factories f join public.production_orders o on o.factory_id=f.id
  join public.bom_versions v on (v.factory_id,v.product_id)=(o.factory_id,o.product_id)
  join public.products p on (p.factory_id,p.id)=(o.factory_id,o.product_id)
  where f.id=${quote(factory)} and p.code='APS1B-PIPE' and v.created_at<now()-interval '2 hours'
  order by v.version desc,o.id limit 1;rollback;`);
const fixture = JSON.parse(meta);
assert.equal(fixture.is_demo,true);
assert.ok(fixture.center_category && fixture.foreign);
const f = quote(factory);
const actor = quote(owner);
const q = key=>quote(ids[key]);
const seed = `
  insert into public.production_lines(id,factory_id,name,code)
  values(${q('line')},${f},'APS 1C rollback fixture',${quote('APS-1C-'+ids.line.slice(0,8))});
  insert into public.work_centers(id,factory_id,line_id,name,code,category_id,dependency_mode,impact_scope)
  values(${q('machine')},${f},${q('line')},'APS 1C rollback machine',${quote('APS-1C-'+ids.machine.slice(0,8))},
    ${quote(fixture.center_category)},'blocking','whole_line');
  insert into private.production_execution_runs(id,factory_id,item_id,line_id,started_at,ended_at,state,planned,effective_start,effective_finish,recorded_before)
  select r.id,${f},${quote(fixture.item)},${q('line')},base+r.started,base+r.ended,'FINISHED','{}',base+r.started,base+r.ended,'{}'
  from (select date_trunc('second',transaction_timestamp())-interval '1 hour' as base) t
  cross join (values(${q('before')}::uuid,interval '-1 minute',interval '0'),(${q('after')}::uuid,interval '3 seconds',interval '1 minute'))r(id,started,ended);
  insert into public.bom_versions(id,factory_id,product_id,version,batch_quantity,created_at)
  select ${q('nextRecipe')},${f},${quote(fixture.product)},max(version)+1,1,date_trunc('second',transaction_timestamp())-interval '1 hour'+interval '2.5 seconds'
  from public.bom_versions where factory_id=${f} and product_id=${quote(fixture.product)};
  insert into public.bom_versions(id,factory_id,product_id,version,batch_quantity,created_at)
  select ${q('lateRecipe')},${f},${quote(fixture.product)},max(version)+1,1,transaction_timestamp()
  from public.bom_versions where factory_id=${f} and product_id=${quote(fixture.product)};
  insert into public.downtime_events(id,factory_id,work_center_id,started_at,ended_at,stop_nature,planned_activity,created_by,approved_by,approved_at)
  select d.id,${f},${q('machine')},base+d.started,base+d.ended,'planned',d.activity,${actor},${actor},base+interval '2 minutes'
  from (select date_trunc('second',transaction_timestamp())-interval '1 hour' as base) t
  cross join (values
    (${q('first')}::uuid,interval '0.125 seconds',interval '1.375 seconds','changeover'),
    (${q('second')}::uuid,interval '1 second',interval '2.25 seconds','changeover'),
    (${q('incomplete')}::uuid,interval '0.5 seconds',null::interval,'changeover'),
    (${q('maintenance')}::uuid,interval '0.5 seconds',interval '1 second','preventive_maintenance')
  )d(id,started,ended,activity);
`;
const current = `(select (public.aps_changeover_settings_read(${f})->>'revision')::bigint)`;
const settings = `select public.aps_changeover_settings_save(${f},${current},${q('line')},false,'manual',false,90,null,null);`;
const call = ({factoryId=factory,occurrence=ids.occurrence,request=ids.request,revision=0,
  before=ids.before,after=ids.after,recipe=fixture.recipe,events=[ids.first,ids.second],reason='Synthetic rollback validation'}={}) =>
  `public.aps_changeover_capture_time(${quote(factoryId)},${quote(occurrence)},${quote(request)},${revision},
  ${quote(before)},${quote(after)},${quote(recipe)},${q('nextRecipe')},array[${events.map(quote).join(',')}]::uuid[],
  'fixture-equipment','fixture-regime',0.001,${quote(reason)})`;
const read = (factoryId=factory) => `public.aps_changeover_capture_read(${quote(factoryId)},${q('occurrence')})`;
const reject = (expression,code) => `do $$begin perform ${expression};raise exception 'Expected SQLSTATE ${code}';
  exception when sqlstate '${code}' then null;end$$;`;
const proof = `select row_to_json(b) from private.aps_changeover_time_bindings b where b.occurrence_id=${q('occurrence')};`;
const verifyReaders = process.argv.includes('--readers');
const verifyLearning = verifyReaders || process.argv.includes('--learning-reader');
const verifyRecipeProjection = process.argv.includes('--recipe-projection');
const trialReaderFix = process.argv.includes('--trial-reader-fix');
const trialMeasuredScrap = process.argv.includes('--trial-measured-scrap');
const installedMeasuredScrap = process.argv.includes('--measured-scrap');
const sharedDraft = process.argv.includes('--shared-scrap-draft');
const sharedInstalled = process.argv.includes('--shared-scrap-installed');
const sharedScrap = sharedDraft || sharedInstalled;
const measureScrap = trialMeasuredScrap || installedMeasuredScrap || sharedScrap;
let trialSql = '';
if (trialReaderFix) {
  assert.ok(verifyReaders);
  const bytes = fs.readFileSync(path.join(import.meta.dirname,'../supabase/migrations/20261129105141_aps_phase_1c_capture_recipe_alias.sql'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'b06a9836e7b13caac6f913b6db9ecfc252ddafcde9c5349228385816d2ed4c27');
  trialSql = bytes.toString('utf8').replace(/^begin;\s*/i,'').replace(/commit;\s*$/i,'');
}
if (trialMeasuredScrap) {
  assert.ok(verifyReaders && !trialReaderFix);
  const bytes=fs.readFileSync(path.join(import.meta.dirname,'../supabase/migrations/20261129110047_aps_phase_1c_measured_scrap.sql'));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'e74f70cb31bbe558f35aea7d89bee871d42f551bd6e9e18d0d83c954128b5bd6');
  trialSql=bytes.toString('utf8').replace(/^begin;\s*/i,'').replace(/commit;\s*$/i,'');
}
if (sharedDraft) {
  assert.ok(verifyLearning && !trialReaderFix && !trialMeasuredScrap);
  const bytes=fs.readFileSync(path.join(import.meta.dirname,'../supabase/migrations/20261130202125_aps_phase_1d_shared_scrap_attribution.sql'));
  trialSql=bytes.toString('utf8').replace(/^begin;\s*/i,'').replace(/commit;\s*$/i,'');
}
function checkDraftRecipeProjection() {
  const draft=fs.readFileSync(path.join(import.meta.dirname,'../supabase/migrations/20261129105141_aps_phase_1c_capture_recipe_alias.sql'),'utf8')
    .replace(/\r\n/g,'\n');
  const start=draft.indexOf('  select jsonb_object_agg(x.side');
  const end=draft.indexOf('\n\n  if runs is null',start);
  assert.ok(start>=0&&end>start,'Expected the unchanged recipe projection in the corrective migration');
  const projection=draft.slice(start,end);
  return `do $$
    declare p_factory uuid:=${f};
      previous_run private.production_execution_runs%rowtype;
      following_run private.production_execution_runs%rowtype;
      current_context private.aps_changeover_context%rowtype;
      runs jsonb;
    begin
      select * into previous_run from private.production_execution_runs where id=${q('before')};
      select * into following_run from private.production_execution_runs where id=${q('after')};
      ${projection}
      if runs#>>'{predecessor,id}' is distinct from ${q('before')}
        or runs#>>'{successor,id}' is distinct from ${q('after')}
        or not exists(select from jsonb_array_elements(runs#>'{predecessor,recipes}') v where v->>'id'=${quote(fixture.recipe)})
        or not exists(select from jsonb_array_elements(runs#>'{successor,recipes}') v where v->>'id'=${q('nextRecipe')}) then
        raise exception 'Corrective projection did not return the directed execution and earlier recipe';
      end if;
      current_context.predecessor:=jsonb_build_object('recipe_revision_id',${quote(fixture.recipe)});
      current_context.successor:=jsonb_build_object('recipe_revision_id',${q('nextRecipe')});
      ${projection}
      if runs#>>'{predecessor,recipes,0,id}' is distinct from ${quote(fixture.recipe)}
        or runs#>>'{successor,recipes,0,id}' is distinct from ${q('nextRecipe')}
        or jsonb_array_length(runs#>'{predecessor,recipes}')<>1
        or jsonb_array_length(runs#>'{successor,recipes}')<>1 then
        raise exception 'Corrective projection did not pin both recipe revisions';
      end if;
    end$$;`;
}
const contextRead = `public.aps_changeover_capture_context(${f},${q('first')})`;
const discoveryCheck = !verifyReaders?'':`do $$
  declare captured jsonb:=${contextRead};
  begin
    if captured#>>'{runs,predecessor,id}' is distinct from ${q('before')}
      or captured#>>'{runs,successor,id}' is distinct from ${q('after')}
      or jsonb_array_length(captured->'sources')<>2
      or not exists(select from jsonb_array_elements(captured#>'{runs,predecessor,recipes}') v where v->>'id'=${quote(fixture.recipe)})
      or exists(select from jsonb_array_elements(captured#>'{runs,predecessor,recipes}') v where v->>'id'=${q('nextRecipe')})
      or not exists(select from jsonb_array_elements(captured#>'{runs,successor,recipes}') v where v->>'id'=${q('nextRecipe')}) then
      raise exception 'Discovery did not return the verified runs, reviewed intervals and prior recipe';
    end if;
  end$$;`;
const learnerCheck = !verifyLearning?'':`do $$
  declare choices jsonb:=public.aps_changeover_learning_read(${f});
    evidence jsonb;
  begin
    if jsonb_array_length(choices->'contexts')<>1
      or (choices#>>'{contexts,0,before_version}')::int >= (choices#>>'{contexts,0,after_version}')::int then
      raise exception 'Capture not visible in its own pilot as the directed recipe transition';
    end if;
    evidence:=public.aps_changeover_learning_read(${f},(choices#>>'{contexts,0,id}')::uuid);
    if evidence#>>'{observations,0,site_evidence}' is distinct from 'demonstration'
      or evidence#>>'{observations,0,eligible}' is distinct from 'false'
      or evidence#>>'{observations,0,current}' is distinct from 'true'
      or (evidence#>>'{observations,0,value}')::numeric is distinct from 2.125
      or jsonb_array_length(evidence->'observations')<>1 then
      raise exception 'Evidence scope, duration, provenance or revision is wrong';
    end if;
  end$$;`;
const learnerCorrectionCheck = !verifyLearning?'':`do $$
  declare choices jsonb:=public.aps_changeover_learning_read(${f});
    evidence jsonb:=public.aps_changeover_learning_read(${f},(choices#>>'{contexts,0,id}')::uuid);
  begin
    if jsonb_array_length(evidence->'observations')<>${measureScrap?2:1}
      or exists(select from jsonb_array_elements(evidence->'observations') o
        where o->>'current' is distinct from 'false' or o->>'site_evidence' is distinct from 'demonstration')
      then raise exception 'Reclassification did not mark source evidence stale'; end if;
  end$$;`;
const scrapEntry=quote(randomUUID());
const stockEvidence=`(select md5(jsonb_build_array(
  (select to_jsonb(p) from public.production_entries p where p.id=${scrapEntry}),
  (select coalesce(jsonb_agg(to_jsonb(p) order by to_jsonb(p)::text),'[]') from private.production_stock_consumption p where p.factory_id=${f}),
  (select coalesce(jsonb_agg(to_jsonb(p) order by to_jsonb(p)::text),'[]') from public.inventory_transactions p where p.factory_id=${f})
)::text))`;
const sharedReference='controlled-running-ticket';
const sharedReview=({ref=sharedReference,rev=0,req=quote(randomUUID()),kg='1.5000001',site=f}={})=>
  `public.aps_review_scrap_portion(${site},${scrapEntry},${quote(ref)},'running',null,${rev},${req},
    ${kg},${kg==='null'?'null':'0.0000001'},'Separately observed controlled running portion')`;
const sharedC1=({ref='controlled-changeover-ticket',rev=0,kg='2.4999999',regular='0'}={})=>
  `public.aps_changeover_capture_scrap(${f},${q('occurrence')},${quote(randomUUID())},${rev},${scrapEntry},${q('first')},
    ${quote(ref)},${kg},0.0000001,true,0,${regular},true,'Controlled changeover portion')`;
const sharedRead=`public.aps_scrap_posting_read(${f},${scrapEntry})`;
const sharedScrapSeed=`
  reset role;
  insert into public.production_entries(id,factory_id,order_id,line_id,produced,good_quantity,scrap_quantity,effective_good,effective_scrap,
    original_scrap_kg,effective_scrap_kg,original_startup_kg,effective_startup_kg,created_by)
  values(${scrapEntry},${f},${quote(fixture.item)},${q('line')},0,0,0,0,0,5,5,1,1,${actor});
  do $$begin perform set_config('aps.fixture_stock',${stockEvidence},true);end$$;
  ${as(owner)}`;
function sharedScrapGate(){
  const key=quote(randomUUID());
  const readC1=`public.aps_changeover_scrap_read(${f},${q('occurrence')})`;
  return `${sharedScrapSeed}
    ${reject(sharedReview({site:quote(fixture.foreign)}),'42501')}
    do $$begin
      if ${sharedRead}->>'startupKg'<>'1' or ${sharedRead}->>'unclassifiedKg'<>'4' then
        raise exception 'Existing startup allocation was counted incorrectly'; end if;
      perform ${sharedReview({req:key})};
      if ${sharedReview({req:key})}->>'replay'<>'true' then raise exception 'Expected idempotent replay'; end if;
    end$$;
    ${reject(sharedReview({req:key,kg:'1.5'}),'40001')}
    ${reject(sharedC1({kg:'2.5'}),'22023')}
    ${reject(sharedC1({ref:sharedReference,kg:'1'}),'23505')}
    ${reject(sharedC1({kg:'1',regular:'0.01'}),'22023')}
    do $$begin
      perform ${sharedC1()};
      if (${sharedRead}->>'unclassifiedKg')::numeric is distinct from 0
        or (${readC1}->>'unclassified_kg')::numeric is distinct from 0
        or (${readC1}->>'original_unclassified_kg')::numeric is distinct from 1.5000001 then
        raise exception 'Shared Phase 1C and Phase 1D boundary did not close exactly'; end if;
    end$$;
    ${reject(sharedReview({ref:'another-ticket',kg:'0.0000001'}),'22023')}
    ${reject(sharedReview({ref:'CONTROLLED-CHANGEOVER-TICKET',kg:'0'}),'23505')}
    ${reject(sharedReview(),'40001')}
    do $$declare s jsonb;begin
      perform ${sharedReview({ref:'unknown-ticket',kg:'null'})};
      perform ${sharedReview({ref:'zero-ticket',kg:'0'})};
      s:=${sharedRead};
      if not exists(select from jsonb_array_elements(s->'portions') p where p->>'reference'='zero-ticket' and p->>'state'='measured' and p->>'kg'='0')
        or not exists(select from jsonb_array_elements(s->'portions') p where p->>'reference'='unknown-ticket' and p->>'state'='unknown' and p->>'kg' is null)
        then raise exception 'Measured zero and unknown must remain distinct';end if;
    end$$;
    reset role;${as(viewer)}
    ${reject(sharedReview(),'42501')}
    reset role;
    do $$begin if ${stockEvidence} is distinct from current_setting('aps.fixture_stock') then
      raise exception 'Shared review changed physical accounting'; end if; end$$;
    update public.production_entries set effective_scrap_kg=4 where id=${scrapEntry};
    ${as(owner)}
    do $$begin
      if ${sharedRead}->>'state' is distinct from 'reassessment' or ${sharedRead}->>'unclassifiedKg' is not null
        or ${readC1}->>'state' is distinct from 'reassessment' then
        raise exception 'Correction did not withhold the stale quantities';end if;
      perform ${sharedReview({rev:1,kg:'null'})};
      if (${sharedRead}->>'unclassifiedKg')::numeric is distinct from 0.5000001 then
        raise exception 'Withdrawing stale analysis did not restore the shared remainder';end if;
    end$$;`;
}
function measuredScrapGate() {
  const retry=quote(randomUUID());
  const save=({r=retry,n=0,kg=1.125,full=true,site=f,source=q('first'),separate=true}={})=>
    `public.aps_changeover_capture_scrap(${site},${q('occurrence')},${r},${n},${scrapEntry},${source},'fixture-scale-ticket',
      ${kg},0.001,${full},0.5,2,${separate},'Reviewed separately weighed and isolated portion')`;
  const scrapRead=`public.aps_changeover_scrap_read(${f},${q('occurrence')})`;
  return `
    reset role;
    insert into public.production_entries(id,factory_id,order_id,line_id,produced,good_quantity,scrap_quantity,effective_good,effective_scrap,
      original_scrap_kg,effective_scrap_kg,original_startup_kg,effective_startup_kg,created_by)
    values(${scrapEntry},${f},${quote(fixture.item)},${q('line')},0,0,0,0,0,5,5,1,1,${actor});
    do $$begin perform set_config('aps.fixture_stock',${stockEvidence},true); end$$;
    ${as(owner)}
    ${reject(save({kg:1.501}),'22023')}
    ${reject(save({source:q('maintenance')}),'22023')}
    ${reject(save({separate:false}),'22023')}
    ${reject(save({site:quote(fixture.foreign)}),'42501')}
    ${reject(`public.aps_changeover_scrap_read(${quote(fixture.foreign)},${q('occurrence')})`,'42501')}
    ${reject(`(select count(*) from private.aps_changeover_scrap_bindings)`,'42501')}
    do $$
    declare review jsonb; choices jsonb; cohort jsonb;
    begin
      if ${scrapRead}->>'state' is distinct from 'unknown' then raise exception 'Expected unknown before approval'; end if;
      if public.aps_changeover_scrap_context(${f},${scrapEntry})#>>'{0,occurrence}' is distinct from ${q('occurrence')}
        then raise exception 'Quality did not discover the linked transition'; end if;
      perform ${save()};
      review:=${scrapRead};
      if (review->>'kg')::numeric is distinct from 1.125 or (review->>'precision')::numeric is distinct from 0.001
        or (review->>'unclassified_kg')::numeric is distinct from 0.375 or review->>'eligible' is distinct from 'false'
        then raise exception 'Exact weighed portion, partition or demonstration flag wrong'; end if;
      if ${save()}->>'replay' is distinct from 'true' then raise exception 'Request did not replay'; end if;
      begin
        perform ${save({r:quote(randomUUID())})};
        raise exception 'A new request accepted a duplicate revision after the first approval';
      exception when serialization_failure then null; end;
      begin
        perform ${save({r:quote(randomUUID()),n:1,kg:1.501})};
        raise exception 'A later revision exceeded the remaining eligible physical scrap';
      exception when invalid_parameter_value then null; end;
      if ${scrapRead} is distinct from review then raise exception 'Rejected attribution changed the winning approval'; end if;
      perform ${save({r:quote(randomUUID()),n:1,full:false})};
      review:=${scrapRead};
      if review->>'state' is distinct from 'unknown' or (review->>'weighed_kg')::numeric is distinct from 1.125
        then raise exception 'Incomplete measurement incorrectly became a transition total'; end if;
      perform ${save({r:quote(randomUUID()),n:2,kg:0})};
      review:=${scrapRead};
      if review->>'state' is distinct from 'measured' or (review->>'kg')::numeric is distinct from 0 then
        raise exception 'Explicit measured zero lost'; end if;
      choices:=public.aps_changeover_learning_read(${f});
      cohort:=public.aps_changeover_learning_read(${f},(choices#>>'{contexts,0,id}')::uuid);
      if jsonb_array_length(cohort->'observations')<>2 or not exists(
        select from jsonb_array_elements(cohort->'observations') o
        where o->>'metric'='scrap' and o->>'current'='true' and o->>'site_evidence'='demonstration'
      ) then raise exception 'Learning did not keep both metrics independent';end if;
    end$$;
    ${reject(save({r:quote(randomUUID()),n:2}),'40001')}
    reset role;${as(viewer)}
    ${reject(save(),'42501')}
    reset role;
    do $$begin if ${stockEvidence} is distinct from current_setting('aps.fixture_stock')
      then raise exception 'Analytical approval changed physical accounting'; end if; end$$;
    update public.production_entries set effective_scrap_kg=5.125 where id=${scrapEntry};
    ${as(owner)}
    do $$begin
      if ${scrapRead}->>'state' is distinct from 'reassessment' or ${scrapRead}->>'kg' is not null then
        raise exception 'Physical evidence correction left an active scrap value';
      end if;
      perform ${save({r:quote(randomUUID()),n:3,kg:0})};
      if ${scrapRead}->>'state' is distinct from 'measured' then raise exception 'Re-review did not refresh the corrected evidence'; end if;
    end$$;
  `;
}

const output = await checked(`${start}${trialSql}${seed}${verifyRecipeProjection?checkDraftRecipeProjection():''}${as(owner)}${settings}
  ${discoveryCheck}
  ${reject(call({before:ids.after,after:ids.before}),'22023')}
  ${reject(call({recipe:ids.lateRecipe}),'22023')}
  ${reject(call({events:[ids.first,ids.first]}),'22023')}
  ${reject(call({events:[ids.incomplete]}),'22023')}
  ${reject(call({events:[ids.maintenance]}),'22023')}
  select ${call()};
  select ${call({events:[ids.second,ids.first]})};
  ${reject(call({reason:'Changed request body'}),'40001')}
  ${reject(call({request:randomUUID(),events:[ids.first]}),'40001')}
  ${reject(call({request:randomUUID(),occurrence:randomUUID()}),'23505')}
  ${reject(call({request:randomUUID()}),'40001')}
  ${learnerCheck}
  ${sharedScrap?sharedScrapGate():measureScrap?measuredScrapGate():''}
  ${verifyReaders?`do $$begin if ${contextRead}#>>'{capture,occurrence}' is distinct from ${q('occurrence')} then
    raise exception 'Captured context was not linked to its source event';end if;end$$;`:''}
  select ${read()};
  reset role;${proof}
  ${as(viewer)}${reject(call(),'42501')}${reject(read(),'42501')}
  reset role;${as(owner)}
  ${reject(`(select count(*) from private.aps_changeover_time_bindings)`,'42501')}
  ${reject(`private.aps_changeover_time_evidence(${f},${q('occurrence')})`,'42501')}
  ${reject(call({factoryId:fixture.foreign}),'42501')}${reject(read(fixture.foreign),'42501')}
  ${verifyReaders?reject(`public.aps_changeover_capture_context(${quote(fixture.foreign)},${q('first')})`,'42501'):''}
  reset role;set local role anon;${reject(call(),'42501')}${reject(read(),'42501')}reset role;
  ${as(owner)}
  select public.correct_downtime_classification(${f},${q('first')},'planned',null,'preventive_maintenance','Synthetic reviewed reclassification');
  select ${read()};
  ${learnerCorrectionCheck}
  select ${call({request:ids.revisionRequest,revision:1})};
  select ${read()};
  reset role;
  select count(*) from private.aps_changeover_observation where occurrence_id=${q('occurrence')} and metric='time';
  select count(*) from private.aps_changeover_observation where occurrence_id=${q('occurrence')} and metric='scrap';
  rollback;`);
const [settingsResult,saved,replay,readback,binding,,stale,corrected,correctedRead,count,scrapCount] = output;
assert.equal(JSON.parse(settingsResult).planning_enabled,false);
assert.deepEqual(JSON.parse(saved),JSON.parse(replay));
assert.equal(Number(JSON.parse(saved).value),2.125);
assert.equal(JSON.parse(saved).revision,1);
assert.equal(JSON.parse(saved).eligible,false);
assert.equal(JSON.parse(readback).site_evidence,'demonstration');
assert.equal(JSON.parse(readback).reassessment_required,false);
assert.equal(JSON.parse(readback).sources.length,2);
assert.equal(JSON.parse(binding).predecessor_run,ids.before);
assert.equal(JSON.parse(binding).successor_run,ids.after);
assert.equal(JSON.parse(stale).reassessment_required,true);
assert.equal(JSON.parse(stale).eligible,false);
assert.equal(JSON.parse(corrected).revision,2);
assert.equal(JSON.parse(corrected).value,null);
assert.equal(JSON.parse(correctedRead).seconds,null);
assert.equal(count,'2');
assert.equal(scrapCount,sharedScrap?'1':measureScrap?'4':'0');

async function waitUntil(check) {
  for(let attempt=0;attempt<90;attempt++) {
    if(await check()) return;
    await sleep(25);
  }
  throw new Error('Expected PostgreSQL lock state was never observed');
}

const holder = connect('aps-changeover-capture-holder');
const waitingName = 'aps-changeover-capture-'+randomUUID();
holder.proc.stdin.write(`${start}${seed}${as(owner)}${settings}select ${call()};select 'EVIDENCE_HELD';\n`);
let waiter;
try {
  await waitUntil(()=>holder.output().includes('EVIDENCE_HELD'));
  waiter = connect(waitingName);
  waiter.proc.stdin.end(`${start}${as(owner)}select ${call()};rollback;`);
  await waitUntil(async()=>{
    const [waiting] = await checked(`select exists(select from pg_stat_activity where application_name=${quote(waitingName)} and cardinality(pg_blocking_pids(pid))>0);`);
    return waiting==='t';
  });
  holder.proc.stdin.end('rollback;');
  const [first,second] = await Promise.all([holder.result,waiter.result]);
  assert.equal(first.code,0,first.stderr);
  assert.notEqual(second.code,0);
  assert.match(second.stderr,/22023: aps_changeover_(pilot_required|context_unverified)/);
} finally {
  if(!holder.proc.stdin.writableEnded) holder.proc.stdin.end('rollback;');
  await holder.result;
  if(waiter) await waiter.result;
}
const [unchanged] = await checked(`${start}
  select (select count(*) from private.aps_changeover_observation where factory_id=${f})=${fixture.existing}
    and not exists(select from public.production_lines where id=${q('line')})
    and not exists(select from public.downtime_events where id in (${q('first')},${q('second')}));
  rollback;`);
assert.equal(unchanged,'t');
if (sharedDraft) {
  const holder=connect('aps-shared-scrap-phase-1d');
  const name='aps-shared-phase-1c-'+randomUUID();
  holder.proc.stdin.write(`${start}${trialSql}${seed}${as(owner)}${settings}select ${call()};
    ${sharedScrapSeed}select ${sharedReview()};select 'SHARED_REVIEW_HELD';\n`);
  let contender;
  try {
    await Promise.race([waitUntil(()=>holder.output().includes('SHARED_REVIEW_HELD')),holder.result.then(result=>{throw new Error(result.stderr);})]);
    contender=connect(name);
    contender.proc.stdin.end(`${start}${as(owner)}select ${sharedC1({kg:'2.5'})};rollback;`);
    await waitUntil(async()=>{
      const [wait]=await checked(`select exists(select from pg_stat_activity waiter join pg_stat_activity holder
        on holder.pid=any(pg_blocking_pids(waiter.pid)) where waiter.application_name=${quote(name)}
          and holder.application_name='aps-shared-scrap-phase-1d');`);
      return wait==='t';
    });
    holder.proc.stdin.end('rollback;');
    const [completed,rejected]=await Promise.all([holder.result,contender.result]);
    assert.equal(completed.code,0,completed.stderr);
    assert.notEqual(rejected.code,0);
    assert.match(rejected.stderr,/22023: aps_changeover_scrap_context_missing/);
  } finally {
    if(!holder.proc.stdin.writableEnded)holder.proc.stdin.end('rollback;');
    await holder.result;
    if(contender)await contender.result;
  }
  const [clean]=await checked(`${start}
    select to_regclass('private.aps_scrap_portion_reviews') is null
      and not exists(select from public.production_entries where id=${scrapEntry});
    rollback;`);
  assert.equal(clean,'t');
  console.log('PASS Phase 1D running review and Phase 1C changeover share the exact posting budget, identities, and factory lock. Populated trial and both sessions rolled back.');
} else if (measureScrap&&!sharedInstalled) {
  const holder=connect('aps-changeover-scrap-holder');
  holder.proc.stdin.write(`${start}${trialSql}${seed}${as(owner)}${settings}select ${call()};${measuredScrapGate()}
    select 'SCRAP_HELD';\n`);
  const name='aps-scrap-contender-'+randomUUID();
  let contender;
  try {
    await Promise.race([waitUntil(()=>holder.output().includes('SCRAP_HELD')),holder.result.then(result=>{throw new Error(result.stderr);})]);
    contender=connect(name);
    const attempt=installedMeasuredScrap
      ?`public.aps_changeover_capture_scrap(${f},${q('occurrence')},${quote(randomUUID())},0,${scrapEntry},${q('first')},
          'fixture-scale-ticket',1.125,0.001,true,0.5,2,true,'Concurrent review of the same measurement')`
      :call();
    contender.proc.stdin.end(`${start}${as(owner)}select ${attempt};rollback;`);
    await waitUntil(async()=>{
      const [wait]=await checked(`select exists(select from pg_stat_activity where application_name=${quote(name)} and cardinality(pg_blocking_pids(pid))>0);`);
      return wait==='t';
    });
    holder.proc.stdin.end('rollback;');
    const [completed,denied]=await Promise.all([holder.result,contender.result]);
    assert.equal(completed.code,0,completed.stderr);
    assert.notEqual(denied.code,0);
    assert.match(denied.stderr,/22023: aps_changeover_(scrap_context_missing|pilot_required|context_unverified)/);
    console.log(installedMeasuredScrap?'PASS concurrent scrap RPC serializes on the owning factory.'
      :'PASS uncommitted Quality review blocks a concurrent capture on the shared factory lock.');
  } finally {
    if(!holder.proc.stdin.writableEnded) holder.proc.stdin.end('rollback;');
    await holder.result;
    if(contender) await contender.result;
  }
}
console.log('PASS exact 2.125-second union, run and recipe identity, single-source and retry protection, correction and unknown duration, demo exclusion, permission isolation, concurrent lock wait and fixture rollback.');
if (verifyLearning) console.log('PASS directed learning provenance and stale source status with Planning disabled.');
if (verifyReaders) console.log('PASS contextual source discovery with actual run and candidate recipe identities.');
if (verifyRecipeProjection) console.log('PASS exact SELECT from the corrective draft for candidate and pinned recipe revisions. No function was installed or replaced.');
if (sharedInstalled) console.log('PASS installed shared posting budget, measurement identity, known zero, unknown and correction reassessment. All fixtures rolled back.');
if (measureScrap&&!sharedScrap) console.log('PASS measured Quality attribution, exact partition, unknown and zero, request replay, stale revision, corrections, role isolation, unchanged accounting and independent learning. Fixtures rolled back.');
