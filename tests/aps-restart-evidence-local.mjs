// Trial the explicitly named draft on the canonical local database. No commit mode.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {databaseGuard, quote, verifyDatabase} from './production-recording-full-app/local-policy.mjs';
import {processChangeoverJobs} from '../src/utils/changeover-worker.mjs';
import {evaluateFrozenRestart} from '../src/utils/changeover-qualification.mjs';

const runtimePath = process.argv[2];
assert.ok(runtimePath,'Explicit canonical runtime JSON required');
const config = JSON.parse(readFileSync(runtimePath,'utf8').replace(/^\ufeff/,''));
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(config.database,'factory_lean_quality_local');
assert.equal(path.resolve(config.root).toLowerCase(),path.resolve('D:/FactoryLean/Preview/review-20261108').toLowerCase());
assert.equal(path.resolve(config.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const {factory,owner,viewer}=config.context;
const installed=process.argv.includes('--installed');
const stabilityInstalled=process.argv.includes('--stability-installed');
const scrapInstalled=process.argv.includes('--shared-scrap-installed');
const engineeringDraft=process.argv.includes('--engineering-draft');
const engineeringInstalled=process.argv.includes('--engineering-installed');
const contextRuleDraft=process.argv.includes('--context-rule-draft');
const contextRuleInstalled=process.argv.includes('--context-rule-installed');
const learningDraft=process.argv.includes('--learning-draft');
const learningInstalled=process.argv.includes('--learning-installed');
const durableDraft=process.argv.includes('--durable-draft');
const durableInstalled=process.argv.includes('--durable-installed');
const workerRecovery=process.argv.includes('--restart-durable-worker');
const qualificationDraft=process.argv.includes('--qualification-draft');
const qualificationInstalled=process.argv.includes('--qualification-installed');
const lifecycleDraft=process.argv.includes('--lifecycle-draft');
const lifecycleInstalled=process.argv.includes('--lifecycle-installed');
const planningDraft=process.argv.includes('--planning-draft');
const planningInstalled=process.argv.includes('--planning-installed');
const readinessDraft=process.argv.includes('--readiness-draft');
const lifecycleApprovalGate=process.argv.includes('--lifecycle-approval-gate');
const isolatedLifecycle=process.argv.includes('--isolated-lifecycle');
assert.ok(installed||!process.argv.includes('--two-session'),'The two-session check requires the installed functions');
assert.ok(installed||(!stabilityInstalled&&!process.argv.includes('--stability-draft')),'Stability checks require the installed foundation');
assert.ok(installed||(!scrapInstalled&&!process.argv.includes('--shared-scrap-draft')),'Shared scrap checks require the installed foundation');
assert.ok(!(engineeringDraft&&engineeringInstalled)&&(!(engineeringDraft||engineeringInstalled)||stabilityInstalled),
  'Engineering standards require the installed stability contract');
assert.ok(!(contextRuleDraft&&contextRuleInstalled)&&(!(contextRuleDraft||contextRuleInstalled)||engineeringInstalled),
  'Context rule verification requires the installed manual standards');
assert.ok(!(learningDraft&&learningInstalled)&&(!(learningDraft||learningInstalled)||(contextRuleInstalled&&scrapInstalled)),
  'Learning requires installed context and shared scrap functions');
assert.ok(!(durableDraft&&durableInstalled)&&(!(durableDraft||durableInstalled)||learningInstalled),
  'Durable processing requires installed learning evidence');
assert.ok(!workerRecovery||durableInstalled,'Worker recovery requires the installed queue');
assert.ok(!(qualificationDraft&&qualificationInstalled)&&(!(qualificationDraft||qualificationInstalled)||durableInstalled),
  'Qualification requires the installed restart queue');
assert.ok(!(lifecycleDraft&&lifecycleInstalled)&&(!(lifecycleDraft||lifecycleInstalled)||qualificationInstalled),
  'The lifecycle requires installed qualification');
assert.ok(!lifecycleApprovalGate||lifecycleDraft,'The approval check requires the lifecycle inside rollback');
assert.ok(!isolatedLifecycle||(lifecycleDraft||lifecycleInstalled)&&!lifecycleApprovalGate,
  'Isolated lifecycle requires the draft or installed contract');
assert.ok(!(planningDraft&&planningInstalled)&&(!(planningDraft||planningInstalled)||lifecycleInstalled),
  'Planning checks require installed lifecycle');
assert.ok(!readinessDraft||planningInstalled&&isolatedLifecycle,'Readiness correction needs installed Planning with isolated evidence');
const f=quote(factory);
const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^PG/i.test(name)));
const actor=user=>`set local request.jwt.claim.sub to ${quote(user)};set local role authenticated;`;
const inputFile='20261130194516_aps_phase_1d_restart_evidence_foundation.sql';
const migration=readFileSync(path.join(import.meta.dirname,'..','supabase','migrations',inputFile),'utf8');
assert.match(migration,/^begin;[\s\S]+\ncommit;\s*$/);
const body=migration.replace(/^begin;|\ncommit;\s*$/g,'');
const begin=`begin isolation level repeatable read;${databaseGuard(config)}
  set local timezone='UTC';set local statement_timeout='15s';set local lock_timeout='8s';
  do $$begin
    if (pg_control_system()).system_identifier<>'7705305281178211340' then raise exception 'Incorrect canonical cluster'; end if;
  end$$;`;
const psql=path.join(config.bin,'psql.exe');
const psqlArgs=['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture',
  '-d',config.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];

function query(sql) {
  const result=spawnSync(psql,psqlArgs,{env,windowsHide:true,timeout:65000,input:sql,encoding:'utf8'});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim().split(/\r?\n/);
}

const [identity]=query("select json_build_object('host',inet_server_addr(),'port',inet_server_port(),'database',current_database(),'data',current_setting('data_directory'));");
verifyDatabase(config,JSON.parse(identity));
const [meta]=query(`${begin}
  select json_build_object('demo',f.is_demo,'pilot',p.line_id,'enabled',p.planning_enabled,'automatic',p.automatic_opt_in,
      'run',r.id,'item',r.item_id,'category',m.category_id,'base',date_trunc('second',statement_timestamp())-interval '1 minute',
      'recipe',(select v.id from public.bom_versions v join public.production_orders o on (o.factory_id,o.product_id)=(v.factory_id,v.product_id)
        where (o.factory_id,o.id)=(f.id,r.item_id) and v.created_at<=r.started_at
        and not exists(select from private.aps_combined_order_drafts d where (d.factory_id,d.parent_order_id)=(f.id,r.item_id) and d.recipe_id<>v.id)
        order by v.version desc,v.id limit 1),
      'setupExpected',(select coalesce(max(a.revision),0)::text from private.aps_changeover_configuration_attestations a
        where (a.factory_id,a.item_id)=(f.id,r.item_id)),
      'posting',(select jsonb_build_object('id',e.id,'from',e.effective_period_start,'until',e.effective_period_end,
          'total',e.effective_scrap_kg::text,'startup',e.effective_startup_kg::text)
        from public.production_entries e where (e.factory_id,e.order_id,e.line_id)=(f.id,r.item_id,r.line_id)
          and e.lean_startup_id is not null and e.effective_period_start>=r.started_at
          and e.effective_period_end>e.effective_period_start+interval '10 seconds' order by e.id limit 1),
      'foreign',(select x.id from public.factories x where x.id<>f.id and not exists(
         select from public.memberships member where member.factory_id=x.id and member.user_id=${quote(owner)}) order by x.id limit 1))
    from public.factories f join lateral (
      select * from private.aps_changeover_settings where factory_id=f.id order by revision desc limit 1
    )p on true join private.production_execution_runs r on (r.factory_id,r.line_id)=(p.factory_id,p.line_id)
    join lateral (select category_id from public.work_centers where factory_id=f.id order by id limit 1)m on true
    where f.id=${f} and r.state='ACTIVE' and r.started_at<=statement_timestamp()-interval '2 minutes'
    order by r.started_at desc,r.id limit 1;
  rollback;`);
const fixture=JSON.parse(meta);
assert.equal(fixture.demo,true);
assert.equal(fixture.enabled,false);
assert.equal(fixture.automatic,false);
assert.ok(fixture.foreign&&fixture.run&&fixture.category);
const base=Date.parse(fixture.base);
const ts=(seconds,fraction='000000')=>new Date(base+seconds*1000).toISOString().replace(/\.000Z$/,'.'+fraction+'Z');
const run=quote(fixture.run);
const makeId=()=>randomUUID();
const ids=Object.fromEntries(['lineMachine','otherMachine','primary','secondStop','notReviewed','nonblocking'].map(key=>[key,makeId()]));
const first=makeId(),second=makeId(),request=makeId();
const sqlInput=value=>quote(JSON.stringify(value))+'::jsonb';
const initial={initiatedAt:ts(16,'250125'),precisionSeconds:0.000001,reason:'Manual verification in a controlled rollback scenario'};
const output={...initial,firstOutputAt:ts(24,'625000'),firstConformingAt:ts(27,'875123')};
const abort={...output,abortedAt:ts(32,'100001'),reason:'Controlled unsuccessful restart'};
const succeeding={...initial,initiatedAt:ts(33,'250125'),reason:'Separate attempt after the verified abort'};
const capture=({id=first,req=makeId(),rev=0,runId=fixture.run,stop=ids.primary,payload=initial,factoryId=factory}={})=>
  `public.aps_restart_capture_pilot(${quote(factoryId)},${quote(id)},${quote(req)},${rev},${quote(runId)},${quote(stop)},${sqlInput(payload)})`;
const read=(id=first,revision='null',factoryId=factory)=>`public.aps_restart_pilot_read(${quote(factoryId)},${quote(id)},${revision})`;
const reject=(expression,state,detail)=>`do $$begin perform ${expression};raise exception 'Expected a rejection';
  exception when sqlstate '${state}' then ${detail ? `if sqlerrm<>${quote(detail)} then raise;end if;` : 'null;'}end$$;`;
const protectedTables=['public.production_orders','public.production_plan_revisions','private.production_execution_runs',
  'public.production_entries','public.inventory_transactions','public.inventory_reservations',
  'private.production_stock_consumption','public.lean_startups','private.aps_changeover_observation',
  'private.aps_changeover_settings','private.aps_changeover_policy','private.aps_changeover_scrap_bindings'];
const accountingFor=(exclusions={},tables=protectedTables)=>`select jsonb_build_array(${tables.map(table=>
  `(select md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by md5(to_jsonb(t)::text)),'')) from ${table} t
    where factory_id=${f}${exclusions[table]??''})`).join(',')},
  (select last_value from private.production_order_number_seq))`;
const accounting=accountingFor();

const seed=`
  insert into public.work_centers(id,factory_id,line_id,name,code,category_id,dependency_mode,impact_scope)
    values(${quote(ids.lineMachine)},${f},${quote(fixture.pilot)},'Controlled restart trial',
      ${quote('RST-'+ids.lineMachine.slice(0,8))},${quote(fixture.category)},'blocking','whole_line'),
    (${quote(ids.otherMachine)},${f},${quote(fixture.pilot)},'Controlled nonblocking trial',
      ${quote('RST-'+ids.otherMachine.slice(0,8))},${quote(fixture.category)},'non_blocking','none');
  insert into public.downtime_events(id,factory_id,work_center_id,stop_nature,planned_activity,started_at,ended_at,created_by,approved_by,approved_at)
    values(${quote(ids.primary)},${f},${quote(ids.lineMachine)},'planned','planned_process',${quote(ts(10,'000000'))},${quote(ts(18))},${quote(owner)},${quote(owner)},${quote(ts(19))}),
      (${quote(ids.secondStop)},${f},${quote(ids.lineMachine)},'planned','other',${quote(ts(11))},${quote(ts(19))},${quote(owner)},${quote(owner)},${quote(ts(20))}),
      (${quote(ids.notReviewed)},${f},${quote(ids.lineMachine)},'planned','planned_process',${quote(ts(9))},${quote(ts(17))},${quote(owner)},null,null),
      (${quote(ids.nonblocking)},${f},${quote(ids.otherMachine)},'planned','planned_process',${quote(ts(8))},${quote(ts(17))},${quote(owner)},${quote(owner)},${quote(ts(19))});`;
const result=query(`${begin}
  ${accounting};
  ${installed?'':body}
  ${seed}
  ${actor(owner)}
  ${reject(read(first),'P0002','aps_restart_missing')}
  ${reject(capture({runId:makeId()}),'22023','aps_restart_source')}
  ${reject(capture({stop:ids.notReviewed}),'22023','aps_restart_source')}
  ${reject(capture({stop:ids.nonblocking}),'22023','aps_restart_source')}
  ${reject(capture({payload:{...initial,initiatedAt:ts(9)}}),'22023','aps_restart_source')}
  ${reject(capture({payload:{...initial,initiatedAt:ts(16).replace('Z','')}}),'22023','aps_restart_timestamp')}
  ${reject(capture({payload:{...initial,initiatedAt:ts(16,'2501250')}}),'22023','aps_restart_timestamp')}
  ${reject(capture({payload:{...initial,stableAt:ts(29)}}),'22023','aps_restart_input')}
  ${reject(capture({payload:{...initial,precisionSeconds:0}}),'22023','aps_restart_chronology')}
  ${reject(capture({payload:{...initial,firstOutputAt:ts(20),firstConformingAt:ts(19)}}),'22023','aps_restart_chronology')}
  select ${capture({req:request})};
  select ${capture({req:request})};
  ${reject(capture({req:request,payload:output}),'40001','aps_restart_replay_conflict')}
  ${reject(capture({id:makeId(),stop:ids.secondStop}),'23505','aps_restart_duplicate_onset')}
  ${reject(capture({id:makeId(),stop:ids.secondStop,payload:succeeding}),'22023','aps_restart_ambiguous_stop')}
  ${reject(capture({id:second,payload:succeeding}),'22023','aps_restart_attempt_open')}
  ${reject(capture({payload:output}),'40001','aps_restart_stale')}
  select ${capture({rev:1,payload:output})};
  select ${read()};
  select ${capture({rev:2,payload:abort})};
  select ${capture({id:second,payload:succeeding})};
  ${reject(capture({rev:3,payload:output}),'22023','aps_restart_attempt_order')}
  ${reject(capture({rev:3,stop:ids.secondStop,payload:abort}),'22023','aps_restart_ambiguous_stop')}
  select ${read(first,1)};
  select ${read()};
  select ${read(second)};
  reset role;
  ${actor(viewer)}
  ${reject(capture({rev:3,payload:abort}),'42501')}
  reset role;
  set local role anon;
  ${reject(read(),'42501')}
  ${reject(capture(),'42501')}
  reset role;
  ${actor(owner)}
  ${reject(read(first,'null',fixture.foreign),'42501')}
  ${reject(capture({factoryId:fixture.foreign}),'42501')}
  reset role;
  insert into public.downtime_classification_corrections(factory_id,event_id,stop_nature,planned_activity,note,corrected_by)
    values(${f},${quote(ids.primary)},'planned','changeover','Reclassified controlled stop evidence',${quote(owner)});
  ${actor(owner)}
  select ${read()};
  reset role;
  select count(*) from private.aps_restart_attempt_revisions where stop_id=${quote(ids.primary)};
  select to_jsonb(not has_table_privilege('authenticated','private.aps_restart_attempt_revisions','SELECT')
    and not has_function_privilege('authenticated','private.aps_restart_pilot_source(uuid,uuid,uuid)','EXECUTE'));
  ${accounting};
  rollback;`);
