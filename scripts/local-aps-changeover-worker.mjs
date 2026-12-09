// Uses the canonical local database adapter's verified PostgreSQL transport.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {databaseGuard,quote,verifyDatabase} from '../tests/production-recording-full-app/local-policy.mjs';
import {withDemandEvidenceConnection} from '../tests/production-recording-full-app/demand-evidence-connection.mjs';
import {readDemandEvidence,readNativeDemandCoverage} from '../src/services/aps3b-analysis-evidence.mjs';
import {describeDemand,describeRecordedDemand} from '../src/services/aps3b-descriptive.mjs';
import {evaluateForecastRevision} from '../src/services/aps3b-forecast-worker.mjs';
import {evaluateReliabilityWindow} from '../src/services/aps3b-forecast-reliability-worker.mjs';
import {processChangeoverJobs} from '../src/utils/changeover-worker.mjs';
import {evaluateFrozenRestart} from '../src/utils/changeover-qualification.mjs';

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
const binary=path.join(c.bin,'psql.exe');
const pgArgs=['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',c.database,
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
function sql(query) {
  return new Promise((resolve,reject)=>{
    const pg=spawn(binary,pgArgs,{windowsHide:true,env});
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
const restartAvailable=await rpc("to_regprocedure('public.aps_restart_claim_learning_jobs(integer)') is not null");
const restartQualificationAvailable=restartAvailable&&
  await rpc("to_regprocedure('public.aps_restart_read_qualified_learning_job(uuid)') is not null");
const restartPublicationAvailable=restartQualificationAvailable&&
  await rpc("to_regprocedure('public.aps_restart_estimate_publish(uuid,uuid,uuid,uuid,jsonb)') is not null");
const demandCommand=async expression=>JSON.parse(await sql(`begin;${guard}set local statement_timeout='10s';
  set local lock_timeout='2s';select coalesce(to_jsonb(${expression}),'null'::jsonb);commit;`));
const demandAvailable=await demandCommand("to_regprocedure('private.aps_demand_analysis_claim()') is not null");
const nativeCoverageAvailable=demandAvailable&&await demandCommand("to_regclass('private.aps_demand_coverage_decisions') is not null");
const forecastAvailable=nativeCoverageAvailable&&await demandCommand("to_regprocedure('private.aps_demand_forecast_claim()') is not null");
const reliabilityAvailable=forecastAvailable&&await demandCommand("to_regprocedure('private.aps_forecast_reliability_claim()') is not null");
const forecastBootstrapBatch=8;
let forecastBootstrapPending=forecastAvailable;

async function runDemandAnalysis(){
  const job=await demandCommand('private.aps_demand_analysis_claim()');
  if(!job)return 0;
  const lease=quote(job.lease);
  let evidence;
  try{
    evidence=await withDemandEvidenceConnection(binary,pgArgs,async query=>{
      await query(`begin isolation level repeatable read read only;${guard}
        set local statement_timeout='10s';set local lock_timeout='2s';set local timezone='UTC';`);
      const scope={factory:job.factory_id,product:job.product_id,...nativeCoverageAvailable&&{source:'native'}};
      const result=await readDemandEvidence(query,scope);
      if(nativeCoverageAvailable&&result.status==='complete'){
        result.coveragePolicy=await readNativeDemandCoverage(query,scope);
        const imports=await readDemandEvidence(query,{...scope,source:'imported'});
        result.imported=imports.imported??[];
        result.importedIncomplete=imports.status!=='complete';
        result.importedRevision=imports.revision??imports.reason;
      }
      await query('rollback;');
      return result;
    },env);
  }catch(error){
    if(error.message!=='historyEvidenceLimit'){
      await demandCommand(`private.aps_demand_analysis_finish(${lease},null,null,null)`);
      return 0;
    }
    evidence={status:'incomplete',reason:error.message};
  }
  const result=nativeCoverageAvailable?describeRecordedDemand(evidence,job.unit,evidence.coveragePolicy??{}):describeDemand(evidence,job.unit);
  const bounded=Buffer.byteLength(JSON.stringify(result))<=900*1024?result:
    {state:'incomplete',version:result.version,reason:'historyEvidenceLimit'};
  const asOf=evidence.snapshot?.asOf?`${quote(evidence.snapshot.asOf)}::timestamptz`:'clock_timestamp()';
  const revision=evidence.coveragePolicy?createHash('sha256')
    .update(JSON.stringify([result.version,evidence.revision,evidence.coveragePolicy,evidence.importedRevision])).digest('hex'):evidence.revision;
  const digest=revision?quote(revision):'null';
  await demandCommand(`private.aps_demand_analysis_finish(${lease},${digest},${asOf},${value(bounded)})`);
  return 1;
}

async function runDemandForecast(){
  if(forecastBootstrapPending){
    // Seed only current, already published descriptive revisions. The trigger
    // handles later revisions. An interrupted startup can retry this batch.
    const seeded=Number(await sql(`begin;${guard}set local statement_timeout='10s';set local lock_timeout='2s';
      with inserted as (
        insert into private.aps_demand_forecast_evaluations(factory_id,product_id,revision)
        select w.factory_id,w.product_id,w.revision from private.aps_demand_analysis_work w
        join private.aps_demand_analysis_versions v using(factory_id,product_id,revision)
        where v.captured_at>=w.evidence_changed_at and not exists(
          select from private.aps_demand_forecast_evaluations e
          where (e.factory_id,e.product_id,e.revision,e.evaluator)=
            (w.factory_id,w.product_id,w.revision,'matched-rolling-origin-v1'))
        order by (v.analysis#>>'{coverage,verified}')::integer nulls first,w.factory_id,w.product_id
        limit ${forecastBootstrapBatch} on conflict do nothing returning 1
      ) select count(*) from inserted;commit;`));
    forecastBootstrapPending=seeded===forecastBootstrapBatch;
  }
  const job=await demandCommand('private.aps_demand_forecast_claim()');
  if(!job)return 0;
  const lease=quote(job.lease);
  let result;
  try {
    result=await withDemandEvidenceConnection(binary,pgArgs,async query=>{
      await query(`begin isolation level repeatable read read only;${guard}
        set local statement_timeout='10s';set local lock_timeout='2s';set local timezone='UTC';`);
      const deadline=performance.now()+30_000;
      const evaluation=await evaluateForecastRevision(statement=>{
        if(performance.now()>=deadline)throw Error('Forecast evaluation time budget exhausted');
        return query(statement);
      },job);
      await query('rollback;');
      return evaluation;
    },env);
  } catch (error) {
    await demandCommand(`private.aps_demand_forecast_finish(${lease},null)`);
    console.warn(`APS demand forecast evaluation deferred (${error.code??'evaluation'})`);
    return 0;
  }
  if(Buffer.byteLength(JSON.stringify(result))>500*1024)
    result={version:result.version,qualified:false,operational:false,sourceRevision:result.sourceRevision,
      sourceDigest:result.sourceDigest,reason:'forecastResultLimit'};
  const status=await demandCommand(`private.aps_demand_forecast_finish(${lease},${value(result)})`);
  return status==='stored'?1:0;
}

async function runForecastReliability(){
  const job=await demandCommand('private.aps_forecast_reliability_claim()');
  if(!job)return 0;
  const lease=quote(job.lease);
  let result;
  try {
    result=await withDemandEvidenceConnection(binary,pgArgs,async query=>{
      await query(`begin isolation level repeatable read read only;${guard}
        set local statement_timeout='10s';set local lock_timeout='2s';set local timezone='UTC';`);
      const evaluation=await evaluateReliabilityWindow(query,job);
      await query('rollback;');
      return evaluation;
    },env);
  }catch(error){
    await demandCommand(`private.aps_forecast_reliability_finish(${lease},null)`);
    console.warn(`APS reliability evaluation deferred (${error.code??'evaluation'})`);
    return 0;
  }
  if(result.invalidate){
    await demandCommand(`private.aps_forecast_reliability_invalidate(${quote(job.plan.planId)},${quote(result.invalidate)})`);
    return 0;
  }
  const status=await demandCommand(`private.aps_forecast_reliability_finish(${lease},${value(result)})`);
  return ['issued','observed','insufficient'].includes(status)?1:0;
}

async function run() {
  const changeover=await processChangeoverJobs({
    claim:()=>rpc(`public.aps_changeover_claim_jobs(${restartAvailable?2:4})`),
    read:lease=>rpc(`public.aps_changeover_read_job(${quote(lease)})`),
    publish:(job,actor,revision,evaluation)=>rpc(`public.aps_changeover_estimate_publish(${quote(job.factory_id)},${quote(actor)},
      ${quote(job.context_id)},${quote(job.metric)},${quote(revision)},${quote(job.request_id)},${value(evaluation)})`),
    finish:(lease,result,retry)=>rpc(`public.aps_changeover_finish_job(${quote(lease)},${value(result)},${retry})`),
  });
  if(stopped) return changeover;
  const restart=restartAvailable?await processChangeoverJobs({
    claim:()=>rpc('public.aps_restart_claim_learning_jobs(2)'),
    read:lease=>rpc(restartQualificationAvailable?
      `public.aps_restart_read_qualified_learning_job(${quote(lease)})`:
      `public.aps_restart_read_learning_job(${quote(lease)})`),
    evidenceStatus:qualification=>({state:qualification.state}),
    evaluate:qualification=>qualification.state==='current'?evaluateFrozenRestart(qualification):
      {state:'learning',reason:qualification.state},
    publish:restartPublicationAvailable?(job,_actor,protocol,evaluation)=>rpc(
      `public.aps_restart_estimate_publish(${quote(job.factory_id)},${quote(protocol)},${quote(job.lease)},
        ${quote(job.request_id)},${value(evaluation)})`):undefined,
    finish:(lease,result,retry)=>rpc(`public.aps_restart_finish_learning_job(${quote(lease)},${value(result)},${retry})`),
  }):0;
  const demand=demandAvailable&&!stopped?await runDemandAnalysis():0;
  const forecast=forecastAvailable&&!stopped?await runDemandForecast():0;
  return changeover+restart+demand+forecast+(reliabilityAvailable&&!stopped?await runForecastReliability():0);
}
if(!process.argv.includes('--watch')) console.log(`APS learning processed ${await run()} queued contexts.`);
else {
  console.log(`Canonical APS learning worker ready. Claims are bounded to ${4+Number(demandAvailable)+Number(forecastAvailable)+Number(reliabilityAvailable)} jobs.`);
  let idle=2000;
  while(!stopped) {
    try {
      const processed=await run();
      if(processed) console.log(`Processed ${processed} learning jobs.`);
      idle=processed?2000:Math.min(30000,idle*2);
    }
    catch(error) { console.warn(`APS queue unavailable (${error.code??'transport'})`); idle=30000; }
    if(!stopped) await wait(idle);
  }
}
