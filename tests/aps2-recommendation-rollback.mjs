import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
import {shadowQuery, shadowScope, shadowSelect} from '../src/services/aps2-local-read.mjs';
import {buildPlanningShadow, evaluatePlanningShadow, recommendationVersions} from '../src/services/aps2-shadow.mjs';
import {databaseGuard, quote, verifyDatabase, verifyRuntime} from './production-recording-full-app/local-policy.mjs';

const [runtime,python,mode]=process.argv.slice(2);
assert.ok([undefined,'--installed','--prospective','--prospective-installed','--controlled-committed-trial'].includes(mode));
const committedTrial=mode==='--controlled-committed-trial';
if(committedTrial)assert.equal(process.argv[5],'APS1B-L2-2026-12-06-PO-0001197-PO-0001201');
const installedProspective=mode==='--prospective-installed'||committedTrial;
const prospective=mode==='--prospective'||installedProspective;
const installed=Boolean(mode);
const root='D:/FactoryLean/Preview/review-20261108';
assert.equal(path.resolve(runtime),path.resolve(root,'runtime.json'));
assert.ok(path.isAbsolute(python));
const config=JSON.parse(fs.readFileSync(runtime,'utf8').replace(/^\uFEFF/,''));
const repo=path.resolve(import.meta.dirname,'..');
assert.equal(path.resolve(config.repo),repo);
assert.equal(path.resolve(config.root),path.resolve(root));
assert.equal(config.databasePort,29719);
verifyRuntime(config,fs.readFileSync(config.environmentFile,'utf8'),process.env.NODE_ENV,root);
const migration=fs.readFileSync(path.join(repo,'supabase/migrations/20261202051518_aps_phase_2_recommendation_approval.sql'),'utf8');
const forward=mode==='--prospective'?fs.readFileSync(path.join(repo,'supabase/migrations/20261202061256_aps_phase_2_prospective_occupancy.sql'),'utf8'):'';
assert.ok(migration.includes(shadowQuery({f:'$1',a:'$2',b:'$3',ls:'$4',os:'$5'})));
assert.doesNotMatch(migration,/^\s*(?:begin|commit|rollback)\s*;/im);

function connect(){
  const child=spawn(path.join(config.bin,'psql.exe'),['-X','-qAt','-w','-h','127.0.0.1','-p','29719',
    '-U','quality_fixture','-d','factory_lean_quality_local','-v','ON_ERROR_STOP=1'],{windowsHide:true});
  let pending, errors='';
  child.stderr.on('data',chunk=>{errors+=chunk;});
  createInterface({input:child.stdout}).on('line',line=>{
    if(!pending)return;
    if(line===pending.marker){const call=pending;pending=null;call.resolve(call.rows);}
    else pending.rows.push(line);
  });
  child.on('error',error=>pending?.reject(error));
  child.on('close',()=>pending?.reject(Error(errors)));
  return {
    query(sql){
      assert.ok(!pending);
      return new Promise((resolve,reject)=>{
        const marker=randomUUID();
        pending={marker,resolve,reject,rows:[]};
        child.stdin.write(sql+'\n\\echo '+marker+'\n');
      });
    },
    close(){child.stdin.end('\\q\n');}
  };
}
const pg=connect(), other=connect();
const single=async(db,sql)=>(await db.query(sql)).at(-1);
const json=async(db,sql)=>JSON.parse(await single(db,sql));
const asActor=id=>`set local request.jwt.claim.sub=${quote(id)}; set local request.jwt.claim.role='authenticated';`;
const factory=quote(config.context.factory)+'::uuid';
const owner=config.context.owner, viewer=config.context.viewer;
const id=value=>quote(value)+'::uuid';
const payload=value=>quote(JSON.stringify(value))+'::jsonb';
const start=prospective?'2026-12-06T07:00:00.000Z':new Date(Math.ceil((Date.now()+60*60000)/60000)*60000).toISOString();
const scope=shadowScope({factory:config.context.factory,start,end:new Date(Date.parse(start)+(prospective?27*60000:86400000)).toISOString(),
  lines:['0d412199-b82c-4dab-8aa0-0f8d0b20aee5'],
  orders:['27d8a3c4-379b-4cc2-8ce1-255c180ad247','6107da4e-cab5-4315-b84e-686a6ecec232',
    ...prospective?[]:['3876b593-34a5-463d-a187-6c91695f1c6f']]});
const source=()=>json(pg,shadowSelect(scope));
const register=artifact=>json(pg,`select private.aps_phase2_register(${factory},${payload(artifact)});`);
const capture=(s=scope)=>`private.aps_phase2_capture(${factory},${quote(s.start)},${quote(s.end)},
  array[${s.lines.map(id)}],array[${s.orders.map(id)}])`;