const [before,saved,replayed,updated,open,failed,restarted,history,aborted,other,corrected,count,privateAccess,after]=result.map(JSON.parse);
assert.deepEqual(saved,{attempt:first,revision:'1'});
assert.deepEqual(replayed,saved);
assert.equal(updated.revision,'2');
assert.equal(open.firstOutputAt,ts(24,'625000').replace('.625000Z','.625+00:00'));
assert.equal(open.firstConformingAt,ts(27,'875123').replace('Z','+00:00'));
assert.equal(open.cessationToOnsetSeconds,'6.250125');
assert.equal(open.precisionSeconds,'0.000001');
assert.equal(open.state,'open');
assert.equal(open.stableAt,null);
assert.equal(open.eligible,false);
assert.equal(open.sourcesCurrent,true);
assert.equal(open.siteEvidence,'demonstration');
assert.equal(failed.revision,'3');
assert.deepEqual(restarted,{attempt:second,revision:'1'});
assert.equal(history.firstOutputAt,null);
assert.equal(aborted.state,'aborted');
assert.equal(other.attemptNumber,2);
assert.equal(corrected.sourcesCurrent,false);
assert.deepEqual(corrected.source,aborted.source);
assert.equal(count,4);
assert.equal(privateAccess,true);
assert.deepEqual(after,before);

const [rolledBack]=query(`${begin}
  select to_regclass('private.aps_restart_attempt_revisions') is ${installed?'not ':''}null
    and to_regprocedure('public.aps_restart_pilot_read(uuid,uuid,bigint)') is ${installed?'not ':''}null
    and not exists(select from public.downtime_events where id=${quote(ids.primary)})
    and not exists(select from public.work_centers where id=${quote(ids.lineMachine)});
  rollback;`);
assert.equal(rolledBack,'t');
console.log('PASS populated warm restart milestones, exact time and source review, abort/restart history, replay, stale writes, source corrections, permission and factory isolation, and accounting preservation.');
console.log(installed?'PASS synthetic records absent after rollback with installed schema intact.':'PASS draft and synthetic records absent after rollback.');
console.log(`${inputFile} SHA-256 ${createHash('sha256').update(migration).digest('hex')}`);

async function verifyTwoSessions(leaderSql,waiterSql){
  const tag=makeId().slice(0,8);
  function connect(name){
    const client=spawn(psql,psqlArgs,{env:{...env,PGAPPNAME:name},windowsHide:true});
    let output='',errors='';
    client.stdout.on('data',chunk=>{output+=chunk;});
    client.stderr.on('data',chunk=>{errors+=chunk;});
    const ended=new Promise((resolve,reject)=>{
      client.once('error',reject);
      client.once('close',status=>resolve({status,output,errors}));
    });
    return {client,ended,output:()=>output,errors:()=>errors};
  }
  async function waitFor(test,message){
    const until=Date.now()+6000;
    while(Date.now()<until){
      if(test())return;
      await sleep(75);
    }
    assert.fail(message);
  }
  const leaderName='restart-leader-'+tag,waitingName='restart-waiting-'+tag;
  const leader=connect(leaderName),waiting=connect(waitingName);
  try {
    leader.client.stdin.write(`${begin}${leaderSql}
      select 'restart_leader_saved';\n`);
    await waitFor(()=>leader.output().includes('restart_leader_saved'),leader.errors()||'Leader did not save');
    waiting.client.stdin.end(`${begin.replace('begin isolation level repeatable read;','begin;')}
      ${waiterSql}
      select 'restart_waiter_revalidated';
      rollback;\n`);
    await waitFor(()=>query(`select exists(select from pg_stat_activity w join pg_stat_activity l
      on l.pid=any(pg_blocking_pids(w.pid))
      where w.application_name=${quote(waitingName)} and l.application_name=${quote(leaderName)}
      and w.wait_event_type='Lock');`)[0]==='t','Second writer did not wait for the first writer');
    leader.client.stdin.end('rollback;\n');
    const [firstResult,secondResult]=await Promise.all([leader.ended,waiting.ended]);
    assert.equal(firstResult.status,0,firstResult.errors);
    assert.equal(secondResult.status,0,secondResult.errors);
    assert.match(secondResult.output,/restart_waiter_revalidated/);
  } finally {
    // Closing either test-only connection rolls back any open transaction.
    if(leader.client.exitCode===null)leader.client.stdin.end();
    if(waiting.client.exitCode===null)waiting.client.stdin.end();
    await Promise.allSettled([leader.ended,waiting.ended]);
  }
}

