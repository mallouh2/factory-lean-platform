// Live canonical HTTP/DB check. Only named, temporary analytical test rows are committed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {databaseGuard,quote,verifyDatabase} from './production-recording-full-app/local-policy.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\ufeff/,''));
const config=read(root+'/runtime.json');
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(config.database,'factory_lean_quality_local');
assert.equal(config.applicationPort,29721);
assert.equal(path.resolve(config.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const guard=databaseGuard(config);
function sql(statements,readOnly=true) {
  const result=spawnSync(path.join(config.bin,'psql.exe'),
    ['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',config.database,'-v','ON_ERROR_STOP=1'],
    {encoding:'utf8',windowsHide:true,env,timeout:20000,input:`begin ${readOnly?'read only':''};${guard}
      set local statement_timeout='12s';set local lock_timeout='4s';${statements}commit;`});
  assert.equal(result.status,0,result.stderr||result.error?.message);
  return result.stdout.trim().split(/\r?\n/);
}
const identity=JSON.parse(sql(`select json_build_object('host',inet_server_addr(),'port',inet_server_port(),'database',current_database(),
  'data',current_setting('data_directory'),'cluster',(pg_control_system()).system_identifier::text);`)[0]);
verifyDatabase(config,identity);
assert.equal(identity.cluster,'7705305281178211340');

const f=quote(config.context.factory),actor=quote(config.context.owner);
const fixtureLine='c1bb5ceb-c025-4b8c-b005-592115a15224';
const marker='Controlled engineering browser '+randomUUID();
const forward=randomUUID(),reverse=randomUUID(),standard=randomUUID();
const freeze=randomUUID(),seal=randomUUID(),evidence=randomUUID();
const historyKey=createHash('sha256').update(marker).digest('hex');
const historicalModel='CONTROLLED-HISTORY-FIXTURE';
const historicalKg='0.125000000000000000000001';
const setupReason=revision=>marker+' / revision '+revision;
const base='http://127.0.0.1:29721';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const accounts=read(root+'/local-credentials.json').accounts;
const en=read(path.join(import.meta.dirname,'../src/locales/en.json'));
const ar=read(path.join(import.meta.dirname,'../src/locales/ar.json'));
const productionState=`select jsonb_build_array(
  (select jsonb_build_array(last_value,log_cnt,is_called) from private.production_order_number_seq),
  (select md5(string_agg(md5(to_jsonb(o)::text),'' order by o.id)) from public.production_orders o where factory_id=${f}),
  (select md5(string_agg(md5(to_jsonb(p)::text),'' order by p.id)) from public.production_plan_revisions p where factory_id=${f}));`;
const before=sql(productionState);
const fixture=JSON.parse(sql(`select jsonb_build_object('item',o.id,'product',o.product_id,'recipe',d.recipe_id,'revision',r.revision_no,
  'foreign',(select x.id from public.factories x where x.id<>o.factory_id and not exists(select from public.memberships m
    where m.factory_id=x.id and m.user_id=${actor}) order by x.id limit 1),
  'other',(select p.id from public.products p where p.factory_id=o.factory_id and p.id<>o.product_id
    order by p.code limit 1))
  from public.production_orders o join public.factories f on f.id=o.factory_id and f.is_demo
  join private.aps_combined_order_drafts d on (d.factory_id,d.parent_order_id)=(o.factory_id,o.id)
  join lateral (select revision_no from public.production_plan_revisions
    where (factory_id,item_id,after_line_id,after_start,after_finish)=(o.factory_id,o.id,o.line_id,o.start_time,o.expected_finish)
    order by revision_no desc limit 1) r on true
  where o.factory_id=${f} and o.line_id=${quote(fixtureLine)} and o.code='PO-0001205';`)[0]);
assert.ok(fixture.item&&fixture.recipe&&fixture.foreign&&fixture.other);
const configuration=base+'/api/aps-changeover/configuration?'+new URLSearchParams({factory:config.context.factory,item:fixture.item});
const matrix=base+'/api/aps-changeover/matrix?'+new URLSearchParams({factory:config.context.factory});
const governance=base+'/api/aps-changeover/governance?'+new URLSearchParams({factory:config.context.factory,context:forward});
const orderAdvice=base+'/api/aps-changeover/estimate?'+new URLSearchParams({factory:config.context.factory,item:fixture.item});
const browser=await chromium.launch({channel:'msedge',headless:true});
async function login(id) {
  const account=accounts.find(candidate=>candidate.id===id);
  assert.ok(account);
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  await context.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(base+'/?view=lean');
  await page.locator('input[name=email]').fill(account.email);
  await page.locator('input[name=password]').fill(account.password);
  await page.locator('form button.primary').click();
  await page.locator('.app-shell').waitFor();
  return page;
}
async function openSummary(page,label,scope=page) {
  const summary=scope.locator('summary').filter({hasText:label});
  if(await summary.evaluate(element=>!element.parentElement.open)) await summary.click();
  return summary.locator('..');
}
let seeded=false;
try {
  const page=await login(config.context.owner);
  const baseline=await page.request.get(matrix);
  assert.equal(baseline.status(),200);
  assert.deepEqual((await baseline.json()).rows,[]);
  const initial=(await (await page.request.get(configuration)).json()).configuration;
  assert.equal(initial.revision,'0');
  assert.equal(initial.plan.revision,fixture.revision);
  assert.deepEqual(initial.recipes.map(recipe=>recipe.id),[fixture.recipe]);
  assert.equal((await (await page.request.get(orderAdvice)).json()).advisory.state,'outsidePilot');

  sql(`select 1 from public.factories where id=${f} and is_demo for update;
    do $$begin if exists(select from private.aps_changeover_settings where factory_id=${f})
      or exists(select from private.aps_changeover_jobs where factory_id=${f})
      or exists(select from private.aps_changeover_policy where factory_id=${f})
      or exists(select from private.aps_changeover_configuration_attestations where (factory_id,item_id)=(${f},${quote(fixture.item)})
      ) then raise exception 'Verification needs the preserved unconfigured demo scope';end if;end$$;
    insert into private.aps_changeover_settings(factory_id,revision,line_id,actor_id)
      values(${f},1,${quote(fixtureLine)},${actor});
    insert into private.aps_changeover_context(factory_id,id,line_id,predecessor,successor,equipment_revision,epoch) values
      (${f},${quote(forward)},${quote(fixtureLine)},jsonb_build_object('product_id',${quote(fixture.other)}::uuid),
        jsonb_build_object('product_id',${quote(fixture.product)}::uuid,'recipe_revision_id',${quote(fixture.recipe)}::uuid),${quote(marker)},${quote(marker)}),
      (${f},${quote(reverse)},${quote(fixtureLine)},
        jsonb_build_object('product_id',${quote(fixture.product)}::uuid,'recipe_revision_id',${quote(fixture.recipe)}::uuid),
        jsonb_build_object('product_id',${quote(fixture.other)}::uuid),${quote(marker)},${quote(marker)});
    insert into private.aps_changeover_rule(factory_id,line_id,id,revision,metric,scope,coverage,value,effective_at,approved_by)
      values(${f},${quote(fixtureLine)},${quote(standard)},1,'scrap',jsonb_build_object('context.id',jsonb_build_array(${quote(forward)}::uuid)),
        array['whole_transition'],0,statement_timestamp(),${actor});
    insert into private.aps_changeover_policy(factory_id,version,metric,epoch,train_through,validate_through,confidence,
      min_training,min_holdout,absolute_error,maximum_mae,maximum_baseline_deterioration,approved_by)
      values(${f},1,'scrap',${quote(marker)},now()-interval '3 days',now()-interval '2 days',0.9,2,1,1,1,1,${actor});
    insert into private.aps_changeover_qualification_protocol(factory_id,context_id,metric,revision,policy_version,model_version,
      train_through,validate_through,review_days,baseline,baseline_reference,groups,reason,frozen_at,actor_id,request_id,intent)
      values(${f},${quote(forward)},'scrap',1,1,'FL-MM-APS1C-05@0.1',now()-interval '3 days',now()-interval '2 days',90,0,
        ${quote(marker)},'[]',${quote(marker)},now()-interval '4 days',${actor},${quote(freeze)},'{}');
    insert into private.aps_changeover_qualification_snapshot(factory_id,context_id,metric,revision,observations,review,sealed_at,actor_id,request_id)
      values(${f},${quote(forward)},'scrap',1,jsonb_build_array(jsonb_build_object('id',${quote(evidence)},'value',${quote(historicalKg)},
        'revision',1,'eligible',false,'site_evidence','demonstration','source_kind','measured','exclusion','nonoperational')),
        jsonb_build_object('reason',${quote(marker)}),now()-interval '1 day',${actor},${quote(seal)});
    -- Display-only history. The fixture has no adoption, and its only evidence is explicitly ineligible.
    insert into private.aps_changeover_estimate(factory_id,context_id,metric,adoption_key,policy_version,model_version,evidence,
      estimate,evaluation,review_at,qualification_revision)
      values(${f},${quote(forward)},'scrap',${quote(historyKey)},1,${quote(historicalModel)},
        jsonb_build_array(jsonb_build_object('id',${quote(evidence)},'revision',1)),${historicalKg},
        jsonb_build_object('state','controlledHistoryOnly'),now()+interval '90 days',1);`,false);
  seeded=true;
  const continuous=(await (await page.request.get(orderAdvice)).json()).advisory;
  assert.equal(continuous.state,'continuous');
  assert.equal(continuous.revision,fixture.revision);
  const rows=(await (await page.request.get(matrix)).json()).rows;
  assert.deepEqual(new Set(rows.map(row=>row.id)),new Set([forward,reverse]));
  assert.ok(rows.every(row=>row.advice.time.reason==='disabled'&&row.advice.scrap.reason==='disabled'));
  const standards=(await (await page.request.get(governance)).json()).standards;
  assert.ok(standards.some(rule=>rule.id===standard&&rule.value==='0'&&rule.unit==='kg'));
  const noRule=governance.replace(forward,reverse);
  assert.deepEqual((await (await page.request.get(noRule)).json()).standards,[]);
  const viewer=await login(config.context.viewer);
  assert.equal((await viewer.request.get(configuration)).status(),403);
  assert.equal((await viewer.request.get(matrix)).status(),403);
  for(const url of [configuration,matrix,governance]) {
    const crossFactory=url.replace(config.context.factory,fixture.foreign);
    assert.equal((await page.request.get(crossFactory)).status(),403);
  }
  const anonymous=await browser.newContext();
  assert.equal((await anonymous.request.get(configuration)).status(),401);
  assert.equal((await viewer.request.post(configuration,{data:{},headers:{origin:base}})).status(),403);
  await page.goto(base+'/?view=lean');
  await page.getByRole('button',{name:en.leanLibraries,exact:true}).click();
  const workspace=await openSummary(page,en.changeoverStandards);
  const setup=await openSummary(page,en.changeoverVerifyConfiguration,workspace);
  await setup.getByRole('combobox',{name:en.productionOrder,exact:true}).selectOption({label:'PO-0001205'});
  const recipe=setup.locator('[data-changeover-pinned-recipe]');
  await recipe.getByText(en.changeoverRecipePinned,{exact:false}).waitFor();
  await setup.getByRole('textbox',{name:en.changeoverEquipmentRevision,exact:true}).fill(marker);
  await setup.getByRole('textbox',{name:en.changeoverConfigurationEpoch,exact:true}).fill(marker);
  const save=setup.getByRole('button',{name:en.changeoverApproveSetup,exact:true});
  assert.equal(await save.isEnabled(),false);
  for(const revision of [1,2]) {
    await setup.getByRole('textbox',{name:en.changeoverApprovalNote,exact:true}).fill(setupReason(revision));
    const outcome=page.waitForResponse(response=>response.url().includes('/api/aps-changeover/configuration')&&response.request().method()==='POST');
    await save.click();
    assert.equal((await outcome).status(),200);
    await setup.getByText(en.changeoverConfigurationSaved,{exact:false}).waitFor();
    const current=(await (await page.request.get(configuration)).json()).configuration;
    assert.equal(current.revision,String(revision));
    assert.equal(current.history[0].actor_id,config.context.owner);
    assert.equal(current.history[0].reason,setupReason(revision));
    assert.equal(current.history[0].recipe_id,fixture.recipe);
    await setup.getByRole('button',{name:en.refresh,exact:true}).click();
    await recipe.waitFor();
  }
  const history=await openSummary(page,en.changeoverGovernanceHistory,setup);
  await history.getByText(setupReason(1),{exact:false}).waitFor();
  await history.getByText(setupReason(2),{exact:false}).waitFor();
  const learning=await openSummary(page,en.changeoverLearning,workspace);
  const direction=learning.getByRole('combobox',{name:en.changeoverTransition,exact:true});
  await direction.selectOption(forward);
  const standardView=await openSummary(page,en.changeoverGovernanceHistory,learning);
  await standardView.getByText(`0 ${en.lossKg}`,{exact:true}).waitFor();
  const qualifications=await openSummary(page,en.changeoverQualificationReadiness,learning);
  await qualifications.getByRole('combobox',{name:en.changeoverQualificationMetric,exact:true}).selectOption('scrap');
  const estimates=await openSummary(page,en.changeoverEstimateHistory,qualifications);
  await estimates.getByText(historicalModel,{exact:true}).waitFor();
  await estimates.getByText(`${historicalKg} ${en.lossKg}`,{exact:true}).waitFor();
  assert.equal(await qualifications.getByText(en.changeoverReadyForPilot,{exact:false}).count(),0);
  await direction.selectOption(reverse);
  const blankStandardView=await openSummary(page,en.changeoverGovernanceHistory,learning);
  await blankStandardView.getByText(en.noResults,{exact:true}).waitFor();
  for(const [lang,width] of [[en,1440],[ar,1440],[ar,390]]) {
    if(lang===ar&&await page.getByRole('button',{name:'العربية',exact:true}).isVisible())
      await page.getByRole('button',{name:'العربية',exact:true}).click();
    await page.setViewportSize({width,height:900});
    const section=await openSummary(page,lang.changeoverMatrix);
    await section.locator('li').first().waitFor();
    assert.equal(await section.locator('li').count(),2);
    assert.ok(await section.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
    assert.equal(await page.locator('.lean-page').getAttribute('dir'),lang===ar?'rtl':'ltr');
  }
  if(process.argv.includes('--owner-review')) {
    const replay=await browser.newPage({viewport:{width:390,height:844}});
    await replay.goto(base+'/aps-phase-1c-review.html');
    await replay.getByRole('heading',{name:'From changeover evidence to Planning advice'}).waitFor();
    for(const id of ['readiness','partial','supersession','fallback'])
      await replay.locator(`#${id}>summary`).click();
    await replay.getByText('Source evidence corrected',{exact:true}).waitFor();
    assert.ok(await replay.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }
  console.log('PASS live browser and canonical database: approved order and pinned recipe, two real Verify order setup submissions, revision and actor lineage, directed matrices, manual zero versus no standard, automatic continuous-run discovery, basic fallback, restricted/anonymous/cross-factory access, EN desktop and AR RTL desktop/mobile.');
} finally {
  await browser.close();
  if(seeded) sql(`select 1 from public.factories where id=${f} and is_demo for update;
    delete from private.aps_changeover_configuration_attestations where (factory_id,item_id,actor_id,epoch)=(${f},${quote(fixture.item)},${actor},${quote(marker)})
      and reason in (${[1,2].map(revision=>quote(setupReason(revision))).join(',')});
    delete from private.aps_changeover_rule where (factory_id,id,approved_by)=(${f},${quote(standard)},${actor});
    delete from private.aps_changeover_estimate where (factory_id,context_id,adoption_key,model_version)=(${f},${quote(forward)},${quote(historyKey)},${quote(historicalModel)});
    delete from private.aps_changeover_qualification_snapshot where (factory_id,context_id,request_id)=(${f},${quote(forward)},${quote(seal)});
    delete from private.aps_changeover_qualification_protocol where (factory_id,context_id,request_id)=(${f},${quote(forward)},${quote(freeze)});
    delete from private.aps_changeover_policy where (factory_id,metric,version,epoch)=(${f},'scrap',1,${quote(marker)});
    delete from private.aps_changeover_context where factory_id=${f} and id in (${quote(forward)},${quote(reverse)}) and epoch=${quote(marker)};
    delete from private.aps_changeover_settings where (factory_id,revision,line_id,actor_id)=(${f},1,${quote(fixtureLine)},${actor})
      and not planning_enabled and not automatic_opt_in;`,false);
  assert.deepEqual(sql(productionState),before);
  assert.deepEqual(sql(`select count(*) from private.aps_changeover_context where factory_id=${f} and epoch=${quote(marker)};
    select count(*) from private.aps_changeover_configuration_attestations where factory_id=${f} and epoch=${quote(marker)};`),['0','0']);
}
