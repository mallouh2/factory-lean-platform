// Run explicitly against the canonical disposable database after approving the
// foundation migration. Every fixture transaction is rolled back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { databaseGuard, quote, verifyDatabase } from './production-recording-full-app/local-policy.mjs';

const runtimeFile = process.argv[2];
assert.ok(runtimeFile, 'Pass the canonical local runtime JSON explicitly');
const runtime = JSON.parse(fs.readFileSync(runtimeFile,'utf8').replace(/^\ufeff/,''));
assert.equal(runtime.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(runtime.databaseHost,'127.0.0.1');
assert.equal(runtime.databasePort,29719);
assert.equal(runtime.database,'factory_lean_quality_local');
assert.equal(path.resolve(runtime.root).toLowerCase(),path.resolve('D:/FactoryLean/Preview/review-20261108').toLowerCase());
assert.equal(path.resolve(runtime.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const line = 'c1bb5ceb-c025-4b8c-b005-592115a15224';
const { owner, viewer, factory } = runtime.context;
const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));

function connection(name) {
  const child = spawn(path.join(runtime.bin,'psql.exe'),[
    '-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture',
    '-d','factory_lean_quality_local','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose',
  ],{env:{...env,PGAPPNAME:name},windowsHide:true});
  let stdout='', stderr='';
  const done = new Promise((resolve,reject)=>{
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.on('error',reject);
    child.on('close',code=>resolve({code,stderr,output:stdout.trim().split(/\r?\n/)}));
  });
  return { child, done, output:()=>stdout };
}

async function sql(query,name='aps-changeover-foundation-check') {
  const connectionHandle = connection(name);
  connectionHandle.child.stdin.end(query);
  return connectionHandle.done;
}

async function checked(query) {
  const result = await sql(query);
  assert.equal(result.code,0,result.stderr);
  return result.output;
}

const [identity] = await checked("select json_build_object('host',inet_server_addr(),'port',inet_server_port(),'database',current_database(),'data',current_setting('data_directory'));");
verifyDatabase(runtime,JSON.parse(identity));
const guard = databaseGuard(runtime);
const begin = `begin;${guard}set local lock_timeout='6s';set local statement_timeout='10s';`;
const actor = user => `set local request.jwt.claim.sub to ${quote(user)};set local role authenticated;`;
const read = factoryId => `select public.aps_changeover_settings_read(${quote(factoryId ?? factory)});`;
const save = ({revision=0,factoryId=factory,lineId=line,enabled=false,mode='manual',optIn=false,policy='null'}={}) =>
  `select public.aps_changeover_settings_save(${quote(factoryId)},${revision},${quote(lineId)},${enabled},${quote(mode)},${optIn},90,${policy},null);`;
const rows = `select count(*) from private.aps_changeover_settings where factory_id=${quote(factory)};`;
const [foreignData] = await checked(`begin read only;${guard}
  select json_build_array(f.id,l.id)
  from public.factories f join public.production_lines l on l.factory_id=f.id and not l.archived
  where f.id<>${quote(factory)} and not exists(
    select from public.memberships m where m.factory_id=f.id and m.user_id=${quote(owner)}
  ) order by f.id,l.id limit 1;rollback;`);
const [foreignFactory,foreignLine] = JSON.parse(foreignData);
const [defaults] = await checked(begin+actor(owner)+read()+'rollback;');
assert.deepEqual(JSON.parse(defaults),{
  revision:0,planning_enabled:false,adoption_mode:'manual',automatic_opt_in:false,review_days:90,line_id:null,
});

async function rejects(statement, code) {
  const result = await sql(begin+statement+'rollback;');
  assert.notEqual(result.code,0,'Unexpected success');
  assert.match(result.stderr,new RegExp(`ERROR:\\s+${code}:`));
}
await rejects('set local role anon;'+read(),'42501');
await rejects('set local role authenticated;'+read(),'42501');
await rejects(actor(viewer)+read(),'42501');
await rejects(actor(viewer)+save(),'42501');
await rejects(actor(owner)+read(foreignFactory),'42501');
await rejects(actor(owner)+save({factoryId:foreignFactory,lineId:foreignLine}),'42501');
await rejects(actor(owner)+save({lineId:foreignLine}),'22023');
await rejects(actor(owner)+'select count(*) from private.aps_changeover_settings;','42501');
await rejects(actor(owner)+save({mode:'automatic',optIn:true}),'23514');
await rejects(actor(owner)+save({mode:'automatic',optIn:true,policy:1}),'23503');

const [created, persisted, afterRetry] = await checked(`${begin}${actor(owner)}
  ${save({mode:'assisted'})}${read()}
  do $$begin
    perform public.aps_changeover_settings_save(${quote(factory)},0,${quote(line)},false,'assisted',false,90,null,null);
    raise exception 'Duplicate settings write accepted';
  exception when serialization_failure then null;end$$;
  reset role;${rows}rollback;`);
assert.equal(JSON.parse(created).revision,1);
assert.deepEqual(JSON.parse(created),JSON.parse(persisted));
assert.equal(afterRetry,'1');

async function waitUntil(check) {
  for(let attempt=0;attempt<80;attempt++){
    if(await check()) return;
    await sleep(25);
  }
  throw new Error('Expected database lock state was not observed');
}

const holder = connection('aps-changeover-settings-holder');
const waiterName = 'aps-changeover-settings-'+randomUUID();
holder.child.stdin.write(begin+actor(owner)+save()+"select 'PHASE_1C_SETTINGS_HELD';\n");
let waiter;
try {
  await waitUntil(()=>holder.output().includes('PHASE_1C_SETTINGS_HELD'));
  waiter = connection(waiterName);
  waiter.child.stdin.end(begin+actor(owner)+save({mode:'assisted'})+'rollback;');
  await waitUntil(async()=>{
    const [blocked] = await checked(`select exists(select from pg_stat_activity where application_name=${quote(waiterName)} and cardinality(pg_blocking_pids(pid))>0);`);
    return blocked==='t';
  });
  holder.child.stdin.end('rollback;');
  const [first,second] = await Promise.all([holder.done,waiter.done]);
  assert.equal(first.code,0,first.stderr);
  assert.equal(second.code,0,second.stderr);
  assert.equal(JSON.parse(second.output[0]).revision,1);
  assert.equal(JSON.parse(second.output[0]).adoption_mode,'assisted');
} finally {
  if(!holder.child.stdin.writableEnded) holder.child.stdin.end('rollback;');
  await holder.done;
  if(waiter) await waiter.done;
}

const [remaining] = await checked(`begin read only;${guard}${rows}rollback;`);
assert.equal(remaining,'0','Fixture settings must not persist');
console.log('PASS foundation defaults, auth, cross-factory isolation, private table denial, automatic prerequisites, stale/replayed revision protection, concurrent serialization and fixture rollback.');