const versions=recommendationVersions(repo);
async function solve(data){
  let artifact;
  const report=await evaluatePlanningShadow(scope,data,{python,repo,saveRecommendation:async value=>{
    artifact={...value,versions};return {classification:value.classification};
  }});
  assert.ok(artifact,JSON.stringify({status:report.status,excluded:report.excluded,lineEvidence:report.lineEvidence}));
  assert.ok(artifact.result.verification.includes(artifact.choice));
  return artifact;
}
const decision=(item,operation,revision,request=randomUUID(),fn='public.aps_phase2_recommendation_review')=>
  `${fn}(${factory},${id(item.id)},${quote(operation)},${revision},${id(request)},'Controlled planning review')`;
const apply=(item,request,manifest=versions)=>decision(item,'apply',2,request,'private.aps_phase2_decide')
  .replace(/\)$/,','+payload(manifest)+')');
const read=item=>`public.aps_phase2_recommendation_read(${factory},${id(item.id)})`;
const expect=(statement,state,message='')=>pg.query(`select pg_temp.expect(${quote(statement)},${quote(state)},${quote(message)});`);
const planFingerprint=`select md5(coalesce(string_agg(jsonb_build_array(id,line_id,start_time,expected_finish,
  planning_locked_at,actual_start,status)::text,'|' order by id),'')) from public.production_orders
  where factory_id=${factory};`;
const historyFingerprint=`select md5(coalesce(string_agg(to_jsonb(p)::text,'|' order by item_id,revision_no),''))
  from public.production_plan_revisions p where factory_id=${factory};`;
const wholeCounters=`select jsonb_build_object('sequence',(select last_value from private.production_order_number_seq),
  'physical',(select md5(coalesce(string_agg(to_jsonb(m)::text,'|' order by id),'')) from private.production_stock_movements m),
  'entries',(select md5(coalesce(string_agg(to_jsonb(e)::text,'|' order by id),'')) from public.production_entries e),
  'inventory',(select md5(coalesce(string_agg(to_jsonb(i)::text,'|' order by id),'')) from public.inventory_transactions i));`;
const newObjects=`select to_regclass('private.aps_phase2_recommendations') is not null;`;
const expectFunction=`create function pg_temp.expect(statement text, expected text, message text) returns void language plpgsql as $$
declare state text; detail text;
begin
  begin execute statement;
  exception when others then
    get stacked diagnostics state=returned_sqlstate,detail=message_text;
    if state=expected and strpos(detail,message)>0 then return; end if;
    raise;
  end;
  raise exception 'Expected % (%)',expected,message;
end;$$;`;
const prospectiveObject=`select to_regclass('private.aps_phase2_occupancy_assumptions') is not null;`;
const learningFingerprint=`select jsonb_build_array(
  (select md5(coalesce(string_agg(to_jsonb(o)::text,'|' order by occurrence_id,metric,revision),''))
   from private.aps_changeover_observation o where factory_id=${factory}),
  (select md5(coalesce(string_agg(to_jsonb(r)::text,'|' order by attempt_id,revision),''))
   from private.aps_restart_attempt_revisions r where factory_id=${factory}));`;
const saveAssumption=(row,revision,request=randomUUID(),withdraw=false)=>
  `public.aps_phase2_occupancy_save(${factory},${id(row.item)},${id(scope.lines[0])},
  ${quote(row.start)}::timestamptz,${quote(row.end)}::timestamptz,
  ${row.predecessor?id(row.predecessor):'null'},${row.minutes??0},${revision},${id(request)},
  'Controlled occupancy assumption for rollback only',${withdraw},${row.through?quote(row.through)+'::timestamptz':'null'})`;

