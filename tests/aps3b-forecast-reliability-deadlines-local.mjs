// Guarded canonical rollback. Shared fixtures contain only temporary private ledger rows.
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';
import {databaseGuard,quote} from './production-recording-full-app/local-policy.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const runtime=JSON.parse(readFileSync(`${root}/runtime.json`,'utf8').replace(/^\ufeff/,''));
assert.equal(runtime.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(runtime.databaseHost,'127.0.0.1');
assert.equal(runtime.databasePort,29719);
assert.equal(runtime.database,'factory_lean_quality_local');
assert.equal(path.resolve(runtime.root).toLowerCase(),path.resolve(root).toLowerCase());
const guard=databaseGuard(runtime)+`do $$begin
  if (pg_control_system()).system_identifier::text<>'7705305281178211340'
    or (select last_value from private.production_order_number_seq)<>1645 then
    raise exception 'Wrong canonical reliability test target';
  end if;
end$$;`;
const args=['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',runtime.database,'-v','ON_ERROR_STOP=1'];
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const session=callback=>withDemandEvidenceConnection(path.join(runtime.bin,'psql.exe'),args,callback,env);
const migration=new URL('../supabase/migrations/20261209075625_aps_phase_3b3b_completion_deadlines.sql',import.meta.url);
const ddl=readFileSync(migration,'utf8').replace(/^begin;\s*$/mi,'').replace(/^commit;\s*$/mi,'');
const installed=process.argv.includes('--installed');
const plans='private.aps_forecast_reliability_plans', windows='private.aps_forecast_reliability_windows';
const finish='private.aps_forecast_reliability_finish';
const ids=Array.from({length:2},()=>randomBytes(32).toString('hex'));
const scopeIds=ids.map(quote).join(',');
const tag='qa-reliability-deadline-rollback';
const origin='2099-01-05';
const matches=`plan_id=${quote(ids[0])} and origin=${quote(origin)}`;
const initialIdentity=`select jsonb_build_array(md5(pg_get_functiondef('${finish}(uuid,jsonb)'::regprocedure)),
  (select xmin::text from pg_proc where oid='${finish}(uuid,jsonb)'::regprocedure));`;
const privileges=`select jsonb_build_array(oid,proowner,proacl,provolatile,prosecdef,proconfig,proargnames)
  from pg_proc where oid='${finish}(uuid,jsonb)'::regprocedure;`;
const result=(id=ids[0],extra={})=>`${quote(JSON.stringify({planId:id,origin,state:'insufficient',reason:tag,...extra}))}::jsonb`;
const call=(lease,body=result())=>`select to_jsonb(${finish}(${quote(lease)},${body}));`;
const state=`select jsonb_build_object('leaseUntil',lease_until,'issueDeadline',starts_at,'acceptedAt',issued_at,
  'receipt',issue_lease is not null,'accepted',issued is not null,'claimed',lease is not null,
  'closed',next_at is null,'observed',observed_at is not null) from ${windows} where ${matches};`;

await session(async setup=>{
  await setup(`begin;${guard}
    do $$begin if exists(select from ${plans} where invalidated_at is null) then
      raise exception 'Active non-test reliability plan exists';end if;end$$;
    with eligible as (
      select distinct on (f.id) f.id factory_id,p.id product_id,p.stock_unit,f.timezone
      from public.factories f join public.products p on p.factory_id=f.id
      join private.aps_demand_analysis_work w on (w.factory_id,w.product_id)=(f.id,p.id)
      where f.is_demo and p.stage='finished' and p.product_kind='FINISHED_PRODUCT'
      order by f.id,p.id limit 2
    ), fixtures as (select *,row_number() over(order by factory_id) n from eligible)
    insert into ${plans}(plan_id,factory_id,product_id,lineage,plan,recorded_at)
    select (array[${scopeIds}])[n],factory_id,product_id,private.aps_forecast_reliability_lineage(factory_id,product_id,'imported','${tag}'),
      jsonb_build_object('fixture','${tag}','scope',jsonb_build_object('source','imported','namespace','${tag}','unit',stock_unit,'zone',timezone)),
      clock_timestamp() from fixtures;
    insert into ${windows}(plan_id,origin,origin_at,starts_at,outcome_at,next_at)
      select plan_id,'${origin}','2099-01-05','2099-01-12','2099-01-19','2099-01-05' from ${plans}
      where plan_id in (${scopeIds}) and plan->>'fixture'='${tag}';commit;`);
  try {
    const [before]=await setup(initialIdentity);
    const [metadata]=await setup(privileges);
    if(installed){
      const [body]=await setup(`select to_jsonb(prosrc) from pg_proc where oid='${finish}(uuid,jsonb)'::regprocedure;`);
      assert.equal(body.replaceAll('\r\n','\n'),ddl.split('$$')[1].replaceAll('\r\n','\n'));
    }
    const [fixtureCount]=await setup(`select to_jsonb(count(distinct factory_id)) from ${plans} where plan_id in (${scopeIds});`);
    assert.equal(fixtureCount,2);
    await session(blocker=>session(candidate=>verify(setup,blocker,candidate,metadata)));
    assert.deepEqual((await setup(initialIdentity))[0],before,'candidate DDL escaped rollback');
  } finally {
    await setup(`begin;${guard}
      delete from ${windows} where plan_id in (select plan_id from ${plans} where plan_id in (${scopeIds}) and plan->>'fixture'='${tag}');
      delete from ${plans} where plan_id in (${scopeIds}) and plan->>'fixture'='${tag}';commit;`);
  }
});

async function verify(setup,blocker,candidate,metadata){
  const [blockingPid]=await blocker('select to_jsonb(pg_backend_pid());');
  const [pid]=await candidate(`begin;${guard}set local statement_timeout='7s';set local lock_timeout='5s';${installed?'':ddl}
    select to_jsonb(pg_backend_pid());`);
  assert.deepEqual((await candidate(privileges))[0],metadata);

  async function prepare(leaseSeconds,issueSeconds,leased=true){
    const lease=randomUUID();
    const [times]=await setup(`begin;${guard}
      update ${plans} set invalidated_at=null,invalidation_reason=null where plan_id=${quote(ids[0])} and plan->>'fixture'='${tag}';
      update ${windows} set lease=${leased?quote(lease):'null'},lease_until=${leased?`clock_timestamp()+interval '${leaseSeconds} seconds'`:'null'},
        origin_at=clock_timestamp()-interval '30 seconds',starts_at=clock_timestamp()+interval '${issueSeconds} seconds',
        outcome_at=clock_timestamp()+interval '1 day',next_at='2099-01-05',issued=null,issued_at=null,issue_lease=null,
        observation=null,observed_at=null,observation_lease=null where ${matches};${state}commit;`);
    return {lease,times};
  }

  const emit=(name,evidence)=>console.log(JSON.stringify({name,...evidence}));
  async function check(name,leaseSeconds,issueSeconds,expected,{waitFor=[],mustBlock=false,lock='plan',beforeRelease,clock}={}){
    const {lease,times}=await prepare(leaseSeconds,issueSeconds);
    await candidate('savepoint deadline_case;');
    if(clock) await candidate(ddl.replace('accepted_at:=clock_timestamp();',`accepted_at:=${clock};`));
    let blockedAt=null, releasedAt=null, priorReceipt;
    if(mustBlock){
      const lockSql=lock==='window'?`select to_jsonb(origin) from ${windows} where ${matches} for update;`:
        lock==='relation'?`lock table ${windows} in share mode;`:
          `select to_jsonb(plan_id) from ${plans} where plan_id=${quote(ids[0])} for update;`;
      await blocker(`begin;${guard}${lockSql}`);
      if(beforeRelease) priorReceipt=await beforeRelease(blocker,lease);
    }
    const waiter=candidate(call(lease));
    try {
      if(mustBlock){
        for(let tries=0;tries<80;tries++){
          const [observed]=await setup(`select to_jsonb(clock_timestamp()) where ${blockingPid}=any(pg_blocking_pids(${pid}));`);
          if(observed){blockedAt=observed;break;}
          await wait(15);
        }
        assert.ok(blockedAt,'completion did not wait for the expected blocker');
        const latest=Math.max(0,...waitFor.map(key=>Date.parse(times[key])));
        for(const key of waitFor) assert.ok(Date.parse(blockedAt)<Date.parse(times[key]),`${key} elapsed before blocked`);
        if(latest) await setup(`do $$begin perform pg_sleep_until(${quote(new Date(latest+80).toISOString())}::timestamptz);end$$;`);
        [releasedAt]=await blocker("select to_jsonb(clock_timestamp());commit;");
        for(const key of waitFor) assert.ok(Date.parse(releasedAt)>=Date.parse(times[key]));
      }
      const [outcome]=await waiter;
      assert.equal(outcome,expected,name);
      const [after]=await candidate(state);
      assert.equal(after.accepted,outcome==='insufficient' || outcome==='replayed');
      assert.equal(after.receipt,after.accepted);
      assert.equal(after.observed,false);
      if(outcome==='stale') assert.equal(after.acceptedAt,null);
      if(outcome==='insufficient'){
        assert.ok(Date.parse(after.acceptedAt)<Math.min(Date.parse(times.leaseUntil),Date.parse(times.issueDeadline)));
        if(releasedAt) assert.ok(Date.parse(after.acceptedAt)>=Date.parse(releasedAt));
      }
      if(priorReceipt) assert.deepEqual(after,priorReceipt);
      emit(name,{times,blockedAt,releasedAt,outcome,after});
      return after;
    } finally {
      if(mustBlock) await blocker('rollback;');
      await waiter.catch(()=>{});
      await candidate('rollback to savepoint deadline_case;release savepoint deadline_case;');
    }
  }

  await check('valid before both deadlines',8,9,'insufficient');
  await check('expired before invocation',-1,9,'stale');
  const missed=await check('issue deadline passed before invocation',8,-1,'stale');
  assert.ok(missed.closed&&!missed.claimed);
  await check('plan lock crosses lease only',1.4,9,'stale',{mustBlock:true,waitFor:['leaseUntil']});
  const missedDuringWait=await check('plan lock crosses issue only',9,1.4,'stale',{mustBlock:true,waitFor:['issueDeadline']});
  assert.ok(missedDuringWait.closed&&!missedDuringWait.claimed);
  await check('plan lock crosses both deadlines',1.4,1.5,'stale',{mustBlock:true,waitFor:['leaseUntil','issueDeadline']});
  await check('plan lock releases before both deadlines',8,9,'insufficient',{mustBlock:true});
  await check('window lock crosses issue deadline',9,1.4,'stale',{mustBlock:true,lock:'window',waitFor:['issueDeadline']});
  await check('relation lock crosses lease expiry',1.4,9,'stale',{mustBlock:true,lock:'relation',waitFor:['leaseUntil']});
  await check('lease equality with injected server timestamp',8,9,'stale',{clock:'w.lease_until'});
  const exactIssue=await check('issue equality with injected server timestamp',9,8,'stale',{clock:'w.starts_at'});
  assert.ok(exactIssue.closed&&!exactIssue.claimed);
  await check('concurrent policy invalidation',8,9,'stale',{mustBlock:true,beforeRelease:async query=>{
    assert.deepEqual(await query(`select to_jsonb(private.aps_forecast_reliability_invalidate(${quote(ids[0])},'policyChanged'));`),[true]);
  }});
  await check('concurrent retirement',8,9,'stale',{mustBlock:true,beforeRelease:async query=>{
    assert.deepEqual(await query(`select to_jsonb(private.aps_forecast_reliability_invalidate(${quote(ids[0])},'modelChanged'));`),[true]);
  }});
  await check('concurrent duplicate reads one immutable receipt',8,9,'replayed',{mustBlock:true,beforeRelease:async(query,lease)=>{
    // The other connection runs the installed implementation with plenty of time remaining.
    assert.deepEqual(await query(call(lease)),['insufficient']);
    const [original]=await query(state);
    assert.ok(original.acceptedAt);
    return original;
  }});

  const {lease}=await prepare(-1,9);
  await candidate('savepoint reclaim_case;');
  await candidate(`update ${windows} set next_at=clock_timestamp()-interval '1 second' where ${matches};`);
  const [claimed]=await candidate('select private.aps_forecast_reliability_claim();');
  assert.equal(claimed.origin,origin);
  assert.notEqual(claimed.lease,lease);
  assert.deepEqual(await candidate(call(lease)),['stale']);
  await candidate(`do $$begin
    perform ${finish}(${quote(claimed.lease)},${result(ids[1])});
    raise exception 'wrong-scope result accepted';
  exception when invalid_parameter_value then null;end$$;`);
  assert.deepEqual(await candidate(call(claimed.lease)),['insufficient']);
  const [receipt]=await candidate(state);
  assert.deepEqual(await candidate(call(claimed.lease,result(ids[0],{reason:'altered'}))),['stale']);
  assert.deepEqual(await candidate(call(claimed.lease)),['replayed']);
  assert.deepEqual(await candidate(state),[receipt]);
  await candidate('rollback to savepoint reclaim_case;release savepoint reclaim_case;');
  emit('reclaim, scope, replay and altered replay',{priorHolder:'stale',crossScope:'rejected',replay:'replayed',altered:'stale',receipt});

  const issued=await prepare(1.4,9);
  const prediction=result(ids[0],{state:'issued'});
  await candidate('savepoint observation_case;');
  assert.deepEqual(await candidate(call(issued.lease,prediction)),['issued']);
  const [issueReceipt]=await candidate(state);
  await setup(`do $$begin perform pg_sleep_until(${quote(issued.times.leaseUntil)}::timestamptz+interval '50 ms');end$$;`);
  assert.deepEqual(await candidate(call(issued.lease,prediction)),['replayed']);
  assert.deepEqual(await candidate(state),[issueReceipt]);
  const observationLease=randomUUID();
  await candidate(`update ${windows} set lease=${quote(observationLease)},lease_until=clock_timestamp()+interval '9 seconds',
    origin_at=clock_timestamp()-interval '3 days',starts_at=clock_timestamp()-interval '2 days',
    outcome_at=clock_timestamp()-interval '1 day' where ${matches};`);
  const observation=result(ids[0],{state:'observed'});
  assert.deepEqual(await candidate(call(observationLease,observation)),['observed']);
  const [observationReceipt]=await candidate(`select jsonb_build_object('acceptedAt',observed_at,'closed',next_at is null)
    from ${windows} where ${matches};`);
  assert.ok(observationReceipt.acceptedAt&&observationReceipt.closed);
  assert.deepEqual(await candidate(call(observationLease,observation)),['replayed']);
  await candidate('rollback to savepoint observation_case;release savepoint observation_case;');
  emit('issued and observed receipts survive replay',{issueReplayAfterExpiry:true,issueReceipt,observationReceipt});

  const retry=await prepare(8,9);
  await candidate('savepoint retry_case;');
  assert.deepEqual(await candidate(call(retry.lease,'null')),['retry']);
  const [retryState]=await candidate(`select jsonb_build_object('leaseCleared',lease is null,'receiptAbsent',issued is null,
    'withinBackoff',next_at>clock_timestamp()+interval '55 seconds' and next_at<=clock_timestamp()+interval '1 minute')
    from ${windows} where ${matches};`);
  assert.deepEqual(retryState,{leaseCleared:true,receiptAbsent:true,withinBackoff:true});
  await candidate('rollback to savepoint retry_case;release savepoint retry_case;');
  emit('retry preserves bounded backoff',retryState);

  const [isolation]=await candidate(`select jsonb_build_object('otherFactoryActive',invalidated_at is null,
    'separateFactory',factory_id<>(select factory_id from ${plans} where plan_id=${quote(ids[0])}))
    from ${plans} where plan_id=${quote(ids[1])};`);
  assert.deepEqual(isolation,{otherFactoryActive:true,separateFactory:true});
  for(const role of ['anon','authenticated','service_role']){
    const [rights]=await candidate(`select to_jsonb(has_function_privilege('${role}','${finish}(uuid,jsonb)','EXECUTE'));`);
    assert.equal(rights,false);
    await candidate(`set local role ${role};do $$begin
      perform ${finish}(null,null);raise exception 'fixture role acquired access';
      exception when insufficient_privilege then null;end$$;reset role;`);
  }
  emit('permission and factory isolation',isolation);
  await candidate('rollback;');
}
