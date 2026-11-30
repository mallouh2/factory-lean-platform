// Canonical local database only. Fixture rows and optional trial DDL always roll back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {databaseGuard,quote,verifyDatabase} from './production-recording-full-app/local-policy.mjs';
import {resolveChangeover} from '../src/utils/changeover-resolution.mjs';
import {automaticChangeoverDecision,resolveAdvisoryChangeover} from '../src/utils/changeover-activation.mjs';

const runtime = JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\ufeff/,''));
const trial = process.argv.includes('--trial');
assert.equal(runtime.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(runtime.databaseHost,'127.0.0.1');
assert.equal(runtime.databasePort,29719);
assert.equal(runtime.database,'factory_lean_quality_local');
assert.equal(path.resolve(runtime.root).toLowerCase(),path.resolve('D:/FactoryLean/Preview/review-20261108').toLowerCase());
assert.equal(path.resolve(runtime.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const migrationDir = path.join(import.meta.dirname,'../supabase/migrations');
const expectedHashes = {
  '20261129091402_aps_phase_1c_changeover_foundation.sql':'b0c67dbcdd42b1925d7bb28422906633a74424e8064b4c251b7beee0bf7bef95',
  '20261129101125_aps_phase_1c_evidence_capture.sql':'68da3812d4a9dd928002778690d43ccfe7b33ed16c3ff1c3253a210cc4c4d165',
  '20261129102617_aps_phase_1c_evidence_readers.sql':'ce2cdad148d5c0485186ed5e4248bea1bfb4dc0bbb2de1e1e3f2c437855d5f11',
  '20261129105141_aps_phase_1c_capture_recipe_alias.sql':'b06a9836e7b13caac6f913b6db9ecfc252ddafcde9c5349228385816d2ed4c27',
  '20261129110047_aps_phase_1c_measured_scrap.sql':'e74f70cb31bbe558f35aea7d89bee871d42f551bd6e9e18d0d83c954128b5bd6',
  '20261130051210_aps_phase_1c_engineering_governance.sql':'680c915464063f7f0de52fe07e938da3abe059d3371a47a2880d715346ccf20b',
};
const approved = Object.entries(expectedHashes).map(([name,hash])=>{
  const bytes=fs.readFileSync(path.join(migrationDir,name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash,name);
  return bytes.toString('utf8');
}).at(-1);
assert.match(approved,/^begin;[\s\S]+commit;\s*$/i);
const trialBody=approved.replace(/^begin;/i,'').replace(/commit;\s*$/i,'');
const apply = process.argv.includes('--apply');
assert.ok(!(trial && apply));
const guard=databaseGuard(runtime);
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
function connect(name) {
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
async function sql(script,name='aps-changeover-governance-check') {
  const connection=connect(name);
  connection.proc.stdin.end(script);
  const result=await connection.done;
  assert.equal(result.code,0,result.stderr);
  return result.stdout.trim().split(/\r?\n/);
}
const [identity]=await sql(`begin read only;${guard}select json_build_object('host',inet_server_addr(),'port',inet_server_port(),
  'database',current_database(),'data',current_setting('data_directory'),'cluster',(pg_control_system()).system_identifier::text);rollback;`);
verifyDatabase(runtime,JSON.parse(identity));
assert.equal(JSON.parse(identity).cluster,'7705305281178211340');
const beginning=`begin;${guard}set local lock_timeout='5s';set local statement_timeout='10s';`;
const fingerprint=String.raw`begin isolation level repeatable read read only;
  ${guard}
  select format('select json_build_array(%L,count(*),md5(coalesce(string_agg(h,%L order by h),%L))) from (select md5(to_jsonb(t)::text) h from %I.%I t) s;',
    schemaname||'.'||tablename,'','',schemaname,tablename)
  from pg_tables where schemaname in ('public','private','auth') and tablename<>'aps_changeover_governance_requests'
  order by schemaname,tablename
  \gexec
  rollback;`;
const {factory,owner,viewer}=runtime.context;
const f=quote(factory);
const auth=user=>`set local request.jwt.claim.sub to ${quote(user)};set local role authenticated;`;
const reset='reset role;';
const prepare=trial||apply;
const [prerequisites]=await sql(`begin read only;${guard}select json_build_object(
  'governance',to_regclass('private.aps_changeover_governance_requests') is not null,
  'save',to_regprocedure('public.aps_changeover_governance_save(uuid,uuid,text,text,bigint,jsonb)') is not null,
  'read',to_regprocedure('public.aps_changeover_governance_read(uuid,uuid)') is not null,
  'qualification',to_regclass('private.aps_changeover_qualification_protocol') is not null,
  'seven',(select count(*) from pg_tables where schemaname='private' and tablename in
    ('aps_changeover_policy','aps_changeover_settings','aps_changeover_context','aps_changeover_rule',
     'aps_changeover_observation','aps_changeover_estimate','aps_changeover_adoption') and rowsecurity),
  'sources',(select count(distinct p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in ('aps_changeover_settings_save','aps_changeover_capture_time',
      'aps_changeover_learning_read','aps_changeover_capture_context','aps_changeover_capture_scrap','aps_changeover_scrap_context')
      and has_function_privilege('authenticated',p.oid,'execute') and not has_function_privilege('anon',p.oid,'execute')),
  'triggers',(select count(*) from pg_event_trigger where evtenabled<>'D'));rollback;`);
const {qualification,...basePrerequisites}=JSON.parse(prerequisites);
assert.deepEqual(basePrerequisites,{governance:!prepare,save:!prepare,read:!prepare,seven:7,sources:6,triggers:0});

const [metadata]=await sql(`begin read only;${guard}select json_build_object('demo',f.is_demo,
  'line',(select id from public.production_lines where factory_id=f.id and not archived order by id limit 1),
  'foreign',(select x.id from public.factories x where x.id<>f.id and not exists(select from public.memberships m
    where m.factory_id=x.id and m.user_id=${quote(owner)}) order by x.id limit 1),
  'settings',(select count(*) from private.aps_changeover_settings where factory_id=f.id),
  'policies',(select count(*) from private.aps_changeover_policy where factory_id=f.id),
  'rules',(select count(*) from private.aps_changeover_rule where factory_id=f.id))
  from public.factories f where f.id=${f};rollback;`);
const meta=JSON.parse(metadata);
assert.ok(meta.demo&&meta.line&&meta.foreign);
console.log(`Verified canonical cluster and all six file hashes. Factory baseline: ${meta.settings} settings, ${meta.policies} policies, ${meta.rules} standards.`);

const names=['forward','reverse','time','scrap','reverseTime','component','conflict','request','revision','zero','reverseWrite',
  'componentWrite','conflictWrite','timePolicy','timePolicy2','scrapPolicy','engineer','engineerRequest','rejected','newEpoch'];
const id=Object.fromEntries(names.map(name=>[name,randomUUID()]));
const q=key=>quote(id[key]);
const epoch='controlled-'+id.forward;
const line=quote(meta.line);
const timestamp=offset=>`(transaction_timestamp()+interval '${offset}')`;
const seed=`
  insert into private.aps_changeover_context(factory_id,id,line_id,predecessor,successor,equipment_revision,epoch)
  values(${f},${q('forward')},${line},'{"recipe":"A"}','{"recipe":"B"}','controlled equipment',${quote(epoch)}),
    (${f},${q('reverse')},${line},'{"recipe":"B"}','{"recipe":"A"}','controlled equipment',${quote(epoch)}),
    (${f},${q('newEpoch')},${line},'{"recipe":"A"}','{"recipe":"B"}','controlled equipment',${quote(epoch+'-next')});
  ${auth(owner)}select public.aps_changeover_settings_save(${f},(public.aps_changeover_settings_read(${f})->>'revision')::bigint,
    ${line},false,'manual',false,90,null,null);${reset}`;
const standard=({key='time',context='forward',value='120',offset='1 day',until='null',coverage=['purge','die']}={})=>
  `jsonb_build_object('id',${q(key)},'context_id',${q(context)},'coverage',${quote(JSON.stringify(coverage))}::jsonb,
    'value',${value},'effective_at',${timestamp(offset)},'until_at',${until},'reason','Synthetic runtime fixture')`;
const policy=(offset='2 days')=>`jsonb_build_object('epoch',${quote(epoch)},'train_through',${timestamp(offset)},
  'validate_through',${timestamp('4 days')},'confidence',0.9,'min_training',3,'min_holdout',2,'absolute_error',0.5,
  'maximum_mae',0.4,'maximum_baseline_deterioration',0.1,'reason','Synthetic runtime fixture')`;
const save=(request,operation,metric,revision,input,site=f)=>
  `public.aps_changeover_governance_save(${site},${q(request)},'${operation}','${metric}',${revision},${input})`;
const read=(context='forward',site=f)=>`public.aps_changeover_governance_read(${site},${q(context)})`;
const rejection=(expression,code)=>`do $$begin perform ${expression};raise exception 'expected ${code}';
  exception when sqlstate '${code}' then null;end$$;`;
const first=save('request','standard','time',0,standard());
const version2=save('revision','standard','time',1,standard({value:'150',offset:'2 days'}));
const governanceGrantCheck=`do $$begin
  if not exists(select from pg_tables where schemaname='private' and tablename='aps_changeover_governance_requests' and rowsecurity)
    or exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
      and p.proname in ('aps_changeover_governance_save','aps_changeover_governance_read')
      and (not has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute')
        or has_function_privilege('service_role',p.oid,'execute')))
    or has_table_privilege('authenticated','private.aps_changeover_governance_requests','select')
  then raise exception 'governance grants invalid'; end if;end$$;`;
const fixtureSql=`${governanceGrantCheck}${seed}${auth(owner)}
  select 'unknown:'||${read()}::text;
  ${rejection(save('rejected','policy','time',meta.policies,policy('-1 day')),'22023')}
  ${rejection(`public.aps_changeover_settings_save(${f},(public.aps_changeover_settings_read(${f})->>'revision')::bigint,
    ${line},true,'automatic',true,90,null,null)`,'23514')}
  ${rejection(save('rejected','standard','scrap',0,standard({key:'scrap',value:'null'})),'23502')}
  ${rejection(save('rejected','standard','time',0,standard({coverage:['purge',' purge']})),'22023')}
  ${rejection(save('rejected','standard','time',0,standard({offset:'-1 day'})),'22023')}
  ${rejection(save('rejected','standard','time',0,standard({until:timestamp('1 hour')})),'23514')}
  select 'first:'||${first}::text;select 'retry:'||${first}::text;
  ${rejection(save('request','standard','time',0,standard({value:'121'})),'40001')}
  ${rejection(save('rejected','standard','time',0,standard()),'40001')}
  ${rejection(save('rejected','standard','scrap',1,standard({offset:'2 days'})),'22023')}
  ${rejection(save('rejected','standard','time',1,standard({context:'reverse',offset:'2 days'})),'22023')}
  select ${version2};
  select ${save('zero','standard','scrap',0,standard({key:'scrap',value:'0'}))};
  select ${save('reverseWrite','standard','time',0,standard({key:'reverseTime',context:'reverse',value:'225'}))};
  select ${save('componentWrite','standard','time',0,standard({key:'component',value:'80',coverage:['purge']}))};
  select 'resolved:'||${read()}::text;
  select ${save('conflictWrite','standard','time',0,standard({key:'conflict',value:'180',offset:'3 days'}))};
  ${reset}
  select 'versions:'||jsonb_build_array(coalesce(max(version) filter(where metric='time'),0),coalesce(max(version) filter(where metric='scrap'),0))::text
    from private.aps_changeover_policy where factory_id=${f};
  do $$begin perform set_config('aps.fixture_time_version',(select coalesce(max(version),0)::text from private.aps_changeover_policy where factory_id=${f} and metric='time'),true);
    perform set_config('aps.fixture_scrap_version',(select coalesce(max(version),0)::text from private.aps_changeover_policy where factory_id=${f} and metric='scrap'),true);end$$;
  ${auth(owner)}
  select ${save('timePolicy','policy','time',"current_setting('aps.fixture_time_version')::bigint",policy())};
  select ${save('timePolicy2','policy','time',"current_setting('aps.fixture_time_version')::bigint+1",policy('3 days'))};
  select ${save('scrapPolicy','policy','scrap',"current_setting('aps.fixture_scrap_version')::bigint",policy())};
  select 'forward:'||${read()}::text;select 'reverse:'||${read('reverse')}::text;
  select 'newEpoch:'||${read('newEpoch')}::text;
  ${rejection(read('forward',quote(meta.foreign)),'42501')}
  ${rejection(save('rejected','standard','time',0,standard(),quote(meta.foreign)),'42501')}
  ${reset}${auth(viewer)}${rejection(read(),'42501')}${rejection(first,'42501')}
  ${reset}set local role anon;${rejection(read(),'42501')}${reset}
  select 'audit:'||jsonb_agg(jsonb_build_object('actor',actor_id,'operation',operation,'reason',intent#>>'{2,reason}') order by operation)::text
    from private.aps_changeover_governance_requests where factory_id=${f} and (intent#>>'{2,context_id}' in (${q('forward')},${q('reverse')})
      or intent#>>'{2,epoch}'=${quote(epoch)});
  insert into public.user_permissions(factory_id,user_id,module,action)
    values(${f},${quote(viewer)},'lean','view'),(${f},${quote(viewer)},'lean_standards','edit') on conflict do nothing;
  ${auth(viewer)}
  select 'engineer:'||${save('engineerRequest','standard','scrap',0,standard({context:'reverse',key:'engineer',value:"'0.123456789012345678901234'"}))}::text;
  select 'exact:'||(rule->>'value') from jsonb_array_elements(${read('reverse')}->'standards') rule where rule->>'id'=${q('engineer')};
  select 'wire:'||${read('reverse')}::text;
  ${rejection(save('rejected','policy','time',"current_setting('aps.fixture_time_version')::bigint+2",policy()),'42501')}
  ${reset}`;

const results=await sql(`${beginning}${prepare?trialBody:''}${fixtureSql}rollback;`);
const row=key=>JSON.parse(results.find(value=>value.startsWith(key+':')).slice(key.length+1));
assert.deepEqual(row('unknown').policies,[]);
assert.deepEqual(row('unknown').standards,[]);
assert.deepEqual(row('first'),{id:id.time,metric:'time',revision:1});
assert.deepEqual(row('retry'),row('first'));
const [priorTime,priorScrap]=row('versions');
assert.deepEqual(row('forward').policies.map(p=>[p.metric,p.version,p.approved_by]),
  [['scrap',priorScrap+1,owner],['time',priorTime+2,owner],['time',priorTime+1,owner]]);
assert.equal(row('audit').length,9);
assert.ok(row('audit').every(a=>a.actor===owner && a.reason==='Synthetic runtime fixture'));
assert.deepEqual(row('engineer'),{id:id.engineer,metric:'scrap',revision:1});
assert.deepEqual(row('newEpoch').policies,[]);
const exact=results.find(value=>value.startsWith('exact:')).slice('exact:'.length);
assert.equal(exact,'0.123456789012345678901234');
const wireValue=row('wire').standards.find(rule=>rule.id===id.engineer).value;
if(qualification) {
  assert.equal(wireValue,exact);
  assert.deepEqual(row('newEpoch').policy_heads,{time:String(priorTime+2),scrap:String(priorScrap+1)});
  assert.equal(row('wire').policy_heads,null);
} else {
  assert.notEqual(String(wireValue),exact,'The older numeric JSON loses exact scrap precision in JavaScript');
}

function resolve(record,context,metric,days) {
  const firstEffective=Date.parse(record.standards.find(rule=>rule.id===id[context==='forward'?'time':'reverseTime']&&rule.revision===1).effective_at);
  const at=firstEffective+days*86_400_000;
  const revisions=new Map();
  for(const entry of record.standards) {
    const from=Date.parse(entry.effective_at);
    if(from<=at && (revisions.get(entry.id)?.revision??0)<entry.revision) revisions.set(entry.id,entry);
  }
  const rules=[...revisions.values()].map(rule=>({id:rule.id,metric:rule.metric,approved:true,scope:rule.scope,
    covers:rule.coverage,value:metric==='time'?Number(rule.value):String(rule.value),from:Date.parse(rule.effective_at),
    until:rule.until_at===null?null:Date.parse(rule.until_at)}));
  return resolveChangeover({compatible:true,mandatoryVerified:true,before:{recipe:context==='forward'?'A':'B'},
    after:{recipe:context==='forward'?'B':'A'},context:{id:id[context],epoch,equipment_revision:'controlled equipment'},
    characteristics:['recipe'],obligations:{recipe:['purge','die']},rules,metric,at});
}
assert.equal(resolve(row('forward'),'forward','time',-1).state,'unknown');
assert.equal(resolve(row('forward'),'forward','time',0).value,120);
assert.equal(resolve(row('resolved'),'forward','time',1).value,150);
assert.equal(resolve(row('forward'),'forward','time',2).state,'conflict');
assert.equal(resolve(row('reverse'),'reverse','time',0).value,225);
assert.equal(resolve(row('reverse'),'reverse','scrap',0).state,'unknown');
assert.equal(resolve(row('forward'),'forward','scrap',0).value,'0');
assert.equal(automaticChangeoverDecision({settings:{enabled:true,mode:'automatic',automaticOptIn:true}}).reason,'notEnabled');
assert.equal(automaticChangeoverDecision({settings:{enabled:true,mode:'automatic',automaticOptIn:true,policyVersion:1},
  policy:{approved:true,version:1},standard:row('first')}).reason,'protectedStandard');
assert.deepEqual(resolveAdvisoryChangeover({enabled:true,mandatoryVerified:true,baselineSeconds:12,
  time:{id:id.time,state:'active',fullCoverage:true,from:0,value:150,source:'engineering'},at:1}),
  {seconds:150,timeSource:'advanced',scrapKg:null,mandatoryVerified:true,estimateIds:[id.time]});
console.log('PASS populated rollback: versioning and audit, directional and combined rules, precedence and conflict, independent zero/unknown, permissions, stale protection, retries and model-only partial activation.');

if(apply) {
  const before=await sql(fingerprint);
  // Run the exact hash-pinned statements once more, this time in a committing transaction.
  const output=await sql(`${beginning}${trialBody}${governanceGrantCheck}select 'MIGRATION_TX:'||txid_current();commit;`,'aps-changeover-governance-apply');
  console.log(output.at(-1));
  const after=await sql(fingerprint);
  const previous=new Map(before.map(JSON.parse).map(([table,count,digest])=>[table,{count,digest}]));
  const changed=after.map(JSON.parse).filter(([table,count,digest])=>
    previous.get(table)?.count!==count || previous.get(table)?.digest!==digest).map(([table])=>table);
  assert.equal(before.length,after.length);
  assert.ok(changed.every(table=>['private.material_preparation_jobs','private.production_stock_reservations'].includes(table)),
    `Unexpected operational fingerprint differences: ${changed.join(', ')}`);
  console.log(`Verified ${before.length} existing table fingerprints. Worker-managed differences: ${changed.join(', ')||'none'}.`);
}

if(!trial&&!apply) {
  const holder=connect('aps-governance-holder-'+id.forward);
  const waiterName='aps-governance-waiter-'+id.forward;
  let waiter;
  async function waitUntil(predicate) {
    for(let i=0;i<80;i++) {
      if(await predicate()) return;
      await sleep(25);
    }
    throw new Error('Expected concurrent database lock was not observed');
  }
  try {
    holder.proc.stdin.write(`${beginning}${seed}${auth(owner)}select ${first};select 'HELD';\n`);
    await waitUntil(()=>holder.output().includes('HELD'));
    waiter=connect(waiterName);
    waiter.proc.stdin.end(`${beginning}${auth(owner)}${rejection(first,'22023')}rollback;`);
    await waitUntil(async()=>{
      const [waiting]=await sql(`select exists(select from pg_stat_activity where application_name=${quote(waiterName)}
        and cardinality(pg_blocking_pids(pid))>0);`);
      return waiting==='t';
    });
    holder.proc.stdin.end('rollback;');
    for(const result of await Promise.all([holder.done,waiter.done])) assert.equal(result.code,0,result.stderr);
    console.log('PASS two database sessions serialize on the factory and cannot use rolled-back governance evidence.');
  } finally {
    if(!holder.proc.stdin.writableEnded) holder.proc.stdin.end('rollback;');
    await holder.done;
    if(waiter) await waiter.done;
  }
}