async function verifyProspective(before,priorHistory,counters,original){
  const first=original.orders.find(row=>row.code==='PO-0001197').id;
  const second=original.orders.find(row=>row.code==='PO-0001201').id;
  const handoff='2026-12-06T07:12:00.000Z';
  const open={item:first,start:scope.start,end:handoff};
  const follow={item:second,start:handoff,end:scope.end,predecessor:first};
  const learningBefore=await json(pg,learningFingerprint);
  await expect(`select ${saveAssumption({...open,minutes:1},0)}`,'22023','aps_phase2_occupancy_incompatible');
  await expect(`select ${saveAssumption({...follow,predecessor:second},0)}`,'22023','aps_phase2_occupancy_incompatible');
  await pg.query(`${asActor(viewer)} set local role authenticated;`);
  await expect(`select ${saveAssumption(open,0)}`,'42501');
  await pg.query(`reset role; ${asActor(owner)} set local role authenticated;`);
  const otherFactory=await single(other,`select id from public.factories where id<>${factory} order by id limit 1;`);
  await expect(`select ${saveAssumption(open,0).replace(factory,id(otherFactory))}`,'42501');
  const request=randomUUID(), firstSave=saveAssumption(open,0,request);
  const saved=await json(pg,`select ${firstSave};`);
  assert.equal(saved.revision,1);
  assert.deepEqual(await json(pg,`select ${firstSave};`),saved);
  await expect(`select ${saveAssumption(open,0)}`,'40001','aps_phase2_occupancy_stale');
  await pg.query('reset role;');
  const half=await solve(await json(pg,`select ${capture()};`));
  assert.equal(half.classification,'conditional');
  assert.equal(half.occupancyBindings.length,1);
  await pg.query('savepoint short_release;');
  await json(pg,`select ${saveAssumption({...open,through:'2026-12-06T07:26:00.000Z'},1)};`);
  assert.equal((await solve(await json(pg,`select ${capture()};`))).classification,'conditional');
  await pg.query('rollback to short_release;');
  await pg.query('savepoint reusable_release;');
  const sequence=await json(pg,`select ${saveAssumption({...open,through:scope.end},1)};`);
  const reused=await solve(await json(pg,`select ${capture()};`));
  assert.equal(reused.classification,'verified');
  assert.deepEqual(reused.occupancyBindings.map(row=>row.request_id),[sequence.request,sequence.request]);
  const reusedRec=await register(reused);
  assert.equal((await json(pg,`select ${decision(reusedRec,'approve',1)};`)).state,'approved');
  await pg.query('rollback to reusable_release;');
  // An initial-release approval for the second slot does not cover its handoff.
  await json(pg,`select ${saveAssumption({...follow,predecessor:null},0)};`);
  assert.equal((await solve(await json(pg,`select ${capture()};`))).classification,'conditional');
  await json(pg,`select ${saveAssumption(follow,1)};`);
  const ready=await solve(await json(pg,`select ${capture()};`));
  assert.equal(ready.classification,'verified');
  assert.equal(ready.occupancyBasis,'basic');
  assert.deepEqual(ready.occupancyBindings.map(row=>[row.item_id,row.predecessor_id,row.revision]),
    [[first,null,1],[second,first,2]]);
  const forged=structuredClone(ready);
  forged.occupancyBindings[1].predecessor_id=null;
  await expect(`select private.aps_phase2_register(${factory},${payload(forged)})`,'22023','aps_phase2_unrepresentable');
  const rec=await register(ready);
  const readBack=await json(pg,`select ${read(rec)};`);
  assert.deepEqual(readBack.occupancyBindings,ready.occupancyBindings);
  assert.deepEqual(await json(pg,`select jsonb_agg(jsonb_build_array(revision,predecessor_id) order by revision)
    from private.aps_phase2_occupancy_assumptions where (factory_id,item_id)=(${factory},${id(second)});`),
    [[1,null],[2,first]]);
  assert.equal((await json(pg,`select ${decision(rec,'approve',1)};`)).state,'approved');
  if(installedProspective){
    await other.query(`begin; ${databaseGuard(config)} ${asActor(owner)} ${expectFunction} set local role authenticated;`);
    await other.query(`select pg_temp.expect(${quote('select '+decision(rec,'approve',1))},'55P03','lock timeout');`);
    await other.query('rollback;');
    console.log('PASS the competing planner request contended on the installed approval lock in rollback.');
  }

  await pg.query('savepoint withdrawal;');
  await json(pg,`select ${saveAssumption(follow,2,randomUUID(),true)};`);
  assert.equal((await json(pg,`select ${read(rec)};`)).state,'stale');
  assert.equal((await json(pg,`select ${apply(rec,randomUUID())};`)).invalidatedBy,'source_changed');
  await pg.query('rollback to withdrawal;');
  await pg.query('savepoint changed_config;');
  await pg.query(`update public.factories set structure_version=structure_version+1 where id=${factory};`);
  assert.equal((await json(pg,`select ${apply(rec,randomUUID())};`)).invalidatedBy,'source_changed');
  await pg.query('rollback to changed_config;');

  // Fail the second normal Planning write inside a subtransaction. This trigger
  // is a transaction-only test fixture and is never part of the migration.
  await pg.query(`savepoint failure;
    create function pg_temp.fail_second() returns trigger language plpgsql as $$
    begin raise exception 'controlled_second_assignment'; end; $$;
    create trigger aps2_rollback_fail_second before update of start_time on public.production_orders
    for each row when (new.id=${id(second)} and new.start_time is not null) execute function pg_temp.fail_second();`);
  await expect(`select ${apply(rec,randomUUID())}`,'P0001','controlled_second_assignment');
  assert.equal(await single(pg,planFingerprint),before);
  assert.equal(await single(pg,historyFingerprint),priorHistory);
  await pg.query('rollback to failure;');

  const requestApply=randomUUID();
  const applied=await json(pg,`select ${apply(rec,requestApply)};`);
  assert.equal(applied.state,'applied');
  assert.deepEqual(applied.applied.map(row=>[row.order,Date.parse(row.start),Date.parse(row.finish),row.planRevision]),
    [[first,Date.parse(scope.start),Date.parse(handoff),1],[second,Date.parse(handoff),Date.parse(scope.end),1]]);
  assert.deepEqual(await json(pg,`select ${apply(rec,requestApply)};`),applied);
  await expect(`select ${apply(rec,randomUUID())}`,'40001','aps_phase2_stale');
  assert.deepEqual(await json(pg,wholeCounters),counters);
  for(const item of [first,second]){
    await pg.query(`select public.revise_product_plan_confirmed(${factory},${id(item)},null,null,'other',
      'Controlled prospective trial restoration',private.planning_change_state(${factory},${id(item)})->>'fingerprint',false,gen_random_uuid());`);
  }
  assert.equal(await single(pg,planFingerprint),before);
  assert.equal(await single(pg,`select count(*) from public.production_plan_revisions
    where factory_id=${factory} and item_id in (${id(first)},${id(second)});`),'4');
  assert.equal((await json(pg,`select ${read(rec)};`)).events.length,2);
  assert.deepEqual(await json(pg,learningFingerprint),learningBefore);
  console.log('PASS exact two-slot prospective approval and apply, a reusable release covering two placements, wrong predecessor and missing proof blocked, stale and unauthorized writes rejected.');
  console.log('PASS atomic second-write failure, same-request replay, stale duplicate, restoration revisions and physical integrity.');
}
async function verifyCommittedTrial(counters,before){
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH||
    'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
  const browser=await chromium.launch({channel:'msedge',headless:true});
  let recommendation, release, first, second, stage='initial';
  const handoff='2026-12-06T07:12:00.000Z';
  const base='http://127.0.0.1:29721';
  const auditTables=['public.maintenance_requests','public.quality_rejections','private.quality_production_decisions',
    'private.production_execution_runs','public.sales_incoming_allocations'];
  const auditFingerprint=()=>json(pg,`select jsonb_build_array(${auditTables.map(table=>
    `(select md5(coalesce(string_agg(to_jsonb(row)::text,'|' order by to_jsonb(row)::text),'')) from ${table} row)`).join(',')});`);
  const approvalScope=(actor=owner)=>`begin; ${databaseGuard(config)} ${asActor(actor)}
    set local statement_timeout='15s'; set local lock_timeout='2s';`;
  const planRows=()=>json(pg,`select coalesce(jsonb_agg(jsonb_build_array(code,line_id,start_time,expected_finish,actual_start)
    order by code),'[]') from public.production_orders where factory_id=${factory} and id in (${scope.orders.map(id)});`);
  const currentState=()=>json(pg,`select jsonb_build_array(
    (select count(*) from public.production_plan_revisions where factory_id=${factory} and item_id in (${scope.orders.map(id)})),
    (select count(*) from private.aps_phase2_occupancy_assumptions where factory_id=${factory} and item_id in (${scope.orders.map(id)})),
    (select last_value from private.production_order_number_seq));`);
  const eqWindow=a=>assert.deepEqual(a.result[a.choice].runs.map(run=>[run.lot,run.line,run.staging,run.production,run.end]),
    [[first,scope.lines[0],0,0,12],[second,scope.lines[0],12,12,27]]);
  const explanation='CONTROLLED LOCAL SCHEDULING TRIAL ONLY. Assume warm-up, purge and inspection completed before 10:00 within the unreserved working window. Same verified recipe, equipment and settings through 10:27. No physical readiness or observed evidence.';
  const save=(expected,withdraw,reason)=>`select public.aps_phase2_occupancy_save(${factory},${id(first)},${id(scope.lines[0])},
    ${quote(scope.start)},${quote(handoff)},null,0,${expected},${id(randomUUID())},${quote(reason)},${withdraw},${quote(scope.end)});`;
  const auditBefore=await auditFingerprint(),learningBefore=await json(pg,learningFingerprint);
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  try {
    const account=JSON.parse(fs.readFileSync(path.join(config.root,'local-credentials.json'),'utf8')).accounts.find(row=>row.id===owner);
    assert.ok(account);
    const signIn=await context.request.post(base+'/api/auth',{headers:{origin:base},data:{email:account.email,password:account.password}});
    assert.equal(signIn.status(),200);
    await context.addInitScript(()=>localStorage.setItem('factory-language','en'));
    const page=await context.newPage();
    await page.goto(base+'/?view=planning');
    await page.locator('.planning-gantt').waitFor();
    assert.deepEqual(await currentState(),[0,0,1641]);
    assert.deepEqual(await planRows(),[['PO-0001197',null,null,null,null],['PO-0001201',null,null,null,null]]);

    await pg.query(approvalScope());
    const preparationScope={...scope,start:'2026-12-05T21:00:00.000Z'};
    const prep=buildPlanningShadow(preparationScope,await json(pg,`select ${capture(preparationScope)};`)).lineEvidence[0];
    assert.equal(prep.reference,'APS1B-L2');
    assert.deepEqual(prep.windows,[[0,627]]);
    assert.deepEqual(prep.holds,[]);
    assert.deepEqual(prep.limitations,[]);
    assert.equal(prep.protectedExecution,null);
    const initial=await json(pg,`select ${capture()};`);
    first=initial.orders.find(row=>row.code==='PO-0001197')?.id;
    second=initial.orders.find(row=>row.code==='PO-0001201')?.id;
    assert.ok(first&&second);
    assert.equal(initial.prospectiveOccupancy?.length??0,0);
    assert.ok(initial.centers.length===1&&initial.centers[0].status==='idle');
    const specifications=await json(pg,`select jsonb_build_array(
      private.aps_phase2_occupancy_context(${factory},${id(first)},${id(scope.lines[0])},null),
      private.aps_phase2_occupancy_context(${factory},${id(second)},${id(scope.lines[0])},${id(first)}));`);
    assert.ok(specifications.every(row=>row?.basicMinutes===0&&Number(row.rate)===100&&row.recipeRevision==='1'));
    const [{quantity:firstQuantity,...configuration},{quantity:secondQuantity,...following}]=specifications;
    assert.deepEqual([firstQuantity,secondQuantity].map(Number),[19,25]);
    assert.deepEqual(configuration,following);
    const nominal=await solve(initial);
    eqWindow(nominal);
    assert.equal(nominal.classification,'conditional');
    release=await json(pg,save(0,false,explanation));
    const ready=await solve(await json(pg,`select ${capture()};`));
    eqWindow(ready);
    assert.equal(ready.classification,'verified');
    assert.deepEqual(ready.occupancyBindings.map(row=>row.request_id),[release.request,release.request]);
    recommendation=await register(ready);
    assert.equal((await json(pg,`select ${read(recommendation)};`)).state,'presented');
    await pg.query('commit;');
    stage='registered';
    console.log('Controlled release registered',JSON.stringify({recommendation:recommendation.id,release:release.request}));

    const pid=Number(await single(other,'select pg_backend_pid();'));
    const winnerRequest=randomUUID();
    await pg.query(approvalScope());
    await other.query(`${approvalScope()} ${expectFunction}`);
    const approved=await json(pg,`select ${decision(recommendation,'approve',1,winnerRequest)};`);
    assert.equal(approved.state,'approved');
    const competing=expectOnOther(decision(recommendation,'approve',1), '40001','aps_phase2_stale');
    await pg.query('select pg_sleep(0.15);');
    const blocked=await single(pg,`select exists(select from pg_stat_activity where pid=${pid} and wait_event_type='Lock');`);
    await pg.query('commit;');
    stage='approved';
    await competing;
    await other.query('rollback;');
    assert.equal(blocked,'t','Competing request did not wait on the winner');
    await pg.query(approvalScope());
    assert.deepEqual(await json(pg,`select ${decision(recommendation,'approve',1,winnerRequest)};`),approved);
    await pg.query('rollback;');

    const request=randomUUID();
    await pg.query(approvalScope());
    const applied=await json(pg,`select ${apply(recommendation,request)};`);
    assert.equal(applied.state,'applied');
    assert.deepEqual(applied.applied.map(row=>[row.order,Date.parse(row.start),Date.parse(row.finish),row.planRevision]),
      [[first,Date.parse(scope.start),Date.parse(handoff),1],[second,Date.parse(handoff),Date.parse(scope.end),1]]);
    await pg.query('commit;');
    stage='applied';
    console.log('Atomic committed application',JSON.stringify({recommendation:recommendation.id,request,applied:applied.applied}));
    await pg.query(`${approvalScope()} ${expectFunction}`);
    assert.deepEqual(await json(pg,`select ${apply(recommendation,request)};`),applied);
    await expect(`select ${apply(recommendation,randomUUID())}`,'40001','aps_phase2_stale');
    await pg.query('rollback;');

    await page.reload();
    await page.locator('.planning-gantt').waitFor();
    await page.locator('.planning-gantt').getByText('Advanced range', {exact:true}).count().then(async count=>{
      if(count) await page.locator('.planning-gantt').getByText('Advanced range',{exact:true}).click();
      else await page.locator('.planning-window-start').locator('xpath=ancestor::details[1]').locator('summary').click();
    });
    await page.locator('.planning-window-start input').fill('2026-12-06T09:55');
    for(const [item,code] of [[first,'PO-0001197'],[second,'PO-0001201']]){
      const bar=page.locator(`.planning-gantt-block[data-item-id="${item}"]`);
      await bar.filter({hasText:code}).waitFor({timeout:8000});
    }
    const saw=await context.request.post(base+'/api/planning-shadow/review',{headers:{origin:base},
      data:{factory:config.context.factory,recommendation:recommendation.id,operation:'read'}});
    assert.equal(saw.status(),200);
    assert.equal((await saw.json()).state,'applied');
    console.log('PASS committed-winner contention, stale rejection, approval and application replay, and both actual Planning bars after browser reload.');
  } finally {
    await pg.query('rollback;');
    if(stage==='applied'){
      await pg.query(approvalScope());
      const beforeRestore=await planRows();
      assert.deepEqual(beforeRestore.map(row=>[row[0],row[1],Date.parse(row[2]),Date.parse(row[3]),row[4]]),
        [['PO-0001197',scope.lines[0],Date.parse(scope.start),Date.parse(handoff),null],
          ['PO-0001201',scope.lines[0],Date.parse(handoff),Date.parse(scope.end),null]]);
      for(const item of [first,second]){
        await pg.query(`select public.revise_product_plan_confirmed(${factory},${id(item)},null,null,'other',
          'APS controlled trial restoration',private.planning_change_state(${factory},${id(item)})->>'fingerprint',false,gen_random_uuid());`);
      }
      assert.equal(await single(pg,planFingerprint),before);
      await pg.query('commit;');
      stage='restored';
    }
    if(release&&['registered','approved','restored'].includes(stage)){
      await pg.query(approvalScope());
      await json(pg,save(release.revision,true,'Controlled scheduling trial ended. Retain this assumption as hypothetical audit history only.'));
      await pg.query('commit;');
    }
    await browser.close();
  }
  assert.equal(stage,'restored');
  assert.equal(await single(pg,planFingerprint),before);
  const revisions=await json(pg,`select jsonb_agg(jsonb_build_array(o.code,p.revision_no,p.event) order by o.code,p.revision_no)
    from public.production_plan_revisions p join public.production_orders o on (o.factory_id,o.id)=(p.factory_id,p.item_id)
    where p.factory_id=${factory} and p.item_id in (${scope.orders.map(id)});`);
  assert.deepEqual(revisions,[['PO-0001197',1,'initial'],['PO-0001197',2,'unscheduled'],
    ['PO-0001201',1,'initial'],['PO-0001201',2,'unscheduled']]);
  assert.deepEqual(await currentState(),[4,2,1641]);
  await pg.query(approvalScope());
  assert.equal((await json(pg,`select ${read(recommendation)};`)).events.length,2);
  await pg.query('rollback;');
  assert.deepEqual(await json(pg,wholeCounters),counters);
  assert.deepEqual(await auditFingerprint(),auditBefore);
  assert.deepEqual(await json(pg,learningFingerprint),learningBefore);
  console.log('PASS normal restoration, assumption withdrawal, complete revision and approval audit, and unchanged accounting, learning, Quality and Maintenance fingerprints.');
}
const expectOnOther=(statement,state,message)=>other.query(`select pg_temp.expect(${quote('select '+statement)},${quote(state)},${quote(message)});`);

