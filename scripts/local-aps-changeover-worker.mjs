// Uses the canonical local database adapter's verified PostgreSQL transport.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {databaseGuard,quote,verifyDatabase} from '../tests/production-recording-full-app/local-policy.mjs';
import {processChangeoverJobs} from '../src/utils/changeover-worker.mjs';

const file=process.argv[2];
assert.ok(file,'Pass the canonical runtime JSON');
const c=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\ufeff/,''));
assert.equal(c.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(c.databaseHost,'127.0.0.1');
assert.equal(c.databasePort,29719);
assert.equal(c.database,'factory_lean_quality_local');
assert.equal(path.resolve(c.root).toLowerCase(),path.resolve('D:/FactoryLean/Preview/review-20261108').toLowerCase());
assert.equal(path.resolve(c.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const guard=databaseGuard(c);
function sql(query) {
  return new Promise((resolve,reject)=>{
    const pg=spawn(path.join(c.bin,'psql.exe'),['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture',
      '-d',c.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{windowsHide:true,env});
    let data='',error='';
    pg.on('error',reject);
    pg.stdout.on('data',out=>data+=out);
    pg.stderr.on('data',out=>error+=out);
    pg.on('close',code=>{
      if(code) reject(Object.assign(new Error('Local APS worker database call failed'),{code:/ERROR:\s+(\w{5}):/.exec(error)?.[1]}));
      else resolve(data.trim());
    });
    pg.stdin.end(query);
  });
}
const identity=JSON.parse(await sql("select json_build_object('host',inet_server_addr(),'port',inet_server_port(),'database',current_database(),'data',current_setting('data_directory'),'cluster',(pg_control_system()).system_identifier::text);"));
verifyDatabase(c,identity);
assert.equal(identity.cluster,'7705305281178211340');
const rpc=async expression=>JSON.parse(await sql(`begin;${guard}set local lock_timeout='5s';set local statement_timeout='25s';
  set local role service_role;select to_jsonb(${expression});commit;`));
const value=body=>quote(JSON.stringify(body))+'::jsonb';
let stopped=false;
process.on('SIGINT',()=>{stopped=true;});
process.on('SIGTERM',()=>{stopped=true;});
async function run() {
  return processChangeoverJobs({
    claim:()=>rpc('public.aps_changeover_claim_jobs(4)'),
    read:lease=>rpc(`public.aps_changeover_read_job(${quote(lease)})`),
    publish:(job,actor,revision,evaluation)=>rpc(`public.aps_changeover_estimate_publish(${quote(job.factory_id)},${quote(actor)},
      ${quote(job.context_id)},${quote(job.metric)},${quote(revision)},${quote(job.request_id)},${value(evaluation)})`),
    finish:(lease,result,retry)=>rpc(`public.aps_changeover_finish_job(${quote(lease)},${value(result)},${retry})`),
  });
}
if(!process.argv.includes('--watch')) console.log(`APS changeover processed ${await run()} queued contexts.`);
else {
  console.log('Canonical APS changeover worker ready. Claims are bounded to four jobs.');
  let idle=2000;
  while(!stopped) {
    try {
      const processed=await run();
      if(processed) console.log(`Processed ${processed} changeover jobs.`);
      idle=processed?2000:Math.min(30000,idle*2);
    }
    catch(error) { console.warn(`APS queue unavailable (${error.code??'transport'})`); idle=30000; }
    if(!stopped) await wait(idle);
  }
}