if(workerRecovery){
  const owned=path.join(config.root,'owned-processes-current.json');
  const workerPid=()=>JSON.parse(readFileSync(owned,'utf8')).changeoverLearning;
  const previous=workerPid();
  assert.ok(Number.isSafeInteger(previous)&&previous>0);
  const inspect=spawnSync('powershell.exe',['-NoProfile','-Command',
    `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${previous}').CommandLine`],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(inspect.status,0);
  assert.match(inspect.stdout,/local-aps-changeover-worker\.mjs.*review-20261108.*runtime\.json.*--watch/i);
  const scope=quote('CONTROLLED-QUEUE-'+makeId());
  const fixtureKey=`(factory_id,line_id,scope_key)=(${f},${quote(fixture.pilot)},${scope})`;
  const service='set local role service_role;';
  const claim='public.aps_restart_claim_learning_jobs(1)';
  const restart=()=>{
    const result=spawnSync(process.execPath,[path.join(import.meta.dirname,'../scripts/local-integrated-preview.mjs'),
      runtimePath,'--learning-worker-only'],{encoding:'utf8',windowsHide:true,timeout:15000});
    assert.equal(result.status,0,result.stderr);
    return workerPid();
  };
  const stop=()=>process.kill(previous);
  let leader, done, stopped=false;
  try {
    stop();
    stopped=true;
    query(`${begin} do $$begin
      if exists(select from private.aps_restart_learning_jobs where completed<generation)
        or not exists(select from public.factories where id=${f} and is_demo) then
        raise exception 'Controlled claim trial needs an idle restart queue and the local demo';end if;end$$;
      select private.aps_restart_learning_enqueue(${f},${quote(fixture.pilot)},${scope},'','scrap');
      select private.aps_restart_learning_enqueue(${f},${quote(fixture.pilot)},${scope},'','scrap');
      select private.aps_restart_learning_enqueue(${f},${quote(fixture.pilot)},${scope},'','line_blocked');commit;`);
    leader=spawn(psql,psqlArgs,{env,windowsHide:true});
    let output='',error='';
    leader.stdout.on('data',chunk=>{output+=chunk;});
    leader.stderr.on('data',chunk=>{error+=chunk;});
    done=new Promise((resolve,reject)=>{
      leader.once('error',reject);
      leader.once('close',resolve);
    });
    leader.stdin.write(`${begin}${service}select 'CLAIM:'||${claim}::text;\n`);
    for(let attempt=0;attempt<80&&!output.includes('\n')&&!error;attempt++) await sleep(50);
    assert.match(output,/CLAIM:/,error);
    const [first]=JSON.parse(output.split('CLAIM:')[1]);
    const [second]=JSON.parse(query(`${begin}${service}select ${claim};commit;`)[0]);
    assert.equal(first.scope_key,second.scope_key);
    assert.notEqual(first.metric,second.metric);
    assert.deepEqual(query(`${begin}${service}select ${claim};rollback;`),['[]']);
    leader.stdin.end('commit;\n');
    assert.equal(await done,0,error);
    const [generation]=query(`${begin}select generation from private.aps_restart_learning_jobs
      where ${fixtureKey} and metric='scrap';
      update private.aps_restart_learning_jobs set lease_until=clock_timestamp()-interval '1 second' where ${fixtureKey};
      commit;`);
    assert.equal(generation,'2');
    assert.notEqual(restart(),previous);
    const recovered=`${begin}select count(*) from private.aps_restart_learning_jobs where ${fixtureKey}
      and completed=generation and attempts=2 and lease is null
      and result#>>'{learning,state}'='unknown' and result#>>'{learning,observed}'='0';rollback;`;
    let count='0';
    for(let attempt=0;attempt<80&&count!=='2';attempt++){
      await sleep(250);
      [count]=query(recovered);
    }
    assert.equal(count,'2');
    assert.deepEqual(query(`${begin}${service}select public.aps_restart_finish_learning_job(${quote(first.lease)},'{}',false);rollback;`),['expired']);
    console.log('PASS two genuinely concurrent job claims, duplicate delivery coalescing and canonical worker restart recovery. Only temporary queue rows were used.');
  } finally {
    if(leader&&leader.exitCode===null&&!leader.stdin.writableEnded) leader.stdin.end('rollback;\n');
    if(done) await done;
    if(stopped) restart();
    query(`${begin}delete from private.aps_restart_learning_jobs where ${fixtureKey};commit;`);
  }
}

if(process.argv.includes('--two-session')&&!stabilityInstalled&&!scrapInstalled){
  // Both sessions roll back, so the waiter must revalidate the missing source.
  const matchingRequest=capture({req:request});
  await verifyTwoSessions(`${seed}${actor(owner)}select ${matchingRequest};`,
    `${actor(owner)}${reject(matchingRequest,'22023','aps_restart_source')}`);
  const [clean]=query(`${begin}
    select not exists(select from private.aps_restart_attempt_revisions where (factory_id,attempt_id)=(${f},${quote(first)}))
      and not exists(select from public.downtime_events where id=${quote(ids.primary)});
    rollback;`);
  assert.equal(clean,'t');
  console.log('PASS installed two-session same-request serialization and source revalidation after rollback.');
}

if(stabilityInstalled||process.argv.includes('--stability-draft')){
  assert.ok(fixture.recipe&&fixture.setupExpected);
  const stabilityFile='20261130200343_aps_phase_1d_stable_production.sql';
  const draft=readFileSync(path.join(import.meta.dirname,'..','supabase','migrations',stabilityFile),'utf8');
  assert.match(draft,/^begin;[\s\S]+\ncommit;\s*$/);
  const stabilityBody=draft.replace(/^begin;|\ncommit;\s*$/g,'');
  const setupRequest=makeId(),criterionRequest=makeId(),reviewRequest=makeId();
  const setupRevision=BigInt(fixture.setupExpected)+1n;
  const approve=({req=makeId(),expected=0,rev=setupRevision,seconds='0.250125'}={})=>
    `public.aps_restart_approve_stability_criterion(${f},${run},${rev},${expected},${quote(req)},
      'Controlled procedure R-1','Verify flow and product evidence throughout the observed interval',${seconds})`;
  const effective="current_setting('test.aps_stability_effective')::timestamptz";
  const start=`(${effective}+interval '0.125 seconds')`;
  const finish=seconds=>`(${start}+interval '${seconds} seconds')`;
  const confirm=({req=makeId(),attemptRev=1,expected=0,criterionRev=1,setupRev=setupRevision,windowStart=start,
    windowEnd=finish('0.250125'),reference='CONTROLLED-STABILITY-WINDOW-01',factoryId=factory}={})=>
    `public.aps_restart_confirm_stability(${quote(factoryId)},${quote(first)},${attemptRev},${setupRev},
      ${criterionRev},${expected},${quote(req)},${windowStart},${windowEnd},${quote(reference)})`;
  const stableRead=(rev='null',factoryId=factory)=>`public.aps_restart_stability_read(${quote(factoryId)},${quote(first)},${rev})`;
  const setupSql=`select public.aps_changeover_attest_configuration(${f},${quote(fixture.item)},${quote(fixture.pilot)},${run},
      0,${fixture.setupExpected},${quote(fixture.recipe)},'controlled-tooling','controlled-epoch',
      'Controlled stability verification',${quote(setupRequest)});`;
  const setCriterion=`select set_config('test.aps_stability_effective',${approve({req:criterionRequest})}->>'effectiveAt',true);`;
  if(learningDraft||learningInstalled){
    const draft=readFileSync(path.join(import.meta.dirname,'../supabase/migrations/20261201023143_aps_phase_1d_learning_evidence.sql'),'utf8');
    assert.match(draft,/^begin;[\s\S]+\ncommit;\s*$/);
    const posting=quote(fixture.posting.id), stop=makeId();
    const moment=(seconds,fraction='000000')=>new Date(Math.floor(Date.parse(fixture.posting.from)/1000)*1000+seconds*1000)
      .toISOString().replace(/\.000Z$/,'.'+fraction+'Z');
    const event={...initial,initiatedAt:moment(4,'000001'),firstOutputAt:moment(6),firstConformingAt:moment(7)};
    const review=({metric='scrap',expected=0,rev=1,complete=true,postings=metric==='scrap'?posting:'',req=makeId(),factoryId=factory}={})=>
      `public.aps_restart_review_learning_evidence(${quote(factoryId)},${quote(first)},${rev},${setupRevision},
        ${quote(metric)},${expected},${quote(req)},'CONTROLLED WARM INSTRUMENT REVIEW',${complete},
        array[${postings}]::uuid[],0.0000001,'Controlled coverage verification')`;
    const evidence=(metric='scrap',rev='null',factoryId=factory)=>
      `public.aps_restart_learning_evidence_read(${quote(factoryId)},${quote(first)},${quote(metric)},${rev})`;
    const portion=(rev,kg)=>`public.aps_review_scrap_portion(${f},${posting},'controlled-learning-scale','restart',${quote(first)},
      ${rev},${quote(makeId())},${kg},0.0000001,'Controlled weighed portion')`;
    const requestId=makeId();
    const context={scope:'controlled',thermal:'warm',stopBand:'[0,30)'};
    const approved=value=>({value,state:'approved',context});
    const learned=value=>({value,state:'active',context,evidence:'current'});
    const advice=(manual,estimates,enabled=true,scenario=context)=>
      `private.aps_restart_advice_pair(${enabled},${sqlInput(scenario)},${sqlInput(manual)},${sqlInput(estimates)},30)`;
    const elapsed='elapsed_to_stability', blocked='line_blocked';
    const firstConflict=advice({[elapsed]:approved('5.000000')},{[blocked]:learned('5.000001'),scrap:learned('0.1250001')});
    const secondConflict=advice({[blocked]:approved('5.000001')},{[elapsed]:learned('5.000000')});
    const queueFile='20261201024522_aps_phase_1d_durable_learning.sql';
    const queueDdl=durableDraft?readFileSync(path.join(import.meta.dirname,'../supabase/migrations',queueFile),'utf8'):'';
    if(durableDraft) assert.match(queueDdl,/^begin;[\s\S]+\ncommit;\s*$/);
    const qualFile='20261201070350_aps_phase_1d_sealed_qualification.sql';
    const qualDdl=qualificationDraft?readFileSync(path.join(import.meta.dirname,'../supabase/migrations',qualFile),'utf8'):'';
    if(qualificationDraft) assert.match(qualDdl,/^begin;[\s\S]+\ncommit;\s*$/);
    const lifecycleFile='20261201071942_aps_phase_1d_estimate_lifecycle.sql';
    const lifecycleDdl=lifecycleDraft?readFileSync(path.join(import.meta.dirname,'../supabase/migrations',lifecycleFile),'utf8'):'';
    if(lifecycleDraft) assert.match(lifecycleDdl,/^begin;[\s\S]+\ncommit;\s*$/);
    const policyReq=makeId(), protocolId=makeId(), sealReq=makeId();
    const acceptedControlPolicy={confidence:0.92,min_training:3,min_holdout:3,absolute_error:1,maximum_mae:1,
      maximum_absolute_bias:0.5,minimum_coverage:0.6,coverage_risk:0.1,evidence_days:50,validation_recency_days:10,
      review_days:10,reason:'Controlled governance fixture only'};
    const savePolicy=({req=policyReq,expected=0,policy=acceptedControlPolicy,factoryId=factory}={})=>
      `public.aps_restart_qualification_policy_save(${quote(factoryId)},${quote(fixture.pilot)},'scrap',${expected},
        ${quote(req)},${sqlInput(policy)})`;
    const freeze=(policy=1)=>`public.aps_restart_qualification_freeze(${f},${quote(first)},'scrap',${policy},${quote(protocolId)},
      transaction_timestamp()+interval '1 day','Controlled protocol fixture only')`;
    const qualRead=`public.aps_restart_qualification_read(${f},${quote(protocolId)})`;
    const seal=(req=sealReq)=>`public.aps_restart_qualification_seal(${f},${quote(protocolId)},${quote(req)},
      '{"assumptions_verified":true,"precision_verified":true,"holdout_trials_independent":true,"baseline_comparable":true,
        "reason":"Controlled review fixture only"}')`;
    const activationReq=makeId();
    const activate=({metric='scrap',req=activationReq,rev=0,enabled=true,mode='automatic',opt=true,policy=2,id=factory}={})=>
      `public.aps_restart_activation_save(${quote(id)},${quote(fixture.pilot)},${quote(metric)},${rev},${quote(req)},
        ${enabled},${quote(mode)},${opt},${policy},'Controlled rollback-only setting')`;
    const benchmark=`public.aps_restart_comparison_baseline_save(${f},${quote(first)},'scrap',0,${quote(makeId())},'Controlled baseline denial')`;
    const decide=(action,target='null',rev=0,req=makeId())=>`public.aps_restart_estimate_decide(${f},${quote(protocolId)},${rev},
      ${quote(req)},${quote(action)},${target},'Controlled rollback-only decision')`;
    const advise=`public.aps_restart_resolved_advice(${f},${quote(first)},30)`;
    const lifecycleChecks=`
      ${reject(benchmark,'22023','aps_restart_benchmark_requires_verified_evidence')}
      ${reject(activate({id:fixture.foreign}),'42501')}
      ${reject(activate({policy:1}),'40001','aps_restart_policy_stale')}
      ${reject(activate({opt:false}),'22023','aps_restart_activation_input')}
      ${reject(`public.aps_restart_estimate_publish(${f},${quote(protocolId)},null,null,'{}')`,'42501')}
      do $$declare outcome jsonb; replay jsonb; begin
        outcome:=${activate()};
        replay:=${activate()};
        if outcome is distinct from replay or outcome->>'revision' is distinct from '1' then
          raise exception 'Activation replay changed its revision'; end if;
        outcome:=${advise};
        if outcome->>'reason' is distinct from 'verifiedWarmContextRequired'
          or outcome->>'basicSeconds' is distinct from '30' or outcome->'metrics'<>'{}' then
          raise exception 'Controlled context escaped to Planning: %',outcome; end if;
      end$$;
      ${reject(activate({enabled:false,mode:'manual',opt:false,policy:'null'}),'40001','aps_restart_lifecycle_replay')}
      ${reject(activate({req:makeId()}),'40001','aps_restart_activation_stale')}
      ${reject(decide('adopt',quote(protocolId)),'P0002','aps_restart_estimate_missing')}
      reset role;
      do $$begin
        if (select count(*) from private.aps_restart_activation where factory_id=${f} and enabled)<>1
          or exists(select from private.aps_restart_activation where factory_id=${f} and metric<>'scrap') then
          raise exception 'Activation was applied outside the independent metric'; end if;
        insert into private.aps_restart_qualification_snapshot values(${f},${quote(protocolId)},'[]',
          '{"fixture":"controlled rejection path"}',${quote(sealReq)},${quote(owner)},clock_timestamp());
        insert into private.aps_restart_estimate values(${f},${quote(protocolId)},0,'{"fixture":"controlled rejection path"}',
          ${quote(owner)},clock_timestamp());
      end$$;
      ${actor(owner)}
      ${reject(decide('adopt',quote(protocolId)),'22023','aps_restart_adoption_protected')}
      do $$declare result jsonb; begin
        result:=${decide('invalidate',quote(protocolId))};
        if result->>'revision' is distinct from '1' then raise exception 'Invalidation not saved'; end if;
        result:=${decide('rollback','null',1)};
        if result->>'revision' is distinct from '2' or result->>'estimate' is not null then
          raise exception 'Authorized fallback did not persist'; end if;
      end$$;
      ${reject(decide('reassess','null',0),'40001','aps_restart_decision_stale')}
      reset role;
      ${actor(viewer)}
      ${reject(activate({req:makeId()}),'42501')}
      reset role;
      ${actor(owner)}`;
    const qualificationChecks=`
      do $$declare result jsonb; begin
        result:=${freeze()};
        if result->>'reason'<>'policyRequired' then raise exception 'A policy was assumed: %',result; end if;
        if ${savePolicy()} is distinct from '1' then raise exception 'Controlled policy not accepted'; end if;
        if ${savePolicy()} is distinct from '1' then raise exception 'Policy retry changed revision'; end if;
        result:=${freeze()};
        if result->>'reason' is distinct from 'eligibleOperationalEvidenceRequired' then
          raise exception 'Controlled evidence could start qualification: %',result; end if;
        if ${qualRead}->>'state' is distinct from 'unknown' then raise exception 'Unexpected qualification'; end if;
      end$$;
      ${reject(savePolicy({factoryId:fixture.foreign}),'42501')}
      ${reject(savePolicy({req:makeId(),policy:{...acceptedControlPolicy,min_holdout:0}}),'22023','aps_restart_qualification_policy_invalid')}
      ${reject(savePolicy({policy:{...acceptedControlPolicy,maximum_mae:1.5}}),'40001','aps_restart_policy_replay')}
      ${reject(savePolicy({req:makeId()}),'40001','aps_restart_policy_stale')}
      ${reject(seal(),'P0002','aps_restart_protocol_missing')}
      ${reject('public.aps_restart_read_qualified_learning_job(null)','42501')}
      reset role;
      do $$declare r record; begin
        select scope_key into r from private.aps_restart_learning_reviews where (factory_id,attempt_id,metric)=(${f},${quote(first)},'scrap')
          order by revision desc limit 1;
        if private.aps_restart_qual_baseline(${f},${run},'scrap',1,'') is not null
          or private.aps_restart_qual_cohort(${f},${quote(fixture.pilot)},r.scope_key,'','scrap','2000-01-01',statement_timestamp())<>'[]'
          or private.aps_restart_qual_current(${f},'scrap',jsonb_build_array(
            jsonb_build_object('id',${quote(first)},'value','100','eligible',false))) then
          raise exception 'Unsupported baseline, controlled cohort or changed evidence accepted';
        end if;
        insert into private.aps_restart_qualification_protocol values(${f},${quote(protocolId)},${quote(fixture.pilot)},
          r.scope_key,'','scrap',1,${run},${quote(first)},1,'{"value":"0","fixture":"controlled"}','[]',
          statement_timestamp(),statement_timestamp()+interval '1 day','Rollback-only protocol to verify rejection',${quote(owner)});
      end$$;
      ${actor(owner)}
      do $$begin
        perform public.aps_restart_approve_engineering_standard(${f},${run},${setupRevision},'scrap',null,0,${quote(makeId())},
          0,'Controlled scale discrepancy reference','Rollback verification of a legitimate approved zero baseline');
      end$$;
      reset role;
      do $$begin
        if (private.aps_restart_qual_baseline(${f},${run},'scrap',1,'')->>'value')::numeric is distinct from 0
          or private.aps_restart_qual_baseline(${f},${run},'scrap',1,'[0,2)') is not null then
          raise exception 'Approved zero and mismatched baseline scopes were confused'; end if;
      end$$;
      ${actor(owner)}
      ${reject(seal(),'22023','aps_restart_holdout_incomplete')}
      savepoint controlled_history;
      reset role;
      do $$declare frozen jsonb; begin
        frozen:=${evidence()};
        insert into private.aps_restart_qualification_snapshot values(${f},${quote(protocolId)},jsonb_build_array(frozen),
          '{"fixture":"controlled historical read only"}',${quote(sealReq)},${quote(owner)},clock_timestamp());
        if not private.aps_restart_qual_current(${f},'scrap',jsonb_build_array(frozen)) then
          raise exception 'Current evidence and captured history differ before correction'; end if;
      end$$;
      ${actor(owner)}
      do $$begin perform ${portion(2,'0.0123456')};end$$;
      reset role;
      do $$declare frozen jsonb; archived jsonb; begin
        select observations into frozen from private.aps_restart_qualification_snapshot
          where (factory_id,protocol_id)=(${f},${quote(protocolId)});
        archived:=${qualRead};
        if private.aps_restart_qual_current(${f},'scrap',frozen)
          or archived#>'{snapshot,observations}' is distinct from frozen
          or archived->>'state' is distinct from 'reassessment'
          or (frozen#>>'{0,value}')::numeric is distinct from 0 then
          raise exception 'Corrected evidence kept eligibility or altered immutable history';
        end if;
      end$$;
      rollback to savepoint controlled_history;
      do $$begin
        if ${qualRead}->>'state' is distinct from 'reassessment' then raise exception 'Baseline was treated as verified'; end if;
        perform ${savePolicy({req:makeId(),expected:1})};
      end$$;
      ${reject(freeze(),'40001','aps_restart_qualification_replay')}
      ${reject(seal(),'40001','aps_restart_policy_stale')}
      do $$begin
        if ${qualRead}->>'state' is distinct from 'policySuperseded'
          or ${qualRead}#>>'{policy,version}' is distinct from '1' then
          raise exception 'Superseded protocol lost its historical policy'; end if;
      end$$;
      reset role;
      ${actor(viewer)}
      ${reject(savePolicy({req:makeId()}),'42501')}
      reset role;
      set local role service_role;
      do $$begin if public.aps_restart_read_qualified_learning_job(null)->>'state' is distinct from 'superseded' then
        raise exception 'No-lease job returned qualification'; end if;end$$;
      reset role;
      ${actor(owner)}`;
    const queueChecks=`
      ${reject('public.aps_restart_claim_learning_jobs(4)','42501')}
      ${reject("public.aps_restart_read_learning_job(null)",'42501')}
      ${reject("public.aps_restart_finish_learning_job(null,'{}',false)",'42501')}
      reset role;
      do $$declare r record; begin
        if exists(select from private.aps_restart_learning_jobs where factory_id=${f}) then
          raise exception 'A demonstration generated a genuine learning job';
        end if;
        for r in select distinct scope_key,metric from private.aps_restart_learning_reviews
          where (factory_id,attempt_id)=(${f},${quote(first)}) order by metric
        loop
          perform private.aps_restart_learning_enqueue(${f},${quote(fixture.pilot)},r.scope_key,'',r.metric);
        end loop;
      end$$;
      set local role service_role;
      do $$declare jobs jsonb; job jsonb; lease uuid; result jsonb; status text; begin
        jobs:=public.aps_restart_claim_learning_jobs(3);
        if jsonb_array_length(jobs)<>3 or exists(select from jsonb_array_elements(jobs) x
          where x->>'factory_id' is distinct from ${f}) then raise exception 'Incorrect claim scope'; end if;
        if public.aps_restart_claim_learning_jobs(3)<>'[]' then raise exception 'Leases were claimed twice'; end if;
        for job in select * from jsonb_array_elements(jobs) loop
          lease:=(job->>'lease')::uuid;
          result:=public.aps_restart_read_learning_job(lease);
          if result->>'state' is distinct from 'ready' or result#>'{live,observations}' is distinct from '[]'::jsonb
            or result#>>'{live,complete}' is distinct from 'true' then raise exception 'Worker admitted a controlled cohort: %',result; end if;
          if job->>'metric'='scrap' then
            perform set_config('test.aps_restart_scrap_lease',lease::text,true);
            ${qualificationDraft||qualificationInstalled?`result:=public.aps_restart_read_qualified_learning_job(lease);
            if result#>>'{qualification,state}' is distinct from 'policySuperseded'
              or result#>>'{qualification,policy,version}' is distinct from '1' then
              raise exception 'Worker accepted a stale policy or lost reproducible version data'; end if;`:''}
            ${lifecycleDraft?`begin
              perform public.aps_restart_estimate_publish(${f},${quote(protocolId)},null,(job->>'request_id')::uuid,'{}');
              raise exception 'A missing lease published an estimate';
            exception when serialization_failure then
              if sqlerrm<>'aps_restart_estimate_stale_job' then raise; end if;
            end;
            begin
              perform public.aps_restart_estimate_publish(${f},${quote(protocolId)},lease,(job->>'request_id')::uuid,'{}');
              raise exception 'A stale controlled estimate was published';
            exception when serialization_failure then
              if sqlerrm<>'aps_restart_estimate_stale_evidence' then raise; end if;
            end;`:''}
          else
            status:=public.aps_restart_finish_learning_job(lease,'{"state":"unknown"}',job->>'metric'='line_blocked');
            if status is distinct from (case when job->>'metric'='line_blocked' then 'retry' else 'complete' end) then
              raise exception 'Incorrect retry/completion status: %',status; end if;
            if public.aps_restart_finish_learning_job(lease,'{}',false)<>'expired' then
              raise exception 'Completed lease replayed'; end if;
          end if;
        end loop;
        if public.aps_restart_claim_learning_jobs(3)<>'[]' then raise exception 'Backoff or completion ignored'; end if;
      end$$;
      reset role;
      ${actor(owner)}
      do $$begin perform ${portion(2,'0.0123456')};end$$;
      reset role;
      set local role service_role;
      do $$declare old_lease uuid:=current_setting('test.aps_restart_scrap_lease')::uuid; claimed jsonb; status text; begin
        if public.aps_restart_read_learning_job(old_lease)->>'state'<>'superseded' then raise exception 'Stale lease read'; end if;
        status:=public.aps_restart_finish_learning_job(old_lease,'{"state":"obsolete"}',false);
        if status is distinct from 'superseded' then raise exception 'A correction failed to supersede the generation'; end if;
        claimed:=public.aps_restart_claim_learning_jobs(1);
        if jsonb_array_length(claimed)<>1 or claimed#>>'{0,metric}' is distinct from 'scrap'
          or claimed#>>'{0,lease}' is not distinct from old_lease::text then raise exception 'Correction was not requeued'; end if;
        perform public.aps_restart_finish_learning_job((claimed#>>'{0,lease}')::uuid,'{"state":"unknown"}',false);
      end$$;
      reset role;
      ${actor(owner)}`;
    const prepareLearning=`
      ${seed}
      insert into public.downtime_events(id,factory_id,work_center_id,stop_nature,planned_activity,started_at,ended_at,created_by,approved_by,approved_at)
        values(${quote(stop)},${f},${quote(ids.lineMachine)},'planned','planned_process',${quote(moment(2))},${quote(moment(5))},
          ${quote(owner)},${quote(owner)},${quote(moment(6))});
      ${actor(owner)}
      ${setupSql}
      ${setCriterion}
      do $$begin perform pg_sleep(0.5);end$$;
      do $$begin
        perform ${capture({stop,payload:event})};
        perform ${confirm()};
      end$$;`;
    if((planningDraft||planningInstalled)&&!isolatedLifecycle){
      const file='20261201102221_aps_phase_1d_planning_discovery.sql';
      const ddl=readFileSync(path.join(import.meta.dirname,'../supabase/migrations',file),'utf8');
      assert.match(ddl,/^begin;[\s\S]+\ncommit;\s*$/);
      const item=quote(fixture.item),pilot=quote(fixture.pilot);
      const readPlan=(extra='',factoryId=factory)=>`public.aps_restart_plan_advisory(${quote(factoryId)},${item}${extra})`;
      const proposed=readPlan(`,null,${pilot},statement_timestamp()+interval '2 days'`);
      const openStop=quote(makeId());
      const continuousRun=quote(makeId());
      const unplannedStop=makeId();
      const longStop=makeId();
      const longRestart={...initial,initiatedAt:ts(6,'250125'),firstOutputAt:ts(8),firstConformingAt:ts(9)};
      const [before,...output]=query(`${begin}${accounting};
        ${planningInstalled?'':ddl.replace(/^begin;|\ncommit;\s*$/g,'')}
        ${actor(owner)}
        ${reject(readPlan('',fixture.foreign),'42501')}
        ${reject(readPlan(`,null,${pilot},null`),'22023','aps_restart_plan_input')}
        select 'default|'||${readPlan()}::text;
        select 'future|'||${proposed}::text;
        select 'stale|'||${readPlan(',2147483647')}::text;
        savepoint continuous_fixture;
        reset role;
        update private.production_execution_runs set state='FINISHED',ended_at=statement_timestamp()-interval '30 seconds'
          where (factory_id,id)=(${f},${run});
        insert into private.production_execution_runs(id,factory_id,item_id,line_id,started_at,state,planned,
          effective_start,effective_finish,recorded_before)
        values(${continuousRun},${f},${item},${pilot},statement_timestamp()-interval '10 seconds','ACTIVE','{}',
          statement_timestamp()-interval '10 seconds',statement_timestamp()+interval '1 hour','{}');
        ${actor(owner)}
        select 'continuous|'||${readPlan()}::text;
        rollback to savepoint continuous_fixture;
        savepoint maintenance_fixture;
        reset role;
        insert into public.maintenance_schedule_resources(factory_id,schedule_id,resource_kind,line_id,impact_reason,evidence)
        select ${f},s.id,'LINE',${pilot},'Controlled Planning advisory scope','{"fixture":"controlledRestart"}'::jsonb
          from public.maintenance_schedules s where s.factory_id=${f} and s.state='CONFIRMED' order by s.id limit 1;
        ${actor(owner)}
        select 'maintenance|'||${proposed}::text;
        rollback to savepoint maintenance_fixture;
        reset role;
        ${prepareLearning}
        do $$begin
          perform ${portion(0,'0.1250001')};
          perform ${review({metric:elapsed})};
          perform ${review({metric:blocked})};
          perform ${review()};
        end$$;
        select 'physical|'||${readPlan()}::text;
        savepoint stale_configuration_fixture;
        select public.aps_changeover_attest_configuration(${f},${item},${pilot},${run},
          0,${setupRevision},${quote(fixture.recipe)},'controlled-tooling','revised-controlled-epoch',
          'Controlled configuration revision',${quote(makeId())});
        select 'staleConfiguration|'||${readPlan()}::text;
        rollback to savepoint stale_configuration_fixture;
        savepoint prolonged_fixture;
        reset role;
        insert into public.downtime_events(id,factory_id,work_center_id,stop_nature,planned_activity,started_at,ended_at,
          created_by,approved_by,approved_at)
        values(${quote(unplannedStop)},${f},${quote(ids.lineMachine)},'unplanned',null,${quote(ts(-5100))},${quote(ts(-4501))},
            ${quote(owner)},null,null),
          (${quote(longStop)},${f},${quote(ids.lineMachine)},'planned','planned_process',${quote(ts(-4500))},${quote(ts(7))},
            ${quote(owner)},${quote(owner)},${quote(ts(7))});
        ${actor(owner)}
        ${reject(capture({id:makeId(),stop:unplannedStop,payload:longRestart}),'22023','aps_restart_source')}
        select ${capture({id:makeId(),stop:longStop,payload:longRestart})};
        select 'prolonged|'||${readPlan()}::text;
        rollback to savepoint prolonged_fixture;
        reset role;
        insert into public.downtime_events(id,factory_id,work_center_id,stop_nature,started_at,created_by,blocking_at_start)
          values(${openStop},${f},${quote(ids.lineMachine)},'unplanned',statement_timestamp()-interval '1 minute',${quote(owner)},true);
        ${actor(owner)}
        select 'open|'||${readPlan()}::text;
        reset role;
        ${accounting};
        rollback;`);
      assert.equal(before,output.at(-1));
      const cases=Object.fromEntries(output.filter(row=>/^(default|future|stale|continuous|maintenance|physical|staleConfiguration|prolonged|open)\|/.test(row)).map(row=>{
        const split=row.indexOf('|');
        return [row.slice(0,split),JSON.parse(row.slice(split+1))];
      }));
      assert.equal(cases.default.state,'confirmedStartup',JSON.stringify(cases));
      assert.equal(cases.future.state,'verifiedFutureContextRequired',JSON.stringify(cases));
      assert.equal(cases.future.proposed,true);
      assert.equal(cases.stale.state,'planChanged');
      assert.equal(cases.continuous.state,'continuousCurrentRun');
      assert.equal(cases.maintenance.state,'maintenanceHold',JSON.stringify(cases));
      assert.equal(cases.physical.state,'observedRestart',JSON.stringify(cases));
      assert.deepEqual(Object.values(cases.physical.readiness),Array(3).fill('verifiedEvidenceRequired'));
      assert.equal(cases.staleConfiguration.state,'observedRestart');
      assert.deepEqual(Object.values(cases.staleConfiguration.readiness),Array(3).fill('verifiedEvidenceRequired'));
      assert.equal(cases.prolonged.state,'observedRestart',JSON.stringify(cases.prolonged));
      assert.equal(cases.prolonged.stopDurationSeconds,'4506.250125');
      assert.equal(cases.open.state,'physicalStopOpen',JSON.stringify(cases));
      assert.ok(Object.values(cases).every(row=>row.capacitySource==='basic'&&!Object.keys(row.metrics??{}).length));
      assert.equal(query(`${begin}select to_regprocedure('public.aps_restart_plan_advisory(uuid,uuid,integer,uuid,timestamp with time zone)') is ${planningInstalled?'not ':''}null;
        rollback;`)[0],'t');
      if(planningInstalled){
        const readOnly=query(`${begin.replace('repeatable read','repeatable read read only')}
          ${actor(owner)}
          select ${readPlan()}->>'state';rollback;`);
        assert.equal(readOnly[0],'confirmedStartup');
      }
      console.log(`PASS ${planningInstalled?'installed':'draft'} Planning discovery: confirmed startup, proposed gap unverified, stale plan and configuration, continuous run, observed and prolonged restart, unplanned-source rejection, maintenance hold, open stop and controlled readiness exclusion.`);
      process.exit(0);
    }
    if(isolatedLifecycle){
      const readinessDdl=readinessDraft?readFileSync(path.join(import.meta.dirname,
        '../supabase/migrations/20261201104645_aps_phase_1d_readiness_policy_binding.sql'),'utf8'):'';
      if(readinessDraft) assert.match(readinessDdl,/^begin;[\s\S]+\ncommit;\s*$/);
      // Transaction-local code instrumentation, visible only to this psql session.
      // It supplies a separate controlled-eligible flag. Genuine eligibility,
      // capture provenance, durable intake, and the Planning reader stay intact.
      const patch=(signature,edits)=>`do $patch$declare source text:=pg_get_functiondef(${quote(signature)}::regprocedure);
        begin ${edits.map(([old,next])=>`
          if cardinality(string_to_array(source,${quote(old)}))<>2 then
            raise exception 'Controlled patch landmark absent or repeated: %',${quote(old)}; end if;
          source:=replace(source,${quote(old)},${quote(next)});`).join('')}
        execute source; end$patch$;`;
      const isolatedPatches=[
        patch('public.aps_restart_learning_evidence_read(uuid,uuid,text,bigint)',[
          ["'current',is_current","'current',is_current,'controlled_eligible',is_current and live->>'site_evidence'='demonstration' and live->>'state'='measured' and live->>'stabilityConfirmedAt' is not null and exists(select from pg_temp.controlled_restart_points p where (p.factory_id,p.attempt_id)=(p_factory,p_attempt))"],
        ]),
        patch('private.aps_restart_qual_cohort(uuid,uuid,text,text,text,timestamp with time zone,timestamp with time zone)',[
          ["r.projection->>'site_evidence'='operational'","r.projection->>'site_evidence'='demonstration' and exists(select from pg_temp.controlled_restart_points p where (p.factory_id,p.attempt_id)=(r.factory_id,r.attempt_id))"],
          ["sample->>'eligible'='true'","sample->>'controlled_eligible'='true'"],
        ]),
        patch('public.aps_restart_qualification_freeze(uuid,uuid,text,bigint,uuid,timestamp with time zone,text)',[
          ["review->>'eligible' is distinct from 'true' or review->>'site_evidence' is distinct from 'operational'",
            "review->>'controlled_eligible' is distinct from 'true' or review->>'site_evidence' is distinct from 'demonstration'"],
        ]),
        patch('public.aps_restart_comparison_baseline_save(uuid,uuid,text,bigint,uuid,text)',[
          ["sample->>'eligible' is distinct from 'true' or sample->>'site_evidence' is distinct from 'operational'",
            "sample->>'controlled_eligible' is distinct from 'true' or sample->>'site_evidence' is distinct from 'demonstration'"],
        ]),
        patch('public.aps_restart_estimate_publish(uuid,uuid,uuid,uuid,jsonb)',[
          ["x->>'eligible' is distinct from 'true' or x->>'current' is distinct from 'true'",
            "x->>'controlled_eligible' is distinct from 'true' or x->>'eligible' is distinct from 'false' or x->>'current' is distinct from 'true'"],
          ["x->>'site_evidence' is distinct from 'operational'",
            "x->>'site_evidence' is distinct from 'demonstration' or not exists(select from pg_temp.controlled_restart_points pt where (pt.factory_id,pt.attempt_id)=(f,(x->>'id')::uuid))"],
        ]),
      ].join('\n');
      const suppressFixtureAccounting=patch('private.account_production_stock()',[
        ['if not private.production_stock_enabled(new.factory_id)then return new;end if;',
          'if exists(select from pg_temp.controlled_restart_points p where (p.factory_id,p.entry_id)=(new.factory_id,new.id)) then return new; end if; if not private.production_stock_enabled(new.factory_id)then return new;end if;'],
      ]);
      const planningShadow=[
        patch('private.aps_restart_plan_readiness(uuid,uuid)',[
          ["sample->>'eligible' is distinct from 'true' or sample->>'site_evidence' is distinct from 'operational'",
            "sample->>'controlled_eligible' is distinct from 'true' or sample->>'site_evidence' is distinct from 'demonstration'"],
        ]),
        patch('public.aps_restart_resolved_advice(uuid,uuid,numeric)',[
          ["sample->>'eligible'='true'","sample->>'controlled_eligible'='true' and sample->>'site_evidence'='demonstration'"],
        ]),
      ].join('\n');
      const client=spawn(psql,psqlArgs,{env,windowsHide:true});
      let errors='', pending, competing;
      client.stderr.on('data',chunk=>{errors+=chunk;});
      createInterface({input:client.stdout}).on('line',line=>{
        if(!pending) return;
        if(line===pending.marker){
          const {resolve,rows}=pending;
          pending=undefined;
          resolve(rows);
        } else pending.rows.push(line);
      });
      const done=new Promise(resolve=>client.once('close',resolve));
      client.once('error',error=>pending?.reject(error));
      done.then(status=>pending?.reject(new Error(`Controlled psql exited ${status}: ${errors}`)));
      const exchange=sql=>new Promise((resolve,reject)=>{
        assert.equal(pending,undefined);
        const marker='controlled-'+makeId();
        pending={marker,rows:[],resolve,reject};
        client.stdin.write(`${sql}\n\\echo ${marker}\n`);
      });
      const scalar=async(expression)=>JSON.parse((await exchange(`select to_jsonb(${expression})::text;`)).at(-1));
      const service='reset role;set local role service_role;';
      const authOwner=`reset role;${actor(owner)}`;
      const metrics=[elapsed,blocked,'scrap'];
      const controlPolicy={...acceptedControlPolicy,minimum_coverage:0.4,absolute_error:0.05,
        maximum_mae:0.05,maximum_absolute_bias:0.03,reason:'CONTROLLED ROLLBACK ONLY'};
      const coalesceAt=(n)=>`(current_setting('test.aps_restart_point_time')::timestamptz+interval '${n} seconds')`;
      const insertedPoints=[];
      const stamp=sql=>`to_char(${sql},'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
      const functionHashes=`select jsonb_agg(md5(pg_get_functiondef(oid)) order by oid)
        from pg_proc where proname in ('aps_restart_learning_evidence_read','aps_restart_qual_cohort','aps_restart_qualification_freeze',
          'aps_restart_qualification_seal','aps_restart_read_qualified_learning_job','aps_restart_resolved_advice','account_production_stock',
          'aps_restart_estimate_publish','aps_restart_comparison_baseline_save','aps_restart_plan_advisory','aps_restart_plan_readiness');`;
      const priorFunctions=query(`${begin}${functionHashes}rollback;`)[0];
      let productionPublish;
      const durableProtected=accountingFor({'public.production_entries':
        ' and id not in (select entry_id from pg_temp.controlled_restart_points)'},
        [...protectedTables,'private.production_stock_movements','private.production_stock_reservations']);
      const measure=async(delta)=>{
        const point={attempt:makeId(),stop:makeId(),entry:makeId(),ref:'CONTROLLED-'+makeId()};
        insertedPoints.push(point);
        const initialized=coalesceAt(0.006), ended=coalesceAt(0.025+delta), output=coalesceAt(0.035+delta);
        const conforming=coalesceAt(0.045+delta), windowStart=coalesceAt(0.085+delta), windowEnd=coalesceAt(0.105+delta);
        const mass=(0.12+delta).toFixed(6);
        await exchange(`reset role; select set_config('test.aps_restart_point_time',clock_timestamp()::text,true);
          select pg_sleep(0.135);
          insert into pg_temp.controlled_restart_points values(${f},${quote(point.attempt)},${quote(point.entry)});
          insert into public.production_entries(id,factory_id,order_id,line_id,produced,good_quantity,scrap_quantity,effective_good,
            effective_scrap,original_scrap_kg,effective_scrap_kg,original_startup_kg,effective_startup_kg,created_by,
            attribution_version,request_payload_version,request_payload,recording_kind,execution_key,execution_started_at,
            original_occurrence_key,effective_occurrence_key,original_period_start,original_period_end,
            effective_period_start,effective_period_end,time_precision)
          values(${quote(point.entry)},${f},${quote(fixture.item)},${quote(fixture.pilot)},0,0,0,0,0,
            0.75,0.75,0,0,${quote(owner)},1,1,'{"fixture":"controlledRestart"}','ACTIVE_ORDINARY',
            encode(sha256(convert_to(${quote(point.attempt)},'UTF8')),'hex'),
            ${coalesceAt(0)},(select original_occurrence_key from public.production_entries where id=${posting}),
            (select effective_occurrence_key from public.production_entries where id=${posting}),${coalesceAt(0)},${coalesceAt(0.13)},
            ${coalesceAt(0)},${coalesceAt(0.13)},'SHIFT_PERIOD');
          insert into public.downtime_events(id,factory_id,work_center_id,stop_nature,planned_activity,started_at,ended_at,created_by,approved_by,approved_at)
            values(${quote(point.stop)},${f},${quote(ids.lineMachine)},'planned','planned_process',${coalesceAt(0)},${ended},
              ${quote(owner)},${quote(owner)},${conforming});
          ${authOwner}
          select public.aps_restart_capture_pilot(${f},${quote(point.attempt)},${quote(makeId())},0,${run},${quote(point.stop)},
            jsonb_build_object('initiatedAt',${stamp(initialized)},'firstOutputAt',${stamp(output)},'firstConformingAt',${stamp(conforming)},
              'precisionSeconds',0.000001,'reason','Controlled evidence only'));
          select public.aps_restart_confirm_stability(${f},${quote(point.attempt)},1,${setupRevision},1,0,${quote(makeId())},
            ${windowStart},${windowEnd},'CONTROLLED-STABILITY-${point.attempt}');
          select public.aps_review_scrap_portion(${f},${quote(point.entry)},${quote(point.ref)},'restart',${quote(point.attempt)},0,
            ${quote(makeId())},${mass},0.000001,'Controlled weighed portion');
          ${metrics.map(metric=>`select public.aps_restart_review_learning_evidence(${f},${quote(point.attempt)},1,${setupRevision},
            ${quote(metric)},0,${quote(makeId())},'CONTROLLED VERIFIED WARM',true,
            array[${metric==='scrap'?quote(point.entry):''}]::uuid[],0.000001,'Controlled physical review');`).join('')}
          `);
        return point;
      };
      const approval=(metric,mode,policy,revision=0)=>`public.aps_restart_activation_save(${f},${quote(fixture.pilot)},
        ${quote(metric)},${revision},${quote(makeId())},true,${quote(mode)},${mode==='automatic'},${policy},'Controlled trial only')`;
      const decision=(protocol,rev,action,target,req=makeId())=>`public.aps_restart_estimate_decide(${f},${quote(protocol)},${rev},${quote(req)},
        ${quote(action)},${target?quote(target):'null'},'Controlled lifecycle only')`;
      const reader=(protocol)=>`public.aps_restart_qualification_read(${f},${quote(protocol)})`;
      const plans=(point)=>`public.aps_restart_resolved_advice(${f},${quote(point.attempt)},30)`;
      const currentPlan=`public.aps_restart_plan_advisory(${f},${quote(fixture.item)})`;
      const verifyPlanning=async(expected,readiness={})=>{
        if(!planningInstalled) return;
        const live=await scalar(currentPlan);
        assert.equal(live.state,'observedRestart');
        assert.equal(live.capacitySource,'basic');
        assert.deepEqual(live.metrics,{});
        assert.deepEqual(Object.values(live.readiness),Array(3).fill('verifiedEvidenceRequired'));
        await exchange(`savepoint controlled_planning;reset role;${planningShadow}${authOwner}`);
        const observed=await scalar(currentPlan);
        await exchange(`rollback to savepoint controlled_planning;release savepoint controlled_planning;${authOwner}`);
        assert.equal(observed.state,'observedRestart');
        assert.equal(observed.capacitySource,'basic');
        assert.deepEqual(Object.keys(observed.metrics).sort(),Object.keys(expected).sort(),JSON.stringify(observed));
        for(const [key,source] of Object.entries(expected)){
          assert.equal(observed.metrics[key].source,source);
        }
        for(const [key,reason] of Object.entries(readiness)) assert.equal(observed.readiness[key],reason);
        return observed;
      };
      const proveNoPlanning=async(point)=>{
        const result=await scalar(plans(point));
        assert.deepEqual(result.metrics,{});
        assert.equal(result.timeSource,'basic');
        assert.equal(result.basicSeconds,'30');
        assert.equal(result.reason,'verifiedWarmContextRequired');
      };
      const freezeAndHold=async(point)=>{
        await exchange(authOwner);
        const end=(await exchange("select (clock_timestamp()+interval '3 seconds')::text;")).at(-1);
        const protocols=Object.fromEntries(metrics.map(metric=>[metric,makeId()]));
        for(const metric of metrics){
          const result=await scalar(`public.aps_restart_qualification_freeze(${f},${quote(point.attempt)},${quote(metric)},1,
            ${quote(protocols[metric])},${quote(end)},'Controlled prospective freeze')`);
          assert.equal(result.state,'frozen',JSON.stringify(result));
        }
        const attestation=sqlInput({assumptions_verified:true,precision_verified:true,holdout_trials_independent:true,
          baseline_comparable:true,reason:'CONTROLLED later independent comparison'});
        const sealFor=(metric,req)=>`public.aps_restart_qualification_seal(${f},${quote(protocols[metric])},${quote(req)},${attestation})`;
        await exchange(reject(sealFor(metrics[0],makeId()),'22023','aps_restart_holdout_incomplete'));
        const validation=[];
        for(const delta of [0.005,0.0055,0.0045]) validation.push(await measure(delta));
        await exchange(`select pg_sleep(greatest(0,extract(epoch from ${quote(end)}::timestamptz-clock_timestamp())+0.04));`);
        const historical={};
        for(const metric of metrics){
          const req=makeId();
          const sealed=await scalar(sealFor(metric,req));
          assert.equal(sealed.state,'sealed',JSON.stringify(sealed));
          assert.deepEqual(await scalar(sealFor(metric,req)),sealed);
          const data=await scalar(reader(protocols[metric]));
          assert.equal(data.state,'current',JSON.stringify(data));
          assert.equal(data.protocol.baseline_reference.sourceAttempt,point.attempt);
          assert.equal(data.protocol.baseline_reference.sourceRevision,'1');
          assert.ok(data.snapshot.observations.every(row=>row.site_evidence==='demonstration'&&row.eligible===false&&row.controlled_eligible===true));
          assert.equal(new Set(data.snapshot.observations.map(row=>row.block)).size,data.snapshot.observations.length);
          assert.deepEqual(data.snapshot.observations.filter(row=>row.observed_at>data.protocol.train_through).map(row=>row.id),
            validation.map(point=>point.attempt));
          historical[metric]=data;
        }
        return {protocols,validation,historical};
      };
      const publishCycle=async cycle=>{
        await exchange(service);
        const outcomes={};
        const outputs={};
        const count=await processChangeoverJobs({
          claim:()=>scalar('public.aps_restart_claim_learning_jobs(3)'),
          read:lease=>scalar(`public.aps_restart_read_qualified_learning_job(${quote(lease)})`),
          evidenceStatus:qualification=>({state:qualification.state}),
          evaluate:qualification=>evaluateFrozenRestart({...qualification,snapshot:{...qualification.snapshot,
            observations:qualification.snapshot.observations.map(row=>({...row,eligible:row.controlled_eligible}))}}),
          publish:async(job,_actor,protocol,evaluation)=>{
            assert.equal(protocol,cycle.protocols[job.metric]);
            const args=`${f},${quote(protocol)},${quote(job.lease)},${quote(job.request_id)},${sqlInput(evaluation)}`;
            // Use the exact production publisher on the same controlled seal
            // before restoring instrumentation. It must reject the sources.
            await exchange(`savepoint production_provenance;reset role;${productionPublish};
              ${service}${reject(`public.aps_restart_estimate_publish(${args})`,'22023','aps_restart_estimate_ineligible_snapshot')}
              rollback to savepoint production_provenance;release savepoint production_provenance;${service}`);
            for(const field of ['id','revision']){
              const evidence=evaluation.evidence.map((row,index)=>index?row:{...row,[field]:field==='id'?makeId():999});
              await exchange(reject(`public.aps_restart_estimate_publish(${f},${quote(protocol)},${quote(job.lease)},
                ${quote(job.request_id)},${sqlInput({...evaluation,evidence})})`,'22023','aps_restart_estimate_evidence_mismatch'));
            }
            const result=await scalar(`public.aps_restart_estimate_publish(${args})`);
            assert.equal(result.published,true);
            assert.deepEqual(await scalar(`public.aps_restart_estimate_publish(${args})`),result);
            outcomes[job.metric]=result;
            return result;
          },
          finish:async(lease,result,retry)=>{
            outputs[lease]=result;
            await scalar(`public.aps_restart_finish_learning_job(${quote(lease)},${sqlInput(result)},${retry})`);
          },
        });
        assert.equal(count,3);
        assert.equal(Object.keys(outcomes).length,3,JSON.stringify(outputs));
        assert.ok(Object.values(outputs).every(result=>result.learning?.observed===0&&result.evidence?.state==='current'));
        return outcomes;
      };
      try {
        await exchange(`${begin}set local statement_timeout='20s';
          do $$begin if to_regclass('private.aps_restart_estimate') is ${lifecycleInstalled?'':'not '}null or
            not exists(select from public.factories where id=${f} and is_demo) or
            exists(select from private.aps_restart_learning_jobs) or exists(select from private.aps_restart_qualification_policy)
            then raise exception 'Controlled trial requires the clean canonical demo';end if;end$$;
          ${lifecycleDdl.replace(/^begin;|\ncommit;\s*$/g,'')}
          ${readinessDdl.replace(/^begin;|\ncommit;\s*$/g,'')}
          create temp table controlled_restart_points(factory_id uuid,attempt_id uuid primary key,entry_id uuid unique) on commit drop;
          ${suppressFixtureAccounting}
          ${seed}
          ${authOwner}
          ${setupSql}
          select ${approve({seconds:'0.020000'})};
          `);
        const before=(await exchange('reset role;'+durableProtected+';'))[0];
        productionPublish=await scalar("pg_get_functiondef('public.aps_restart_estimate_publish(uuid,uuid,uuid,uuid,jsonb)'::regprocedure)");
        const training=[];
        for(const delta of [0,0.005,0.01]) training.push(await measure(delta));
        const anchor=training[0];
        const sample=await scalar(`public.aps_restart_learning_evidence_read(${f},${quote(anchor.attempt)},'scrap')`);
        assert.equal(sample.site_evidence,'demonstration');
        assert.equal(sample.eligible,false);
        await exchange(reject(`public.aps_restart_comparison_baseline_save(${f},${quote(anchor.attempt)},'scrap',0,${quote(makeId())},
          'CONTROLLED rejection before instrumentation')`,'22023','aps_restart_benchmark_requires_verified_evidence'));
        await exchange(`reset role;${isolatedPatches}${authOwner}`);
        for(const metric of metrics){
          const authCall=`public.aps_restart_qualification_policy_save(${f},${quote(fixture.pilot)},${quote(metric)},0,
            ${quote(makeId())},${sqlInput(controlPolicy)})`;
          assert.equal(await scalar(authCall),'1');
        }
        await verifyPlanning({},Object.fromEntries(metrics.map(metric=>[metric,'comparableBaselineRequired'])));
        for(const metric of metrics){
          const result=await scalar(`public.aps_restart_comparison_baseline_save(${f},${quote(anchor.attempt)},${quote(metric)},0,
            ${quote(makeId())},'CONTROLLED exact comparable prior restart')`);
          assert.equal(result.use,'comparisonOnly');
        }
        const a=await freezeAndHold(anchor);
        await exchange(reject(`public.aps_restart_estimate_publish(${f},${quote(a.protocols.scrap)},null,null,'{}')`,'42501'));
        const firstPublished=await publishCycle(a);
        assert.ok(Object.values(firstPublished).every(result=>result.adopted===false));
        await exchange(authOwner);
        await verifyPlanning({},Object.fromEntries(metrics.map(metric=>[metric,'readyForEngineeringReview'])));
        if(planningInstalled){
          await exchange('savepoint stale_readiness_policy;');
          assert.equal(await scalar(`public.aps_restart_qualification_policy_save(${f},${quote(fixture.pilot)},${quote(elapsed)},1,
            ${quote(makeId())},${sqlInput({...controlPolicy,reason:'CONTROLLED revised readiness policy'})})`),'2');
          await verifyPlanning({},{
            [elapsed]:'qualifiedEstimateRequired',
            [blocked]:'readyForEngineeringReview',
            scrap:'readyForEngineeringReview',
          });
          await exchange('rollback to savepoint stale_readiness_policy;release savepoint stale_readiness_policy;');
        }
        assert.equal((await scalar(approval(elapsed,'assisted','null'))).revision,'1');
        assert.equal((await scalar(approval('scrap','automatic',1))).revision,'1');
        assert.equal((await scalar(decision(a.protocols[elapsed],0,'adopt',a.protocols[elapsed]))).revision,'1');
        assert.equal((await scalar(decision(a.protocols.scrap,0,'adopt',a.protocols.scrap))).revision,'1');
        await proveNoPlanning(anchor);
        await verifyPlanning({[elapsed]:'learned',scrap:'learned'});
        assert.equal((await scalar(approval(blocked,'automatic',1))).revision,'1');
        const b=await freezeAndHold(anchor);
        const secondPublished=await publishCycle(b);
        assert.equal(secondPublished[elapsed].adopted,false);
        assert.equal(secondPublished[blocked].adopted,true);
        assert.equal(secondPublished.scrap.adopted,true);
        await exchange(authOwner);
        assert.equal((await scalar(decision(b.protocols[elapsed],1,'adopt',b.protocols[elapsed]))).revision,'2');
        assert.equal((await scalar(decision(b.protocols[elapsed],2,'rollback',a.protocols[elapsed]))).revision,'3');
        await verifyPlanning({[elapsed]:'learned',[blocked]:'learned',scrap:'learned'});
        const corrected=b.validation[1];
        await scalar(`public.aps_review_scrap_portion(${f},${quote(corrected.entry)},${quote(corrected.ref)},'restart',
          ${quote(corrected.attempt)},1,${quote(makeId())},0.123456,0.000001,'Controlled corrected portion')`);
        const changed=await scalar(reader(b.protocols.scrap));
        assert.equal(changed.state,'reassessment');
        assert.deepEqual(changed.snapshot,b.historical.scrap.snapshot);
        assert.equal((await scalar(reader(b.protocols[blocked]))).state,'current');
        assert.equal((await scalar(reader(a.protocols.scrap))).state,'current');
        await verifyPlanning({[elapsed]:'learned',[blocked]:'learned'},{scrap:'reassessmentRequired'});
        await exchange(service);
        const pendingJobs=await scalar('public.aps_restart_claim_learning_jobs(3)');
        const requeued=pendingJobs.find(job=>job.metric==='scrap');
        assert.ok(requeued,'Scrap correction did not requeue its metric');
        await exchange(reject(`public.aps_restart_estimate_publish(${f},${quote(b.protocols.scrap)},${quote(requeued.lease)},
          ${quote(requeued.request_id)},'{}')`,'40001','aps_restart_estimate_stale_evidence'));
        await exchange(authOwner);
        assert.equal((await scalar(decision(b.protocols.scrap,2,'reassess'))).revision,'3');
        assert.equal((await scalar(decision(b.protocols.scrap,3,'invalidate',b.protocols.scrap))).revision,'4');
        await exchange(reject(decision(b.protocols.scrap,4,'rollback',b.protocols.scrap),'40001','aps_restart_adoption_stale_evidence'));
        assert.equal((await scalar(decision(b.protocols.scrap,4,'rollback',a.protocols.scrap))).revision,'5');
        await scalar(`public.aps_restart_approve_engineering_standard(${f},${run},${setupRevision},'scrap',null,0,${quote(makeId())},
          0,'CONTROLLED approved zero','Controlled manual precedence')`);
        await exchange(reject(decision(b.protocols.scrap,5,'adopt',a.protocols.scrap),'22023','aps_restart_adoption_protected'));
        await proveNoPlanning(anchor);
        const engineering=await verifyPlanning({[elapsed]:'learned',[blocked]:'learned',scrap:'engineering'},{scrap:'engineeringStandard'});
        if(planningInstalled) assert.equal(Number(engineering.metrics.scrap.value),0);
        // A stop reclassified as changeover cannot keep qualifying as restart.
        await exchange(`reset role;
          insert into public.downtime_classification_corrections(factory_id,event_id,stop_nature,planned_activity,note,corrected_by)
            values(${f},${quote(b.validation[2].stop)},'planned','changeover','Controlled cross-feature evidence correction',${quote(owner)});
          ${authOwner}`);
        for(const metric of [elapsed,blocked]){
          const reclassified=await scalar(reader(b.protocols[metric]));
          assert.equal(reclassified.state,'reassessment');
          assert.deepEqual(reclassified.snapshot,b.historical[metric].snapshot);
          assert.equal((await scalar(reader(a.protocols[metric]))).state,'current');
        }
        await proveNoPlanning(anchor);
        if(planningInstalled){
          const reclassified=await scalar(currentPlan);
          assert.equal(reclassified.state,'restartEvidenceIncomplete');
          assert.equal(reclassified.timeSource,'basic');
          assert.deepEqual(reclassified.metrics,{});
        }
        await exchange(reject(`public.aps_restart_qualification_read(${quote(fixture.foreign)},${quote(a.protocols.scrap)})`,'42501'));
        await exchange(`reset role;${actor(viewer)}${reject(approval('scrap','automatic',1),'42501')}`);
        await exchange(`reset role;${durableProtected};`);
        assert.equal((await exchange(durableProtected+';'))[0],before);
        // An independent backend must still see the genuine pre-test contract.
        assert.deepEqual(query(`${begin}
          select ${lifecycleInstalled?'not exists(select from private.aps_restart_estimate)':"to_regclass('private.aps_restart_estimate') is null"};
          select count(*) from private.aps_restart_learning_reviews where attempt_id=${quote(anchor.attempt)};
          ${functionHashes}
          rollback;`),['t','0',priorFunctions]);
        await exchange('reset role;');
        const leaderPid=await scalar('pg_backend_pid()');
        const contenderName='aps-controlled-contender-'+makeId();
        const contender=spawn(psql,psqlArgs,{env:{...env,PGAPPNAME:contenderName},windowsHide:true});
        let contenderOutput='',contenderErrors='';
        contender.stdout.on('data',chunk=>{contenderOutput+=chunk;});
        contender.stderr.on('data',chunk=>{contenderErrors+=chunk;});
        competing=new Promise(resolve=>contender.once('close',exitCode=>resolve({exitCode,contenderOutput,contenderErrors})));
        contender.stdin.end(`${begin.replace('begin isolation level repeatable read;','begin;')}${actor(owner)}
          select public.aps_restart_qualification_policy_save(${f},${quote(fixture.pilot)},'scrap',0,${quote(makeId())},${sqlInput(controlPolicy)});
          rollback;\n`);
        let waited=false;
        for(let poll=0;poll<50&&!waited;poll++){
          waited=query(`select exists(select from pg_stat_activity where application_name=${quote(contenderName)}
            and ${leaderPid}=any(pg_blocking_pids(pid))); `)[0]==='t';
          if(!waited) await sleep(40);
        }
        assert.equal(waited,true,'A concurrent authorized policy write did not wait on the lifecycle factory lock');
        console.log('PASS actual controlled freeze, seal and worker publication for all three metrics with Planning disabled.');
        console.log('PASS assisted and automatic adoption, partial coverage, supersession, correction, invalidation, rollback and historical reproducibility.');
        console.log('PASS genuine reader and queue exclusion, unchanged accounting, factory permissions and out-of-transaction isolation.');
        if(planningInstalled) console.log('PASS installed Planning connected to controlled capture, missing baseline, current policy readiness, stale policy isolation by metric, independent adoption, correction and fallback. Genuine Planning stayed isolated.');
      } finally {
        client.stdin.end('rollback;\n');
        const status=await done;
        if(status) console.error(errors);
      }
      assert.equal(await done,0,errors);
      const contenderResult=await competing;
      assert.equal(contenderResult.exitCode,0,contenderResult.contenderErrors);
      assert.equal(contenderResult.contenderOutput.trim(),'1');
      console.log('PASS concurrent factory writer waited and revalidated after rollback. Committed-winner publication remains unverified.');
      assert.equal(query(`${begin}${functionHashes}rollback;`)[0],priorFunctions);
      assert.deepEqual(query(`${begin}
        select ${lifecycleInstalled?'not exists(select from private.aps_restart_estimate)':"to_regclass('private.aps_restart_estimate') is null"};
        select count(*) from private.aps_restart_attempt_revisions where attempt_id in (${insertedPoints.map(point=>quote(point.attempt)).join(',')});
        select last_value from private.production_order_number_seq;
        rollback;`),['t','0','1641']);
      console.log('PASS all test-only function definitions and controlled records rolled back.');
      process.exit(0);
    }
    if(lifecycleApprovalGate){
      // Use only public evidence and qualification commands. No protocol,
      // snapshot, job, or estimate is manufactured to get past an earlier gate.
      const metrics=[elapsed,blocked,'scrap'].map(metric=>({
        metric, policyReq:makeId(), protocol:makeId(), benchmarkReq:makeId(), sealReq:makeId(), publishReq:makeId(),
      }));
      const commands=metrics.map(({metric,policyReq,protocol,benchmarkReq,sealReq})=>`
        do $$declare outcome jsonb; benchmark text; sealed text; begin
          perform public.aps_restart_qualification_policy_save(${f},${quote(fixture.pilot)},${quote(metric)},0,
            ${quote(policyReq)},${sqlInput(acceptedControlPolicy)});
          begin
            perform public.aps_restart_comparison_baseline_save(${f},${quote(first)},${quote(metric)},0,
              ${quote(benchmarkReq)},'Rollback-only comparative approval');
            benchmark:='accepted';
          exception when invalid_parameter_value then benchmark:=sqlerrm;
          end;
          outcome:=public.aps_restart_qualification_freeze(${f},${quote(first)},${quote(metric)},1,
            ${quote(protocol)},transaction_timestamp()+interval '1 day','Rollback-only qualification attempt');
          begin
            perform public.aps_restart_qualification_seal(${f},${quote(protocol)},${quote(sealReq)},
              '{"assumptions_verified":true,"precision_verified":true,"holdout_trials_independent":true,
                 "baseline_comparable":true,"reason":"Rollback-only qualification attempt"}');
            sealed:='accepted';
          exception when no_data_found or invalid_parameter_value then sealed:=sqlerrm;
          end;
          perform set_config(${quote('test.aps_lifecycle_'+metric)},jsonb_build_object(
            'metric',${quote(metric)},'siteEvidence',${evidence(metric)}->>'site_evidence',
            'measurementState',${evidence(metric)}->>'state','eligible',${evidence(metric)}->'eligible',
            'benchmark',benchmark,'freeze',outcome,'seal',sealed)::text,true);
        end$$;`).join('\n');
      const publication=metrics.map(({metric,protocol,publishReq})=>`
        do $$declare published text; begin
          begin
            perform public.aps_restart_estimate_publish(${f},${quote(protocol)},null,${quote(publishReq)},'{}');
            published:='accepted';
          exception when no_data_found or serialization_failure or invalid_parameter_value then published:=sqlerrm;
          end;
          perform set_config(${quote('test.aps_lifecycle_'+metric)},
            (current_setting(${quote('test.aps_lifecycle_'+metric)})::jsonb||jsonb_build_object('publication',published))::text,true);
        end$$;
        select 'approval-gate|'||current_setting(${quote('test.aps_lifecycle_'+metric)});`).join('\n');
      const results=query(`${begin}
        ${accounting};
        ${lifecycleDdl.replace(/^begin;|\ncommit;\s*$/g,'')}
        ${prepareLearning}
        do $$begin
          perform ${portion(0,'0.1250001')};
          perform ${review({metric:elapsed})};
          perform ${review({metric:blocked})};
          perform ${review()};
        end$$;
        ${commands}
        reset role;
        set local role service_role;
        ${publication}
        reset role;
        ${accounting};
        rollback;`);
      assert.equal(results[0],results.at(-1));
      const outcomes=results.filter(value=>value.startsWith('approval-gate|')).map(value=>JSON.parse(value.slice('approval-gate|'.length)));
      assert.equal(outcomes.length,3);
      const [clean]=query(`${begin}
        select to_regclass('private.aps_restart_estimate') is null
        and not exists(select from private.aps_restart_attempt_revisions where attempt_id=${quote(first)})
        and not exists(select from private.aps_restart_qualification_policy where factory_id=${f});
        rollback;`);
      assert.equal(clean,'t','Approval gate leaked fixture data or draft objects');
      for(const outcome of outcomes) console.log(JSON.stringify(outcome));
      for(const outcome of outcomes){
        assert.equal(outcome.siteEvidence,'demonstration');
        assert.equal(outcome.measurementState,'measured');
        assert.equal(outcome.eligible,false);
        assert.equal(outcome.benchmark,'aps_restart_benchmark_requires_verified_evidence');
        assert.equal(outcome.freeze.reason,'eligibleOperationalEvidenceRequired');
        assert.equal(outcome.seal,'aps_restart_protocol_missing');
        assert.equal(outcome.publication,'aps_restart_protocol_missing');
      }
      console.error('BLOCKED: populated controlled evidence is measured but ineligible for the actual qualification pipeline. The approval check did not succeed.');
      process.exit(2);
    }
    const learningResult=query(`${begin}
      ${accounting};
      ${learningInstalled?'':draft.replace(/^begin;|\ncommit;\s*$/g,'')}
      ${queueDdl.replace(/^begin;|\ncommit;\s*$/g,'')}
      ${qualDdl.replace(/^begin;|\ncommit;\s*$/g,'')}
      ${lifecycleDdl.replace(/^begin;|\ncommit;\s*$/g,'')}
      ${prepareLearning}
      do $$declare s jsonb; t jsonb; b jsonb; first jsonb; begin
        if ${evidence()}->>'state'<>'unknown' then raise exception 'Missing measurement was not unknown'; end if;
        if ${review()}->>'state'<>'portionUnknown' then raise exception 'Missing portion became known'; end if;
        perform ${portion(0,'0.1250001')};
        first:=${review({expected:1,req:requestId})};
        if first is distinct from ${review({expected:1,req:requestId})} then raise exception 'Retry changed result'; end if;
        perform ${review({metric:elapsed})};
        perform ${review({metric:blocked})};
        first:=${review({metric:blocked,expected:1,complete:false})};
        b:=${evidence(blocked)};
        if first->>'state' is distinct from 'incomplete' or (b->>'eligible')::boolean is distinct from false
          or b->>'value' is not null then raise exception 'Incomplete coverage entered the cohort: %, %', first, b; end if;
        perform ${review({metric:blocked,expected:2})};
        s:=${evidence()};
        t:=${evidence(elapsed)};
        b:=${evidence(blocked)};
        if s->>'value' is distinct from '0.1250001' or s->>'precision' is distinct from '0.0000001'
          or (s->>'eligible')::boolean is distinct from false or s->>'site_evidence' is distinct from 'demonstration'
          or s#>>'{recordedEvidence,unit}' is distinct from 'kg'
          or t->>'value' is distinct from ${stableRead()}->>'elapsedToStableSeconds'
          or t#>>'{recordedEvidence,unit}' is distinct from 's' or t->>'group' is distinct from ${quote(stop)}
          or (t#>>'{recordedEvidence,stabilityConfirmedAt}')::timestamptz-(t#>>'{recordedEvidence,observationWindowStart}')::timestamptz
            is distinct from interval '0.250125 seconds'
          or b->>'value' is distinct from '0.999999' then raise exception 'Projection lost exact value, unit, scope or demo exclusion'; end if;
        if ${evidence('scrap',1)}->>'state' is distinct from 'reassessment'
          or ${evidence('scrap',1)}#>>'{recordedEvidence,state}' is distinct from 'portionUnknown'
          or ${evidence('scrap',1)}->>'value' is not null then raise exception 'Superseded evidence still eligible'; end if;
        perform ${portion(1,'0')};
        s:=${evidence()};
        if s->>'state' is distinct from 'reassessment' or s->>'value' is not null
          or s#>>'{recordedEvidence,value}' is distinct from '0.1250001' then
          raise exception 'Source correction not detected or immutable evidence lost';
        end if;
        perform ${review({expected:2})};
        if (${evidence()}->>'value')::numeric is distinct from 0 or ${evidence()}->>'state' is distinct from 'measured' then
          raise exception 'Explicit measured zero not preserved';
        end if;
      end$$;
      ${reject(review({expected:2}),'40001','aps_restart_learning_stale')}
      ${reject(review({expected:3,req:requestId}),'40001','aps_restart_learning_replay')}
      ${reject(review({postings:[posting,posting].join(',')}),'22023','aps_restart_learning_duplicate_posting')}
      ${reject(review({factoryId:fixture.foreign}),'42501')}
      ${reject(evidence('scrap','null',fixture.foreign),'42501')}
      select jsonb_build_array(${evidence(elapsed)},${evidence(blocked)},${evidence()});
      ${qualificationDraft||qualificationInstalled?qualificationChecks:''}
      ${lifecycleDraft?lifecycleChecks:''}
      ${durableDraft||durableInstalled?queueChecks:''}
      do $$begin
        perform ${capture({stop,rev:1,payload:{...event,abortedAt:moment(8)}})};
        if ${evidence(elapsed)}->>'state' is distinct from 'reassessment' or ${review({metric:elapsed,expected:1,rev:2})}->>'state'
          is distinct from 'aborted' then raise exception 'Aborted attempt kept eligible evidence'; end if;
      end$$;
      reset role;
      ${actor(viewer)}
      ${reject(review(),'42501')}
      reset role;
      do $$declare a jsonb; b jsonb; e jsonb; m jsonb; c jsonb; d jsonb; begin
        a:=${firstConflict};
        b:=${secondConflict};
        e:=${advice({[elapsed]:approved('5')},{[blocked]:learned('5.000000')})};
        m:=${advice({[blocked]:approved('0')},{[blocked]:learned('5'),[elapsed]:{...learned('3'),evidence:'stale'},
          scrap:{...learned('2'),context:{...context,stopBand:'[30,60)'}}})};
        c:=${advice({[elapsed]:{...approved('5'),context:{...context,thermal:'cold'}}},{},true,{...context,thermal:'cold'})};
        d:=${advice({[blocked]:approved('5')},{},false)};
        if a#>>'{conflict,reason}' is distinct from 'blockedExceedsElapsed' or a#>>'{conflict,blocked,value}' is distinct from '5.000001'
          or a#>>'{metrics,scrap,value}' is distinct from '0.1250001' or a->>'basicSeconds' is distinct from '30'
          or a->>'timeSource' is distinct from 'basic' or a->'metrics' ? 'line_blocked'
          or b#>>'{conflict,reason}' is distinct from 'blockedExceedsElapsed' or b->'metrics'<>'{}'
          or e#>>'{metrics,line_blocked,value}' is distinct from '5.000000' or e->'conflict'<>'null'
          or m#>>'{metrics,line_blocked,value}' is distinct from '0' or m->'metrics' ? 'elapsed_to_stability' or m->'metrics' ? 'scrap'
          or c->'metrics'<>'{}' or d->'metrics'<>'{}' then raise exception 'Combined advice boundary, precedence or fallback'; end if;
        if has_function_privilege('authenticated','private.aps_restart_advice_pair(boolean,jsonb,jsonb,jsonb,numeric)','EXECUTE') then
          raise exception 'Internal advisory composition is publicly callable'; end if;
      end$$;
      ${accounting};
      rollback;`);
    assert.equal(learningResult[0],learningResult.at(-1));
    const observations=JSON.parse(learningResult.at(-2));
    const outcomes=[];
    const jobs=observations.map(({metric})=>({metric,lease:metric}));
    assert.equal(await processChangeoverJobs({
      claim:async()=>jobs,
      read:async()=>({state:'ready',live:{observations,complete:true}}),
      publish:async()=>assert.fail('Controlled evidence must not publish'),
      finish:async(lease,outcome,retry)=>outcomes.push([lease,outcome.learning,retry])
    }),3);
    assert.deepEqual(outcomes,jobs.map(({metric})=>[metric,
      {state:'unknown',observed:0,demo:1,revised:0,statistics:null},false]));
    const [absent]=query(`${begin}select ${learningInstalled?
      `not exists(select from private.aps_restart_learning_reviews where attempt_id=${quote(first)})`:
      "to_regclass('private.aps_restart_learning_reviews') is null"};
      rollback;`);
    assert.equal(absent,'t');
    if(durableDraft||durableInstalled){
      const preserved=durableInstalled?`not exists(select from private.aps_restart_learning_jobs where factory_id=${f})`:
        "to_regclass('private.aps_restart_learning_jobs') is null";
      assert.equal(query(`${begin}select ${preserved};rollback;`)[0],'t');
      console.log(`PASS durable restart ${durableInstalled?'installed':'draft'}: scoped claims, lease replay protection, correction requeue, retry backoff, demo exclusion, permissions and rollback. ${queueFile}`);
    }
    if(qualificationDraft||qualificationInstalled){
      const preserved=qualificationInstalled?`not exists(select from private.aps_restart_qualification_policy where factory_id=${f})`:
        "to_regclass('private.aps_restart_qualification_snapshot') is null";
      assert.equal(query(`${begin}select ${preserved};rollback;`)[0],'t');
      console.log(`PASS qualification ${qualificationInstalled?'installed':'draft'}: policy versioning, no default policy, demonstration exclusion, missing baseline, premature seal, stale policy, historical contract and permissions. ${qualFile}`);
      if(qualificationInstalled&&process.argv.includes('--two-session')){
        const call=savePolicy();
        await verifyTwoSessions(`${actor(owner)}select ${call};`,`${actor(owner)}
          do $$begin if ${call} is distinct from '1' then raise exception 'Incorrect verified policy revision after wait';end if;end$$;`);
        console.log('PASS installed concurrent policy retries serialize, then revalidate after rollback.');
      }
    }
    if(lifecycleDraft){
      assert.equal(query(`${begin}select to_regclass('private.aps_restart_estimate') is null;rollback;`)[0],'t');
      console.log(`PASS lifecycle draft: independent opt-in, stale policies and verdicts, idempotency, manual precedence, invalidation, authorized fallback, and controlled evidence excluded. ${lifecycleFile}`);
    }
    console.log(`PASS populated ${learningInstalled?'installed':'draft'} learning evidence: exact independent metrics, missing versus zero, correction, abort, permissions, demo exclusion, mixed advice and unchanged physical accounts.`);
    if(learningInstalled&&process.argv.includes('--two-session')){
      const call=review({metric:elapsed,req:requestId});
      await verifyTwoSessions(`${prepareLearning}select ${call};`,`${actor(owner)}${reject(call,'40001','aps_restart_learning_stale')}`);
      console.log('PASS installed review writers serialize, then revalidate after rollback.');
    }
  }
  const stage=query(`${begin}
    ${accounting};
    ${stabilityInstalled?'':stabilityBody}
    ${seed}
    ${actor(owner)}
    select ${capture({payload:output})};
    select ${stableRead()};
    ${reject(stableRead(1),'P0002','aps_restart_stability_missing')}
    ${reject(approve(),'22023','aps_restart_stability_setup')}
    ${setupSql}
    ${reject(approve({seconds:'0.2501251'}),'22023','aps_restart_criterion_input')}
    ${reject(approve({rev:setupRevision+1n}),'22023','aps_restart_stability_setup')}
    ${setCriterion}
    select ${approve({req:criterionRequest})};
    ${reject(approve({req:criterionRequest,seconds:'0.2'}),'40001','aps_restart_stability_replay')}
    ${reject(approve(),'40001','aps_restart_stability_stale')}
    do $$begin perform pg_sleep(0.6);end$$;
    ${reject(confirm({windowEnd:finish('0.250124')}),'22023','aps_restart_stability_window')}
    ${reject(confirm({windowStart:`(${effective}-interval '0.01 seconds')`}),'22023','aps_restart_stability_window')}
    ${reject(confirm({setupRev:setupRevision+1n}),'22023','aps_restart_stability_setup')}
    select ${confirm({req:reviewRequest})};
    select ${confirm({req:reviewRequest})};
    ${reject(confirm({req:reviewRequest,reference:'CONTROLLED-CHANGED-REFERENCE'}),'40001','aps_restart_stability_replay')}
    ${reject(confirm(),'40001','aps_restart_stability_stale')}
    select ${stableRead()};
    savepoint corrected_source;
    reset role;
    insert into public.downtime_classification_corrections(factory_id,event_id,stop_nature,planned_activity,note,corrected_by)
      values(${f},${quote(ids.primary)},'planned','changeover','Controlled source revision for downstream verification',${quote(owner)});
    ${actor(owner)}
    do $$declare result jsonb; begin
      result:=${stableRead()};
      if result->>'state' is distinct from 'historical' or result->>'stableAt' is not null
        or result->>'recordedStableAt' is null then
        raise exception 'Source correction did not withdraw current stability while retaining history';
      end if;
    end$$;
    rollback to savepoint corrected_source;
    select ${approve({expected:1})};
    select ${stableRead(1)};
    ${reject(confirm({expected:1}),'40001','aps_restart_stability_stale')}
    select ${capture({rev:1,payload:abort})};
    ${reject(confirm({attemptRev:2,criterionRev:2,expected:1}),'22023','aps_restart_stability_attempt')}
    select ${stableRead()};
    ${reject(confirm({factoryId:fixture.foreign}),'42501')}
    ${reject(stableRead('null',fixture.foreign),'42501')}
    reset role;
    ${actor(viewer)}
    ${reject(approve(),'42501')}
    ${reject(confirm(),'42501')}
    reset role;
    set local role anon;
    ${reject(stableRead(),'42501')}
    reset role;
    ${accounting};
    rollback;`);
  const [phys,captured,unknown,setup,effectiveAt,criterion,savedReview,replayReview,stable,newCriterion,historical,abortRevision,afterAbort,after]=
    stage.map((value,index)=>index===4?value:JSON.parse(value));
  assert.equal(captured.revision,'1');
  assert.deepEqual(unknown,{state:'unknown',stableAt:null,eligible:false});
  assert.equal(setup.revision,setupRevision.toString());
  assert.equal(criterion.effectiveAt,effectiveAt);
  assert.deepEqual(replayReview,savedReview);
  assert.equal(stable.state,'confirmed');
  assert.equal(stable.observedSeconds,'0.250125');
  assert.equal(stable.sustainSeconds,'0.250125');
  assert.equal(stable.siteEvidence,'demonstration');
  assert.equal(stable.eligible,false);
  assert.ok(Number(stable.elapsedToStableSeconds)>Number(stable.observedSeconds));
  assert.ok(Date.parse(stable.stableAt)>Date.parse(output.firstConformingAt));
  assert.ok(Date.parse(output.firstConformingAt)<Date.parse(stable.windowStart));
  assert.ok(Date.parse(stable.windowStart)<Date.parse(stable.stableAt));
  assert.ok(Date.parse(stable.stableAt)<Date.parse(stable.recordedAt));
  assert.equal(newCriterion.revision,'2');
  assert.equal(historical.state,'historical');
  assert.equal(historical.stableAt,null);
  assert.equal(historical.recordedStableAt,stable.stableAt);
  assert.equal(abortRevision.revision,'2');
  assert.equal(afterAbort.stableAt,null);
  assert.deepEqual(after,phys);
  const [clean]=query(`${begin}
    select to_regclass('private.aps_restart_stability_reviews') is ${stabilityInstalled?'not ':''}null
      and to_regclass('private.aps_restart_stability_criteria') is ${stabilityInstalled?'not ':''}null
      and not exists(select from private.aps_restart_attempt_revisions where (factory_id,attempt_id)=(${f},${quote(first)}))
      and not exists(select from private.aps_changeover_configuration_attestations where request_id=${quote(setupRequest)});
    rollback;`);
  assert.equal(clean,'t');
  console.log(`PASS populated ${stabilityInstalled?'installed stability':'stability draft'}, approved procedure and distinct evidence window, microseconds, abort rejection, replay, stale review, permissions, historical read and rollback.`);
  if(stabilityInstalled&&process.argv.includes('--two-session')){
    const sameCriterion=approve({req:criterionRequest});
    await verifyTwoSessions(`${actor(owner)}${setupSql}select ${sameCriterion};`,
      `${actor(owner)}${reject(sameCriterion,'22023','aps_restart_stability_setup')}`);
    await verifyTwoSessions(`${seed}${actor(owner)}${setupSql}${setCriterion}
      select ${capture({payload:output})};
      do $$begin perform pg_sleep(0.6);end$$;
      select ${confirm({req:reviewRequest})};`,
      `${actor(owner)}set local test.aps_stability_effective to '2026-01-01T00:00:00Z';
      ${reject(confirm({req:reviewRequest}),'40001','aps_restart_stability_stale')}`);
    const [raceClean]=query(`${begin}
      select not exists(select from private.aps_restart_stability_criteria where request_id=${quote(criterionRequest)})
        and not exists(select from private.aps_changeover_configuration_attestations where request_id=${quote(setupRequest)});
      rollback;`);
    assert.equal(raceClean,'t');
    console.log('PASS installed stability criterion and confirmation serialization with source revalidation after rollback.');
  }
  console.log(`${stabilityFile} SHA-256 ${createHash('sha256').update(draft).digest('hex')}`);

  if(engineeringDraft||engineeringInstalled){
    const standardsFile='20261130204142_aps_phase_1d_engineering_standards.sql';
    const standards=readFileSync(path.join(import.meta.dirname,'..','supabase','migrations',standardsFile),'utf8');
    assert.match(standards,/^begin;[\s\S]+\ncommit;\s*$/);
    const ruleRequest=makeId();
    const rule=({metric='elapsed_to_stability',criterion=1,expected=0,value='2.750125',req=makeId(),
      setupRev=setupRevision,factoryId=factory}={})=>
      `public.aps_restart_approve_engineering_standard(${quote(factoryId)},${run},${setupRev},${quote(metric)},
       ${criterion},${expected},${quote(req)},${value},'Controlled engineering method FL-R1',
       'Approved estimate for controlled governance verification')`;
    const currentRule=(metric='elapsed_to_stability',factoryId=factory)=>
      `public.aps_restart_engineering_standard_read(${quote(factoryId)},${run},${quote(metric)})`;
    const key="current_setting('test.aps_restart_standard_scope')";
    const oldRule=metric=>`public.aps_restart_engineering_standard_read(${f},null,${quote(metric)},${key},1)`;
    const testResult=query(`${begin}
      ${accounting};
      ${engineeringInstalled?'':standards.replace(/^begin;|\ncommit;\s*$/g,'')}
      ${actor(owner)}
      select ${currentRule()};
      ${reject(rule(),'22023','aps_restart_standard_setup')}
      ${setupSql}
      select ${currentRule('scrap')};
      ${reject(rule({setupRev:setupRevision+1n}),'22023','aps_restart_standard_setup')}
      ${reject(rule(),'40001','aps_restart_standard_criterion_stale')}
      do $$begin perform ${approve()};end$$;
      ${reject(rule({value:'0.250124'}),'22023','aps_restart_standard_window')}
      ${reject(rule({value:'2.7501251'}),'22023','aps_restart_standard_input')}
      ${reject(rule({metric:'scrap'}),'22023','aps_restart_standard_input')}
      select set_config('test.aps_restart_standard_scope',${rule({req:ruleRequest})}->>'scopeKey',true);
      select ${rule({req:ruleRequest})};
      ${reject(rule({req:ruleRequest,value:'3'}),'40001','aps_restart_standard_replay')}
      ${reject(rule(),'40001','aps_restart_standard_stale')}
      do $$begin
        perform ${rule({metric:'line_blocked',criterion:'null',value:'0'})};
        perform ${rule({metric:'scrap',criterion:'null',value:'0.123456789123'})};
      end$$;
      select ${currentRule()};
      select ${currentRule('line_blocked')};
      select ${currentRule('scrap')};
      ${engineeringInstalled&&!contextRuleInstalled?`savepoint contradiction;
      do $$begin perform ${rule({metric:'line_blocked',criterion:'null',value:'2.750126',expected:1})};end$$;
      do $$begin
        if (${currentRule('line_blocked')}->>'value')::numeric<= (${currentRule()}->>'value')::numeric then
          raise exception 'Expected the installed cross-metric gap to reproduce';
        end if;
      end$$;
      rollback to savepoint contradiction;`:''}
      do $$begin perform ${approve({expected:1})};end$$;
      select ${currentRule()};
      select ${currentRule('scrap')};
      select ${oldRule('elapsed_to_stability')};
      ${reject(rule({expected:1}),'40001','aps_restart_standard_criterion_stale')}
      do $$begin perform ${rule({metric:'scrap',criterion:'null',value:'null',expected:1})};end$$;
      select ${currentRule('scrap')};
      select ${oldRule('scrap')};
      ${reject(rule({factoryId:fixture.foreign}),'42501')}
      ${reject(currentRule('scrap',fixture.foreign),'42501')}
      reset role;${actor(viewer)}
      ${reject(rule(),'42501')}
      reset role;set local role anon;
      ${reject(currentRule(),'42501')}
      reset role;
      ${accounting};
      rollback;`);
    const [physical,unverified,setup,missing,scopeKey,approved,elapsed,blocked,scrap,stale,stillScrap,
      history,withdrawn,scrapHistory,final]=testResult.map((value,i)=>i===4?value:JSON.parse(value));
    assert.equal(unverified.reason,'configurationUnavailable');
    assert.equal(setup.revision,setupRevision.toString());
    assert.equal(missing.reason,'unconfigured');
    assert.equal(approved.scopeKey,scopeKey);
    assert.equal(approved.revision,'1');
    assert.equal(elapsed.value,'2.750125');
    assert.equal(elapsed.criterionRevision,'1');
    assert.equal(blocked.value,'0');
    assert.equal(blocked.unit,'s');
    assert.equal(scrap.value,'0.123456789123');
    assert.equal(scrap.unit,'kg');
    assert.equal(stale.state,'reassessment');
    assert.equal(stale.value,null);
    assert.deepEqual(stillScrap,scrap);
    assert.equal(history.state,'historical');
    assert.equal(history.value,elapsed.value);
    assert.equal(withdrawn.reason,'withdrawn');
    assert.equal(withdrawn.revision,'2');
    assert.equal(withdrawn.value,null);
    assert.equal(scrapHistory.value,scrap.value);
    assert.deepEqual(final,physical);
    const [gone]=query(`${begin}
      select to_regclass('private.aps_restart_engineering_standards') is ${engineeringInstalled?'not ':''}null
        and not exists(select from private.aps_changeover_configuration_attestations where request_id=${quote(setupRequest)});
      rollback;`);
    assert.equal(gone,'t');
    console.log(`PASS ${engineeringInstalled?'installed':'draft'} engineering standards: three independent metrics, exact values, verified configuration, criterion supersession, withdrawal and history, authorization, factory isolation and unchanged operations.`);
    if(engineeringInstalled){
      if(!contextRuleInstalled)console.log('REPRODUCED: the approved engineering functions accept blocked time above elapsed for the same scope. The contradiction was rolled back.');
      if(process.argv.includes('--two-session')){
        const same=rule({req:ruleRequest,metric:'scrap',criterion:'null',value:'0.125'});
        await verifyTwoSessions(`${actor(owner)}${setupSql}select ${same};`,
          `${actor(owner)}${reject(same,'22023','aps_restart_standard_setup')}`);
        console.log('PASS installed manual standard approval serializes and revalidates after the first rollback.');
      }
    }
    console.log(`${standardsFile} SHA-256 ${createHash('sha256').update(standards).digest('hex')}`);

    if(contextRuleDraft||contextRuleInstalled){
      const contextFile='20261130205110_aps_phase_1d_restart_rule_resolution.sql';
      const contextDraft=readFileSync(path.join(import.meta.dirname,'..','supabase','migrations',contextFile),'utf8');
      assert.match(contextDraft,/^begin;[\s\S]+\ncommit;\s*$/);
      const fallbackRule=makeId(),bandOne=makeId(),bandTwo=makeId(),coldBand=makeId(),stableRequest=makeId();
      const configure=({id=makeId(),req=makeId(),rev=0,thermal='warm',min='null',max='null',elapsed='2.750125',
        blocked='0.375',scrap='0',criterion=1,setupRev=setupRevision,factoryId=factory}={})=>
        `public.aps_restart_review_context_rule(${quote(factoryId)},${run},${setupRev},${quote(id)},${rev},${quote(req)},
         ${quote(thermal)},${min},${max},${elapsed},${blocked},${scrap},${criterion},
         'Controlled process rule R-2','Controlled context rule verification')`;
      const resolve=(thermal='warm',stop='null',factoryId=factory)=>
        `public.aps_restart_resolve_context_rule(${quote(factoryId)},${run},${quote(thermal)},${stop})`;
      const historyOf=(id,rev)=>`public.aps_restart_resolve_context_rule(${f},null,null,null,${quote(id)},${rev})`;
      const fallback=configure({id:fallbackRule,req:stableRequest});
      const firstBand={id:bandOne,min:'1',max:'2',elapsed:'4.125',blocked:'1.75',scrap:'0.00000001'};
      const secondBand={id:bandTwo,min:'2',max:'3',elapsed:'5',blocked:'2'};
      const cold={id:coldBand,thermal:'cold',min:'1',max:'2',elapsed:'null',criterion:'null',blocked:'2.1',scrap:'0.4'};
      const checks=query(`${begin}
        ${accounting};
        ${actor(owner)}
        ${setupSql}
        do $$begin
          perform ${approve()};
          perform ${rule()};
          perform ${rule({metric:'line_blocked',criterion:'null',value:contextRuleInstalled?'2.750125':'2.750126'})};
        end$$;
        reset role;
        ${contextRuleInstalled?'':contextDraft.replace(/^begin;|\ncommit;\s*$/g,'')}
        ${actor(owner)}
        select ${resolve()};
        do $$begin perform ${rule({metric:'line_blocked',criterion:'null',value:'1.125',expected:1})};end$$;
        ${reject(rule({metric:'line_blocked',criterion:'null',value:'2.750126',expected:2}),'22023','aps_restart_blocked_exceeds_elapsed')}
        ${reject(rule({value:'1.124999',expected:1}),'22023','aps_restart_blocked_exceeds_elapsed')}
        select ${resolve()};
        select ${resolve('unknown','1.5')};
        select ${resolve('cold','1.5')};
        ${reject(configure({elapsed:'1.125',blocked:'1.125001'}),'22023','aps_restart_blocked_exceeds_elapsed')}
        ${reject(configure({thermal:'cold'}),'22023','aps_restart_cold_criterion_unavailable')}
        ${reject(configure({setupRev:setupRevision+1n}),'22023','aps_restart_context_rule_setup')}
        ${reject(configure({min:'2',max:'1'}),'22023','aps_restart_context_rule_input')}
        select ${fallback};
        select ${fallback};
        ${reject(configure({id:fallbackRule,req:stableRequest,scrap:'0.1'}),'40001','aps_restart_context_rule_replay')}
        ${reject(configure(),'22023','aps_restart_context_rule_conflict')}
        do $$begin perform ${configure(firstBand)};perform ${configure(secondBand)};perform ${configure(cold)};end$$;
        ${reject(configure({...firstBand,id:makeId(),min:'1.5',max:'2.5'}),'22023','aps_restart_context_rule_conflict')}
        ${reject(configure(firstBand),'40001','aps_restart_context_rule_stale')}
        ${reject(configure({...firstBand,rev:1,min:'0'}),'22023','aps_restart_context_rule_identity')}
        select ${resolve()};
        select ${resolve('warm','1.999999')};
        select ${resolve('warm','2')};
        select ${resolve('warm','3')};
        select ${resolve('cold','1.5')};
        do $$begin perform ${configure({...firstBand,rev:1,elapsed:'null',blocked:'null',scrap:'null',criterion:'null'})};end$$;
        select ${resolve('warm','1.5')};
        select ${historyOf(bandOne,1)};
        select ${historyOf(bandOne,2)};
        do $$begin perform ${approve({expected:1})};end$$;
        select ${resolve('warm','3')};
        ${reject(configure({factoryId:fixture.foreign}),'42501')}
        ${reject(resolve('warm','2',fixture.foreign),'42501')}
        reset role;${actor(viewer)}
        ${reject(configure(),'42501')}
        reset role;set local role anon;
        ${reject(resolve(),'42501')}
        reset role;
        ${accounting};
        rollback;`).map(JSON.parse);
      const [initialAccounting,setupResult,contradiction,defaults,unknownThermal,noCold,
        written,replayRule,unknownDuration,beforeBoundary,atBoundary,warmFallback,coldResult,
        afterWithdraw,bandHistory,withdrawalHistory,changedCriterion,finalAccounting]=checks;
      assert.equal(setupResult.revision,setupRevision.toString());
      if(contextRuleInstalled){
        assert.equal(contradiction.state,'warmDefaults');
        assert.equal(contradiction.elapsed.value,contradiction.blocked.value);
      }else assert.equal(contradiction.reason,'contradictoryLegacyPair');
      assert.equal(defaults.blocked.value,'1.125');
      assert.equal(unknownThermal.reason,'thermalStateUnknown');
      assert.equal(noCold.reason,'coldStandardUnavailable');
      assert.deepEqual(written,replayRule);
      assert.equal(unknownDuration.reason,'stopDurationUnknown');
      assert.equal(beforeBoundary.rule,bandOne);
      assert.equal(beforeBoundary.elapsedToStabilitySeconds,'4.125');
      assert.equal(beforeBoundary.scrapKg,'0.00000001');
      assert.equal(atBoundary.rule,bandTwo);
      assert.equal(warmFallback.rule,fallbackRule);
      assert.equal(warmFallback.scrapKg,'0');
      assert.equal(coldResult.rule,coldBand);
      assert.equal(coldResult.elapsedToStabilitySeconds,null);
      assert.equal(coldResult.blockedSeconds,'2.1');
      assert.equal(afterWithdraw.rule,fallbackRule);
      assert.equal(bandHistory.state,'historical');
      assert.equal(bandHistory.blockedSeconds,'1.75');
      assert.equal(withdrawalHistory.withdrawn,true);
      assert.equal(changedCriterion.state,'reassessment');
      assert.equal(changedCriterion.elapsedToStabilitySeconds,null);
      assert.equal(changedCriterion.blockedSeconds,'0.375');
      assert.deepEqual(finalAccounting,initialAccounting);
      const [clean]=query(`${begin}
        select to_regclass('private.aps_restart_context_rules') is ${contextRuleInstalled?'not ':''}null
          and not exists(select from private.aps_restart_engineering_standards where (factory_id,request_id)=(${f},${quote(stableRequest)}));
        rollback;`);
      assert.equal(clean,'t');
      console.log(`PASS ${contextRuleInstalled?'installed':'draft'} restart rules: both legacy time directions guarded, actual thermal class required, exact half-open boundaries, conflict rejection, cold and warm independent, safe history, stale criteria and permissions.`);
      if(contextRuleInstalled&&process.argv.includes('--two-session')){
        const blockedConflict=rule({metric:'line_blocked',criterion:'null',value:'2.750126'});
        await verifyTwoSessions(`${actor(owner)}${setupSql}do $$begin perform ${approve()};end$$;select ${rule()};`,
          `${actor(owner)}${reject(blockedConflict,'22023','aps_restart_standard_setup')}`);
        await verifyTwoSessions(`${actor(owner)}${setupSql}select ${blockedConflict};`,
          `${actor(owner)}${reject(rule(),'22023','aps_restart_standard_setup')}`);
        console.log('PASS installed competing elapsed and blocked approvals waited in both directions and revalidated the rolled-back setup.');
      }
      console.log(`${contextFile} SHA-256 ${createHash('sha256').update(contextDraft).digest('hex')}`);
    }
  }
}

if(scrapInstalled||process.argv.includes('--shared-scrap-draft')){
  const file='20261130202125_aps_phase_1d_shared_scrap_attribution.sql';
  const draft=readFileSync(path.join(import.meta.dirname,'..','supabase','migrations',file),'utf8');
  assert.match(draft,/^begin;[\s\S]+\ncommit;\s*$/);
  const {id,from,total,startup}=fixture.posting??{};
  assert.equal(total,'0.75');
  assert.equal(startup,'0.25');
  const postedAt=Date.parse(from);
  const moment=seconds=>new Date(postedAt+seconds*1000).toISOString();
  const stop=makeId();
  const event={...initial,initiatedAt:moment(4)};
  const restartSeed=`insert into public.downtime_events(id,factory_id,work_center_id,stop_nature,planned_activity,started_at,ended_at,created_by,approved_by,approved_at)
    values(${quote(stop)},${f},${quote(ids.lineMachine)},'planned','planned_process',${quote(moment(2))},${quote(moment(3))},
      ${quote(owner)},${quote(owner)},${quote(moment(3))});`;
  const posting=quote(id);
  const write=({ref='controlled-restart-scale',cat='restart',attempt=first,kg='0.1250001',rev=0}={})=>
    `public.aps_review_scrap_portion(${f},${posting},${quote(ref)},${quote(cat)},
     ${attempt?quote(attempt):'null'},${rev},${quote(makeId())},${kg},${kg==='null'?'null':'0.0000001'},'Controlled exact portion review')`;
  const readPortions=`public.aps_scrap_posting_read(${f},${posting})`;
  const result=query(`${begin}
    ${accounting};
    ${scrapInstalled?'':draft.replace(/^begin;|\ncommit;\s*$/g,'')}
    ${seed}
    ${restartSeed}
    ${actor(owner)}
    select ${capture({stop,payload:event})};
    ${reject(write({attempt:makeId()}),'22023','aps_scrap_restart_source')}
    select ${write()};
    select ${write({ref:'startup-checked',cat:'startup',attempt:null,kg:'0.25'})};
    ${reject(write({ref:'startup-extra',cat:'startup',attempt:null,kg:'0.0000001'}),'22023','aps_scrap_shared_limit')}
    select ${readPortions};
    select ${capture({rev:1,stop,payload:{...event,abortedAt:moment(5)}})};
    select ${readPortions};
    select ${write({rev:1,kg:'null'})};
    select ${readPortions};
    reset role;
    ${accounting};
    rollback;`);
  const [before,attempt,added,startupAnnotation,confirmed,aborted,stale,withdrawal,withdrawn,after]=result.map(JSON.parse);
  assert.equal(attempt.revision,'1');
  assert.equal(added.kg,'0.1250001');
  assert.equal(startupAnnotation.remainingKg,'0.3749999');
  assert.equal(confirmed.unclassifiedKg,'0.3749999');
  assert.equal(confirmed.startupKg,'0.25');
  assert.equal(aborted.revision,'2');
  assert.equal(stale.state,'reassessment');
  const staleRestart=stale.portions.find(p=>p.category==='restart');
  assert.equal(staleRestart.kg,null);
  assert.equal(staleRestart.reviewedKg,'0.1250001');
  assert.equal(withdrawal.remainingKg,'0.50');
  assert.equal(withdrawn.portions.find(p=>p.category==='restart').state,'unknown');
  assert.equal(withdrawn.unclassifiedKg,'0.50');
  assert.deepEqual(after,before);
  const [clean]=query(`${begin}
    select to_regclass('private.aps_scrap_portion_reviews') is ${scrapInstalled?'not ':''}null
      and not exists(select from public.downtime_events where id=${quote(stop)});
    rollback;`);
  assert.equal(clean,'t');
  console.log('PASS shared startup subset, exact linked restart mass, conservative stale reservation, withdrawal, and unchanged physical posting.');

  if(scrapInstalled){
    const changeover=makeId(),changeoverEvent=makeId(),beforeRun=makeId();
    const transitionSeed=`
      insert into private.production_execution_runs(id,factory_id,item_id,line_id,started_at,ended_at,state,planned,effective_start,effective_finish,recorded_before)
      values(${quote(beforeRun)},${f},${quote(fixture.item)},${quote(fixture.pilot)},${quote(moment(-120))},${quote(moment(-2))},
        'FINISHED','{}',${quote(moment(-120))},${quote(moment(-2))},'{}');
      insert into public.downtime_events(id,factory_id,work_center_id,stop_nature,planned_activity,started_at,ended_at,created_by,approved_by,approved_at)
      values(${quote(changeoverEvent)},${f},${quote(ids.lineMachine)},'planned','changeover',${quote(moment(-1.875))},${quote(moment(-0.250))},
        ${quote(owner)},${quote(owner)},${quote(moment(-0.250))});
      ${actor(owner)}
      do $$begin perform public.aps_changeover_capture_time(${f},${quote(changeover)},${quote(makeId())},0,
        ${quote(beforeRun)},${run},${quote(fixture.recipe)},${quote(fixture.recipe)},array[${quote(changeoverEvent)}]::uuid[],
        'Controlled tooling','Controlled epoch',0.000001,'Controlled bridge to actual posting'); end$$;
      do $$begin perform ${capture({stop,payload:event})};end$$;`;
    const change=({kg='0.1999999',expected=0,regular='0'}={})=>
      `public.aps_changeover_capture_scrap(${f},${quote(changeover)},${quote(makeId())},${expected},${posting},${quote(changeoverEvent)},
        'controlled-changeover-scale',${kg},0.0000001,true,0,${regular},true,'Controlled distinct changeover portion')`;
    const running=write({ref:'controlled-running-scale',cat:'running',attempt:null,kg:'0.175'});
    const startReview=write({ref:'controlled-startup-scale',cat:'startup',attempt:null,kg:'0.25'});
    const ensureClosed=`do $$declare x jsonb:=${readPortions};begin
      if (x->>'unclassifiedKg')::numeric is distinct from 0 or (x->>'startupKg')::numeric is distinct from 0.25
        or (x->>'phase1cChangeoverKg')::numeric is distinct from 0.1999999
        or not exists(select from jsonb_array_elements(x->'portions') p where p->>'category'='restart' and (p->>'kg')::numeric=0.1250001)
        or not exists(select from jsonb_array_elements(x->'portions') p where p->>'category'='running' and (p->>'kg')::numeric=0.175) then
        raise exception 'Four-category balance did not match the physical posting'; end if; end$$;`;
    const originalAccounting=accountingFor({
      'private.production_execution_runs':` and id<>${quote(beforeRun)}`,
      'private.aps_changeover_observation':` and occurrence_id<>${quote(changeover)}`,
      'private.aps_changeover_scrap_bindings':` and occurrence_id<>${quote(changeover)}`,
    });
    const [prior,final]=query(`${begin}
      ${originalAccounting};
      ${seed}${restartSeed}${transitionSeed}
      savepoint first_order;
      do $$begin perform ${change()};perform ${startReview};perform ${running};end$$;
      ${reject(write({ref:'controlled-changeover-scale'}),'23505','aps_scrap_measurement_claimed')}
      ${reject(write({kg:'0.1250002'}),'22023','aps_scrap_shared_limit')}
      do $$begin perform ${write()};end$$;
      ${ensureClosed}
      rollback to savepoint first_order;
      do $$begin perform ${write()};perform ${startReview};perform ${running};end$$;
      ${reject(change({kg:'0.2000000'}),'22023','aps_scrap_shared_limit')}
      ${reject(change({kg:'0.195',regular:'0.001'}),'22023','aps_scrap_partition_overlap')}
      do $$begin perform ${change()};end$$;
      ${ensureClosed}
      reset role;
      ${originalAccounting};
      rollback;`).map(JSON.parse);
    assert.deepEqual(final,prior);
    console.log('PASS installed shared posting with startup, restart, changeover and running together. Both approval orders reject a 0.0000001 kg excess and accept the non-overlapping exact limit.');
    if(process.argv.includes('--two-session')){
      const prepared=`${seed}${restartSeed}${transitionSeed}`;
      await verifyTwoSessions(`${prepared}select ${change()};`,`${actor(owner)}${reject(write(),'22023','aps_scrap_restart_source')}`);
      await verifyTwoSessions(`${prepared}select ${write()};`,`${actor(owner)}${reject(change(),'22023','aps_changeover_scrap_context_missing')}`);
      // An exclusive physical-entry lock represents the existing correction
      // writer's lock. It changes no physical row during this check.
      await verifyTwoSessions(
        `do $$begin perform 1 from public.production_entries where (factory_id,id)=(${f},${posting}) for update;end$$;`,
        `${actor(owner)}do $$begin perform ${running};end$$;`);
      const [raceClean]=query(`${begin}
        select not exists(select from private.aps_restart_attempt_revisions where attempt_id=${quote(first)})
          and not exists(select from private.aps_changeover_scrap_bindings where occurrence_id=${quote(changeover)})
          and not exists(select from private.aps_scrap_portion_reviews where (factory_id,entry_id)=(${f},${posting}));
        rollback;`);
      assert.equal(raceClean,'t');
      console.log('PASS installed changeover then restart, restart then changeover, and physical-correction lock wait. The competing approvals revalidated after rollback.');
    }
  }
}