try{
  await pg.query("set timezone='UTC';");
  await other.query("set timezone='UTC';");
  verifyDatabase(config,await json(pg,`select json_build_object('host',inet_server_addr(),'port',inet_server_port(),
    'database',current_database(),'data',current_setting('data_directory'));`));
  const counters=await json(pg,wholeCounters);
  const ledger=`select jsonb_build_array((select count(*) from private.aps_phase2_recommendations),
    (select count(*) from private.aps_phase2_recommendation_events));`;
  const ledgerBefore=installed?await json(pg,ledger):null;
  assert.equal(counters.sequence,1641);
  const before=await single(pg,planFingerprint);
  const priorHistory=await single(pg,historyFingerprint);
  assert.equal(await single(pg,newObjects),installed?'t':'f');
  if(prospective)assert.equal(await single(pg,prospectiveObject),installedProspective?'t':'f');
  if(committedTrial){
    await verifyCommittedTrial(counters,before);
    process.exitCode=0;
  }else{
  await pg.query(`begin; ${databaseGuard(config)} set local statement_timeout='15s';
    set local lock_timeout='2s'; set local timezone='UTC'; ${asActor(owner)} ${installed?'':migration} ${forward}
    ${expectFunction}`);
  const original=await source();
  const conditional=await solve(original);
  assert.equal(conditional.classification,'conditional');
  const blocked=await register(conditional);
  await expect(`select ${decision(blocked,'approve',1)}`,'22023','aps_phase2_conditional');
  await expect(`select ${decision(blocked,'apply',1)}`,'42501');
  assert.equal((await json(pg,`select ${read(blocked)};`)).state,'presented');
  assert.equal((await json(pg,`select ${decision(blocked,'reject',1)};`)).state,'rejected');
  console.log('PASS actual source capture and registration, conditional approval blocked, rejection recorded.');

  if(prospective){
    assert.equal(await single(pg,prospectiveObject),'t');
    assert.equal(await single(other,prospectiveObject),installedProspective?'t':'f');
    await verifyProspective(before,priorHistory,counters,original);
  }else{

  // The installed discovery function has no verified future-continuity
  // positive path. Supply that one controlled fact only to the private test
  // projection. Neither the shim nor any recommendation can leave this txn.
  await pg.query(`alter function private.aps_phase2_capture(uuid,timestamptz,timestamptz,uuid[],uuid[])
    rename to aps_phase2_capture_controlled_base;
    create function private.aps_phase2_capture(uuid,timestamptz,timestamptz,uuid[],uuid[]) returns jsonb
    language sql stable set search_path='' as $$
      select z || jsonb_build_object('evidence',(
        select coalesce(jsonb_agg(e || jsonb_build_object('restart',e->'restart'||
          jsonb_build_object('continuityVerified',true)) order by ord),'[]'::jsonb)
        from jsonb_array_elements(z->'evidence') with ordinality as t(e,ord)))
      from private.aps_phase2_capture_controlled_base($1,$2,$3,$4,$5) z;
    $$; revoke all on function private.aps_phase2_capture(uuid,timestamptz,timestamptz,uuid[],uuid[])
      from public,anon,authenticated,service_role;
    do $$begin execute pg_get_functiondef('private.aps_phase2_current(jsonb)'::regprocedure); end;$$;`);
  const controlled=await solve(await json(pg,`select ${capture()};`));
  assert.ok(['verified','limited'].includes(controlled.classification));
  assert.ok(controlled.input.orders.length>1);
  const subject=await register(controlled);
  const rejectedTwin=await register(controlled);
  assert.equal((await json(pg,`select ${decision(rejectedTwin,'supersede',1)};`)).state,'superseded');

  const otherFactory=await single(pg,`select id from public.factories where id<>${factory} order by id limit 1;`);
  await pg.query(`${asActor(viewer)} set local role authenticated;`);
  await expect(`select ${decision(subject,'approve',1)}`,'42501');
  await expect(`select ${apply(subject,randomUUID())}`,'42501');
  await pg.query(`reset role; ${asActor(owner)} set local role authenticated;`);
  await expect(`select public.aps_phase2_recommendation_read(${id(otherFactory)},${id(subject.id)})`,'42501');
  await other.query('begin; lock table public.sales_order_lines in row exclusive mode;');
  await expect(`select ${decision(subject,'approve',1)}`,'55P03');
  await other.query('rollback;');
  const approval=randomUUID();
  const approved=await json(pg,`select ${decision(subject,'approve',1,approval)};`);
  assert.equal(approved.state,'approved');
  assert.deepEqual(await json(pg,`select ${decision(subject,'approve',1,approval)};`),approved);
  await expect(`select ${decision(subject,'reject',1,approval)}`,'40001','aps_phase2_replay_conflict');
  await expect(`select ${decision(subject,'approve',1)}`,'40001','aps_phase2_stale');
  await pg.query('reset role;');
  assert.equal(await single(other,`select pg_try_advisory_xact_lock(hashtextextended((${factory})::text,0));`),'f');
  assert.equal(await single(other,newObjects),installed?'t':'f');
  if(installed){
    await other.query(`begin; ${databaseGuard(config)} ${asActor(owner)} ${expectFunction} set local role authenticated;`);
    await other.query(`select pg_temp.expect(${quote('select '+decision(subject,'approve',1))},'55P03','lock timeout');`);
    await other.query('rollback;');
    console.log('PASS a second authenticated approval call contended on the installed factory lock.');
  }
  console.log('PASS authenticated approval, duplicate replay, stale revision, factory isolation and two-session lock contention.');

  await pg.query('savepoint bound_material;');
  await pg.query(`insert into private.production_stock_movements(factory_id,material_id,quantity,kind,reference,evidence,actor)
    values(${factory},${id(controlled.source.stock[0].id)},-0.125,'ADJUSTMENT',gen_random_uuid(),'{"test":true}',${id(owner)});`);
  assert.equal((await json(pg,`select ${read(subject)};`)).state,'stale');
  assert.equal((await json(pg,`select ${apply(subject,randomUUID())};`)).state,'invalidated');
  await pg.query('rollback to bound_material;');
  await pg.query('savepoint bound_model;');
  assert.equal((await json(pg,`select ${apply(subject,randomUUID(),{...versions,checker:'0'.repeat(64)})};`)).invalidatedBy,'model_changed');
  await pg.query('rollback to bound_model;');

  const first=controlled.result[controlled.choice].runs[0];
  await pg.query('savepoint execution_changed;');
  await pg.query(`select public.plan_product_item(${factory},${id(first.lot)},${id(first.line)},clock_timestamp());
    select public.start_product_item(${factory},${id(first.lot)});`);
  assert.equal(await single(pg,`select status from public.production_orders where id=${id(first.lot)};`),'active');
  assert.equal((await json(pg,`select ${apply(subject,randomUUID())};`)).invalidatedBy,'source_changed');
  await pg.query('rollback to execution_changed;');

  await pg.query('savepoint maintenance_changed;');
  const center=controlled.source.centers.find(row=>row.line_id===first.line);
  const request=id(randomUUID()), maintenance=id(randomUUID());
  await pg.query(`insert into public.maintenance_requests(id,factory_id,code,work_center_id,line_id,title,priority,source,
    requested_by,requested_by_name,maintenance_kind,estimated_duration_minutes)
    values(${request},${factory},${quote('APS2-ROLLBACK-'+randomUUID())},${id(center.id)},${id(first.line)},
      'Controlled maintenance reservation','NORMAL','MANUAL',${id(owner)},'Controlled reviewer','PLANNED',20);
    insert into public.maintenance_schedules(id,factory_id,maintenance_request_id,state,planned_start,planned_end,confirmed_by,confirmed_at)
    values(${maintenance},${factory},${request},'CONFIRMED',${quote(scope.start)}::timestamptz,
      ${quote(scope.start)}::timestamptz+interval '20 minutes',${id(owner)},clock_timestamp());
    insert into public.maintenance_schedule_resources(factory_id,schedule_id,resource_kind,line_id,impact_reason,evidence)
    values(${factory},${maintenance},'LINE',${id(first.line)},'Controlled reservation','{}');`);
  assert.equal((await json(pg,`select ${apply(subject,randomUUID())};`)).invalidatedBy,'source_changed');
  await pg.query('rollback to maintenance_changed;');
  await pg.query('savepoint configuration_changed;');
  await pg.query(`update public.factories set structure_version=structure_version+1 where id=${factory};`);
  assert.equal((await json(pg,`select ${apply(subject,randomUUID())};`)).invalidatedBy,'source_changed');
  await pg.query('rollback to configuration_changed;');
  await pg.query('savepoint pinned_changed;');
  await pg.query(`select public.plan_product_item(${factory},${id(first.lot)},${id(first.line)},${quote(scope.start)}::timestamptz);
    select public.set_plan_lock(${factory},${id(first.lot)},true);`);
  assert.equal((await json(pg,`select ${apply(subject,randomUUID())};`)).invalidatedBy,'source_changed');
  assert.equal(await single(pg,`select planning_locked_at is not null from public.production_orders where id=${id(first.lot)};`),'t');
  await pg.query('rollback to pinned_changed;');
  console.log('PASS changed stock, model, actual production, Maintenance, configuration and pinned work invalidate a proposal.');

  const mismatch=structuredClone(controlled);
  mismatch.result[mismatch.choice].runs.at(-1).end++;
  const failed=await register(mismatch);
  assert.equal((await json(pg,`select ${decision(failed,'approve',1)};`)).state,'approved');
  await expect(`select ${apply(failed,randomUUID())}`,'40001','aps_phase2_operational_duration_changed');
  assert.equal(await single(pg,planFingerprint),before);
  assert.equal(await single(pg,historyFingerprint),priorHistory);
  assert.equal((await json(pg,`select ${read(failed)};`)).state,'approved');

  const attempt=randomUUID();
  const applied=await json(pg,`select ${apply(subject,attempt)};`);
  assert.equal(applied.state,'applied');
  assert.equal(applied.applied.length,controlled.input.orders.length);
  assert.ok(applied.applied.every(plan=>plan.planRevision>0));
  assert.deepEqual(await json(pg,`select ${apply(subject,attempt)};`),applied);
  await expect(`select ${apply(subject,randomUUID())}`,'40001','aps_phase2_stale');
  assert.equal((await json(pg,`select ${read(subject)};`)).events.length,2);
  assert.equal((await json(pg,`select ${read(failed)};`)).state,'stale');
  assert.equal(await single(pg,`select evidence=${payload(controlled)} from private.aps_phase2_recommendations
    where (factory_id,id)=(${factory},${id(subject.id)});`),'t');
  assert.equal(await single(pg,`select private.aps_phase2_expired(${payload(controlled)},${quote(scope.end)});`),'t');
  assert.deepEqual(await json(pg,wholeCounters),counters);
  if(installed){
    await other.query(`begin; ${databaseGuard(config)} ${asActor(owner)} ${expectFunction} set local lock_timeout='2s'; set local role authenticated;`);
    await other.query(`select pg_temp.expect(${quote('select public.start_product_item('+factory+','+id(first.lot)+')')},'55P03','lock timeout');`);
    await other.query('rollback;');
    console.log('PASS an actual Start command contended on the installed application locks.');
  }
  for(const plan of applied.applied){
    const order=controlled.source.orders.find(row=>row.id===plan.order);
    const line=controlled.source.lines.find(row=>row.id===plan.line);
    console.log(`ROLLBACK placement ${order.code} → ${line.code}, ${(Date.parse(plan.finish)-Date.parse(plan.start))/60000} min.`);
  }
  console.log('PASS all assignments applied through the existing command in rollback, atomic failure, replay, plan audit and physical integrity.');
  }

  await pg.query('rollback;');
  assert.equal(await single(other,planFingerprint),before);
  assert.equal(await single(other,historyFingerprint),priorHistory);
  assert.deepEqual(await json(other,wholeCounters),counters);
  assert.equal(await single(other,newObjects),installed?'t':'f');
  if(installed)assert.deepEqual(await json(other,ledger),ledgerBefore);
  if(prospective)assert.equal(await single(other,prospectiveObject),installedProspective?'t':'f');
  if(installedProspective)assert.equal(await single(other,'select count(*) from private.aps_phase2_occupancy_assumptions;'),'0');
  console.log('PASS no test plans or evidence persisted. Counter remained 1641.');
  }
}finally{pg.close();other.close();}
