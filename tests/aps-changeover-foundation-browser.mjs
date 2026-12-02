// Canonical preview only. Browser checks leave the pilot and operational data unchanged.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {changeoverGovernanceResponse} from '../src/utils/changeover-governance.mjs';
import {withQualificationBrowserFixture} from './aps-changeover-qualification-browser-fixture.mjs';

const read = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\ufeff/,''));
const root = 'D:/FactoryLean/Preview/review-20261108';
const config = read(path.join(root,'runtime.json'));
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.applicationPort,29721);
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(path.resolve(config.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const accounts = read(path.join(root,'local-credentials.json')).accounts;
const en = read(path.join(import.meta.dirname,'../src/locales/en.json'));
const ar = read(path.join(import.meta.dirname,'../src/locales/ar.json'));
const base = 'http://127.0.0.1:29721';
const settingsUrl = base+'/api/aps-changeover?'+new URLSearchParams({factory:config.context.factory});
const evidenceUrl = base+'/api/aps-changeover/evidence?'+new URLSearchParams({factory:config.context.factory});
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE_PATH ||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const browser = await chromium.launch({channel:'msedge',headless:true});
const restartOnly=process.argv.includes('--restart-ui');
const restartInstalled=process.argv.includes('--restart-installed');
const screenshots = process.argv.includes('--screenshots')
  ? fs.mkdtempSync(path.join(os.tmpdir(),restartOnly?'factory-lean-restart-browser-':'factory-lean-phase1c-browser-')) : null;

async function login(id) {
  const user = accounts.find(account=>account.id===id);
  assert.ok(user);
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  await context.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const page = await context.newPage();
  await page.goto(base+'/?view=lean');
  await page.locator('input[name=email]').fill(user.email);
  await page.locator('input[name=password]').fill(user.password);
  await page.locator('form button.primary').click();
  await page.locator('.app-shell').waitFor();
  return page;
}

async function openSettings(page,labels) {
  const summary = page.locator('summary').getByText(labels.changeoverStandards,{exact:true});
  if (!await summary.isVisible()) await page.getByRole('button',{name:labels.leanLibraries,exact:true}).click();
  await summary.focus();
  await page.keyboard.press('Enter');
  await page.getByText(labels.changeoverPlanningCurrent,{exact:true}).waitFor();
  return page.locator('.lean-changeover-settings');
}

async function checkScrapReview(page) {
  const entry=randomUUID(), occurrence=randomUUID(), event=randomUUID();
  const posting={id:randomUUID(),entry_id:entry,item_id:randomUUID(),unit:'meter',source:{scrap_kg:'5',startup_kg:'1'},
    product_name:'Controlled pipe fixture',product_name_ar:'عينة أنبوب تجريبية',item_code:'PO-TEST-APS1C',
    line_name:'Fixture line',shift_name:'Fixture shift',original:[],recorded:[],operations:{},history:[],can_inspect:true,quality:null};
  let review={state:'unknown'};
  const pathScrap='/api/aps-changeover/scrap';
  const actual=await page.request.get(base+pathScrap+'?'+new URLSearchParams({factory:config.context.factory,entry}));
  assert.equal(actual.status(),200);
  assert.deepEqual(await actual.json(),{choices:[]});
  await page.route('**/api/manufactured-output?*',route=>{
    if (new URL(route.request().url()).searchParams.get('mode')!=='quality') return route.fallback();
    return route.fulfill({json:{available:true,rows:[posting]}});
  });
  const attempts=[];
  await page.route('**/api/aps-changeover/scrap?*',async route=>{
    if(route.request().method()==='POST'){
      const request=route.request().postDataJSON();
      attempts.push(request);
      review={state:'measured',kg:request.kg,weighed_kg:request.kg,precision:request.precision,
        measurement_ref:request.ticket,restart_kg:request.restart,regular_kg:request.regular,note:request.note,
        unclassified_kg:'0.375',revision:attempts.length};
      await route.fulfill({json:{ok:true}});
    }else await route.fulfill({json:{choices:[{occurrence,event,predecessor:'PO-TEST-BEFORE',successor:posting.item_code,
      finished_at:'2026-11-29T08:30:00Z',total_kg:'5',startup_kg:'1',restart_floor_kg:'0.5',review}]}});
  });
  await page.getByRole('button',{name:'English',exact:true}).click();
  await page.goto(base+'/?view=quality');
  await page.getByRole('button',{name:posting.item_code,exact:true}).click();
  const panel=page.locator('details').filter({has:page.locator('summary').filter({hasText:en.changeoverScrapEvidence})}).last();
  await panel.locator('summary').first().click();
  await panel.getByLabel(en.changeoverScrapWeighed).fill('1.125');
  await panel.getByLabel(en.changeoverScrapResolution).fill('0.001');
  await panel.getByLabel(en.changeoverScrapTicket).fill('synthetic-scale-ticket');
  await panel.getByLabel(en.changeoverScrapRegular).fill('2');
  await panel.getByLabel(en.changeoverConfirmationNote).fill('Physically separated sample');
  await panel.getByLabel(en.changeoverScrapComplete).check();
  await panel.getByLabel(en.changeoverScrapDisjoint).check();
  await panel.getByRole('button',{name:en.changeoverScrapApprove}).click();
  await panel.getByText(en.changeoverScrapUnclassified).waitFor();
  assert.equal(attempts.length,1);
  assert.deepEqual([attempts[0].kg,attempts[0].precision,attempts[0].restart,attempts[0].regular,attempts[0].occurrence,attempts[0].event],
    ['1.125','0.001','0.5','2',occurrence,event]);
  if(screenshots) await panel.screenshot({path:path.join(screenshots,'quality-scrap-en.png')});
  await page.getByRole('button',{name:'العربية',exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  const summary=page.locator('summary').filter({hasText:ar.changeoverScrapEvidence});
  await summary.waitFor();
  if(!await summary.evaluate(el=>el.parentElement.open)) await summary.click();
  const arabic=summary.locator('..');
  await arabic.getByLabel(ar.changeoverScrapWeighed).waitFor();
  assert.equal(await page.locator('.quality-page').getAttribute('dir'),'rtl');
  assert.ok(await arabic.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.equal(await arabic.getByLabel(ar.changeoverScrapWeighed).inputValue(),'1.125');
  if(screenshots) await arabic.screenshot({path:path.join(screenshots,'quality-scrap-ar.png')});
  console.log('PASS populated Quality browser fixture, English desktop and Arabic RTL 390px, exact submit payload. Fixture requests were intercepted before writes.');
}

async function checkLiveScrapReader(page) {
  const query=new URLSearchParams({factory:config.context.factory,mode:'quality'});
  const rowsResponse=await page.request.get(base+'/api/manufactured-output?'+query);
  assert.equal(rowsResponse.status(),200);
  const {rows}=await rowsResponse.json();
  const row=rows.find(record=>record.item_code==='PO-0001207' && record.source?.scrap_kg!=null)
    ?? rows.find(record=>record.source?.scrap_kg!=null);
  assert.ok(row,'A live Quality output with a physical scrap posting is required');
  for(const [labels,language,width] of [[en,'English',1440],[ar,'العربية',390]]){
    await page.getByRole('button',{name:language,exact:true}).click();
    await page.setViewportSize({width,height:900});
    await page.goto(base+'/?view=quality');
    const loaded=page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.pathname==='/api/aps-changeover/scrap' && url.searchParams.get('entry')===row.entry_id
        && response.request().method()==='GET';
    });
    await page.getByRole('button',{name:row.item_code,exact:true}).first().click();
    const response=await loaded;
    assert.equal(response.status(),200);
    const {choices}=await response.json();
    assert.ok(Array.isArray(choices));
    const review=page.locator('summary').filter({hasText:labels.changeoverScrapEvidence});
    if(choices.length) await review.first().waitFor();
    else assert.equal(await review.count(),0);
    assert.equal(await page.locator('.quality-page').getAttribute('dir'),labels===ar?'rtl':'ltr');
    console.log(`PASS live Quality read ${row.item_code}, ${width}px, ${choices.length} eligible changeover choices.`);
  }
}

async function checkGovernancePrecision(page,viewer,defaults,line,live=null) {
  const context=live?.context??randomUUID();
  const governanceUrl=base+'/api/aps-changeover/governance?'+new URLSearchParams({factory:config.context.factory,context});
  assert.equal((await page.request.get(governanceUrl)).status(),live?200:404);
  assert.equal((await viewer.request.get(governanceUrl)).status(),403);
  const exact=live?.exact??'0.125000000000000000000001';
  const revision=live?.version??'9';
  if(live) {
    const url=base+'/api/aps-changeover/qualification?'+new URLSearchParams({factory:config.context.factory,context,metric:'scrap'});
    const fetched=await page.request.get(url);
    assert.equal(fetched.status(),200,await fetched.text());
    const {qualification,evaluation,currentEvidence}=await fetched.json();
    assert.equal(qualification.protocol.baseline,exact);
    assert.equal(qualification.snapshot.observations[0].value,exact);
    assert.equal(qualification.snapshot.observations[0].site_evidence,'demonstration');
    assert.equal(evaluation.state,'unknown');
    assert.deepEqual(currentEvidence,{state:'pending',reason:'noEligibleEvidence'});
    assert.equal((await viewer.request.get(url)).status(),403);
    const evaluated=await page.request.post(url+'&revision=1',{data:{action:'evaluate',request:randomUUID()},headers:{origin:base}});
    assert.equal(evaluated.status(),200,await evaluated.text());
    const replay=await evaluated.json();
    assert.equal(replay.evaluation.state,'unknown');
    assert.equal(replay.publication,null);
  }
  await page.route('**/api/aps-changeover?*',route=>route.fulfill({json:{...defaults,settings:{...defaults.settings,line_id:line}}}));
  await page.route('**/api/aps-changeover/evidence?*',route=>route.fulfill({json:route.request().url().includes('context=')
    ? {available:true,metrics:{time:{state:'incomplete'},scrap:{state:'incomplete'}}}
    : {available:true,contexts:[{id:context,before_name:'Fixture pipe A',after_name:'Fixture pipe B',equipment_revision:'Fixture',epoch:'Controlled'}]}}));
  if(!live) await page.route('**/api/aps-changeover/governance?*',route=>{
    assert.equal(new URL(route.request().url()).searchParams.get('context'),context);
    return route.fulfill({json:changeoverGovernanceResponse({policy_heads:{time:'0',scrap:'9'},standards:[{
      id:randomUUID(),revision:1,metric:'scrap',value:exact,unit:'kg',effective_at:'2026-11-30T05:00:00Z',
    }]})});
  });
  for(const [labels,language,width] of [[en,'English',1440],[ar,'العربية',390]]){
    await page.getByRole('button',{name:language,exact:true}).click();
    await page.setViewportSize({width,height:900});
    await page.goto(base+'/?view=lean');
    await openSettings(page,labels);
    await page.getByText(labels.changeoverLearning,{exact:true}).click();
    await page.getByLabel(labels.changeoverTransition).selectOption(context);
    await page.getByText(labels.changeoverGovernanceHistory,{exact:true}).click();
    const panel=page.locator('details').filter({has:page.locator('summary').filter({hasText:labels.changeoverGovernanceHistory})}).last();
    await panel.getByText(exact,{exact:false}).waitFor();
    assert.ok((await panel.innerText()).includes(exact));
    assert.ok(await panel.getByText(revision,{exact:true}).count()>0);
    assert.ok(await panel.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
    assert.equal(await page.locator('.lean-page').getAttribute('dir'),labels===ar?'rtl':'ltr');
    if(live) {
      await page.getByText(labels.changeoverQualificationReadiness,{exact:true}).click();
      await page.getByLabel(labels.changeoverQualificationMetric).selectOption('scrap');
      await page.getByText(labels.changeoverQualificationMoreEvidence,{exact:false}).waitFor();
      await page.goto(base+'/?view=planning');
      await page.getByText(labels.changeoverAdvisoryTitle,{exact:true}).click();
      await page.getByLabel(labels.changeoverTransition).selectOption(context);
      await page.getByText(labels.changeoverAdvisoryDisabled,{exact:true}).first().waitFor();
      const advisory=page.locator('details').filter({has:page.locator('summary').filter({hasText:labels.changeoverAdvisoryTitle})}).last();
      assert.ok(await advisory.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
      assert.equal(await page.locator('.planning-page').getAttribute('dir'),labels===ar?'rtl':'ltr');
      const route='**/api/aps-changeover/estimate?*';
      const showPartial=intercept=>intercept.fulfill({json:{available:true,estimates:{
        time:{state:'withheld',reason:'engineeringStandard'},scrap:{state:'active',value:exact,unit:'kg',review_due:false},
      }}});
      await page.route(route,showPartial);
      try {
        await page.getByLabel(labels.changeoverTransition).selectOption('');
        await page.getByLabel(labels.changeoverTransition).selectOption(context);
        await advisory.getByText(labels.changeoverAdvisoryEngineering,{exact:true}).waitFor();
        await advisory.getByText(exact,{exact:false}).waitFor();
      } finally {
        await page.unroute(route,showPartial);
      }
    }
  }
  console.log(live?'PASS live qualification, evaluator, governance and disabled Planning advisory in English desktop and Arabic RTL mobile. Context navigation and the populated partial-advice browser case were controlled.'
    :'PASS live governance 404/403 and controlled exact decimal/policy revision display in English desktop and Arabic RTL mobile.');
}

if(restartOnly) {
  try {
    const page=await login(config.context.owner);
    await page.locator('.lean-overview').waitFor();
    if(await page.locator('html').getAttribute('lang')==='ar') await page.getByRole('button',{name:'English',exact:true}).click();
    const settings=await openSettings(page,en);
    const line=await settings.getByLabel(en.changeoverPilotLine).locator('option',{hasText:'APS 1B Demo · Extrusion'}).getAttribute('value');
    const setup=page.locator('details').filter({has:page.locator('summary').getByText(en.changeoverVerifyConfiguration,{exact:true})}).last();
    await setup.locator('summary').click();
    const choice=setup.getByLabel(en.productionOrder).locator('option',{hasText:restartInstalled?'PO-0001205':'PO-0000493'});
    await choice.waitFor({state:'attached'});
    const item=await choice.getAttribute('value');
    assert.ok(line&&item);
    const shared=base+'/api/aps-changeover/estimate?'+new URLSearchParams({factory:config.context.factory,item});
    const withRestart=shared+'&'+new URLSearchParams({restart:'1',line,start:'2026-12-02T10:00:00.000Z'});
    const ordinary=await page.request.get(shared);
    const optional=await page.request.get(withRestart);
    assert.equal(ordinary.status(),200);
    assert.equal(optional.status(),200);
    const real=await ordinary.json();
    assert.equal(real.available,true);
    const body=await optional.json();
    if(restartInstalled){
      assert.equal(body.restart.state,'verifiedFutureContextRequired',JSON.stringify(body));
      assert.equal(body.restart.proposed,true);
      assert.equal(body.restart.capacitySource,'basic');
      assert.deepEqual(body.restart.metrics,{});
      assert.deepEqual(body.advisory,real.advisory);
      const configResponse=await page.request.get(base+'/api/aps-changeover/configuration?'+
        new URLSearchParams({factory:config.context.factory,item}));
      const {configuration}=await configResponse.json();
      const exact=await page.request.get(shared+'&'+new URLSearchParams({
        restart:'1',line:configuration.plan.line,start:new Date(configuration.plan.start).toISOString(),
        revision:String(configuration.plan.revision),
      }));
      assert.equal(exact.status(),200);
      const active=await exact.json();
      assert.equal(active.restart.state,'confirmedStartup',JSON.stringify(active));
      assert.equal(active.restart.capacitySource,'basic');
      await page.goto(base+'/?view=planning');
      await page.locator(`.planning-work-table [data-item-id="${item}"] button.planning-table-select`).click();
      const drawer=page.getByRole('dialog');
      const panel=drawer.getByRole('region',{name:en.restartPlanningTitle});
      await panel.getByText(en.restartStartupObserved,{exact:true}).waitFor();
      await panel.getByText(en.changeoverBasicInUse,{exact:false}).waitFor();
      assert.equal(await panel.getByText(en.changeoverValueUnknown,{exact:true}).count(),3);
    } else assert.deepEqual(body,real);
    const anonymous=await browser.newContext();
    assert.equal((await anonymous.request.get(withRestart)).status(),401);
    await anonymous.close();
    console.log(restartInstalled?
      'PASS actual installed browser-to-database restart advice from the Planning drawer, confirmed startup, proposed gap fallback and unauthorized denial.':
      'PASS browser-to-database Changeover advice and safe omission of the unapplied restart reader.');

    for(const [lang,width,labels] of [['en',1440,en],['ar',1440,ar],['ar',390,ar]]){
      await page.setViewportSize({width,height:900});
      await page.goto(base+'/aps-changeover-demo?view=restart&lang='+lang);
      const region=page.getByRole('region',{name:labels.restartPlanningTitle});
      await region.waitFor();
      const menu=page.getByLabel(labels.changeoverDemoCase);
      await region.getByText(labels.restartStartupObserved,{exact:true}).waitFor();
      const cases=[[1,labels.restartObserved],[2,labels.restartMaintenanceHold],[3,labels.restartPhysicalStopOpen],
        [4,labels.restartObserved],[5,labels.restartContinuous],[6,labels.restartObserved],[7,labels.restartObserved],
        [8,labels.restartObserved],[9,labels.restartEvidenceIncomplete],[10,labels.restartObserved]];
      for(const [value,label] of cases){
        await menu.selectOption(String(value));
        await region.getByText(label,{exact:true}).waitFor();
      }
      await region.getByText(labels.restartTimeConflict,{exact:true}).waitFor();
      await region.getByText('0.1250001',{exact:false}).waitFor();
      await menu.selectOption('8');
      assert.ok((await region.getByRole('definition').last().innerText()).includes('0'));
      assert.equal(await region.getByText(labels.changeoverValueUnknown,{exact:true}).count(),2);
      await region.locator('summary').focus();
      await page.keyboard.press('Enter');
      await region.getByText(labels.restartCapacityScope,{exact:true}).waitFor();
      assert.equal(await page.getByRole('main').getAttribute('dir'),lang==='ar'?'rtl':'ltr');
      assert.ok(await region.evaluate(element=>element.scrollWidth<=element.clientWidth+1),'Restart panel overflows');
      if(screenshots) await region.screenshot({path:path.join(screenshots,`restart-${lang}-${width}.png`)});
      await menu.selectOption('6');
      const timeline=page.locator('.fl-timeline');
      await timeline.getByText(labels.restartUniqueOccupancy,{exact:true}).waitFor();
      await timeline.getByText(/12 \+ 9 − 7 = /).waitFor();
      await timeline.getByRole('button',{name:new RegExp(labels.restartSharedOccupancy)}).focus();
      assert.equal(await timeline.locator('.fl-timeline-bar').count(),3);
      const widths=await timeline.locator('.fl-timeline-bar').evaluateAll(nodes=>nodes.map(el=>parseFloat(el.style.inlineSize)));
      assert.ok([720,540,420].every((seconds,index)=>Math.abs(widths[index]-seconds/840*100)<0.001));
      const expectedUnits=lang==='ar'?'دقيقة':'minutes';
      assert.ok((await timeline.locator('.restart-occupancy-total').innerText()).includes(expectedUnits));
      assert.ok((await timeline.locator('.fl-timeline-detail').innerText()).includes('7'));
      const values=await region.locator('.fl-operational-value[data-unknown="false"]').evaluateAll(nodes=>
        nodes.map(el=>[el.dir,el.textContent,getComputedStyle(el).fontSize]));
      assert.ok(values.every(([dir,text,size])=>dir==='ltr'&&!/[٠-٩۰-۹]/u.test(text)&&parseFloat(size)>=20));
      if(screenshots) await page.locator('.changeover-demo-panel').screenshot({path:path.join(screenshots,`overlap-${lang}-${width}.png`)});
      await page.goto(base+'/aps-changeover-demo?view=restart&case=lifecycle&lang='+lang);
      await page.getByText(labels.restartWalkthroughEvidenceNote,{exact:true}).waitFor();
      await menu.selectOption({label:labels.restartWalkthroughReady});
      await page.getByText(labels.restartWalkthroughReadyNote,{exact:true}).waitFor();
      assert.equal(await region.getByText(labels.restartReadyForReview,{exact:true}).count(),3);
      await menu.selectOption({label:labels.restartWalkthroughAdoption});
      await region.getByText('0.1250001',{exact:false}).waitFor();
      assert.equal(await region.getByText(labels.changeoverValueUnknown,{exact:true}).count(),2);
      await menu.selectOption({label:labels.restartWalkthroughCorrection});
      await page.getByText(labels.restartWalkthroughCorrectionNote,{exact:true}).waitFor();
      assert.equal(await region.getByText(labels.changeoverValueUnknown,{exact:true}).count(),3);
    }
    console.log('PASS isolated restart cases and lifecycle walkthrough in English desktop, Arabic RTL desktop/mobile, keyboard details, explicit zero and correction fallback.');
  } finally {
    await browser.close();
  }
  if(screenshots) console.log(screenshots);
  process.exit(0);
}

try {
  const page = await login(config.context.owner);
  await page.locator('.lean-overview').waitFor();
  if(await page.locator('html').getAttribute('lang')==='ar') await page.getByRole('button',{name:'English',exact:true}).click();
  let form = await openSettings(page,en);
  const defaultsResponse = await page.request.get(settingsUrl);
  assert.equal(defaultsResponse.status(),200);
  const defaults = await defaultsResponse.json();
  assert.equal(defaults.available,true);
  assert.equal(defaults.settings.planning_enabled,false);
  assert.equal(defaults.settings.automatic_opt_in,false);
  assert.equal(defaults.settings.revision,0);
  const evidence = await page.request.get(evidenceUrl);
  assert.equal(evidence.status(),200,await evidence.text());
  const evidenceBody = await evidence.json();
  assert.ok(evidenceBody.available===false || evidenceBody.pilotConfigured===false);
  assert.equal(await form.getByLabel(en.changeoverReviewDays).inputValue(),'90');
  const option = await form.getByLabel(en.changeoverPilotLine).locator('option',{hasText:'APS 1B Demo · Extrusion'}).getAttribute('value');
  await form.getByLabel(en.changeoverPilotLine).selectOption(option);
  assert.equal(await form.getByRole('button',{name:en.save}).isEnabled(),true);
  if(screenshots) await form.locator('..').screenshot({path:path.join(screenshots,'en-desktop.png')});

  const invalid = {revision:0,line:option,mode:'automatic',reviewDays:90};
  const post = (data,origin=base)=>page.request.post(settingsUrl,{data,headers:{origin}});
  assert.equal((await post(invalid)).status(),400);
  assert.equal((await post({...invalid,mode:'manual'},'http://localhost:29721')).status(),403);
  const stale = await post({...invalid,mode:'manual',revision:2});
  assert.equal(stale.status(),409);
  assert.equal((await stale.json()).error,'changeoverSettingsStale');
  const anonymous = await browser.newContext();
  assert.equal((await anonymous.request.get(settingsUrl)).status(),401);
  const viewer = await login(config.context.viewer);
  assert.equal((await viewer.request.get(settingsUrl)).status(),403);
  assert.equal((await viewer.request.get(evidenceUrl)).status(),403);
  assert.equal((await viewer.request.post(settingsUrl,{data:{...invalid,mode:'manual'},headers:{origin:base}})).status(),403);
  assert.deepEqual(await (await page.request.get(settingsUrl)).json(),defaults);
  console.log('PASS English keyboard, pilot fields, default off, anonymous/restricted access, invalid mode, origin and stale settings.');

  await page.getByRole('button',{name:'العربية',exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  if(await page.getByText(ar.changeoverPlanningCurrent,{exact:true}).isVisible()) form=page.locator('.lean-changeover-settings');
  else form=await openSettings(page,ar);
  await form.getByLabel(ar.changeoverReviewDays).waitFor();
  assert.equal(await page.locator('.lean-page').getAttribute('dir'),'rtl');
  const fit = await form.evaluate(element=>element.scrollWidth<=element.clientWidth+1);
  assert.ok(fit,'Pilot fields overflow on mobile');
  if(screenshots) await form.locator('..').screenshot({path:path.join(screenshots,'ar-mobile.png')});
  console.log('PASS Arabic RTL mobile form and field layout.');

  await page.setViewportSize({width:1440,height:900});
  for(const [view,selector] of [
    ['planning','[data-board-completeness=COMPLETE]'],
    ['lines','.ff2-card[data-line-id]'],
    ['quality','.quality-page'],
    ['warehouse','.warehouse-v1'],
  ]){
    await page.goto(base+'/?view='+view);
    await page.locator(selector).first().waitFor({state:'attached',timeout:30000});
  }
  for(const [endpoint,query] of [
    ['quality',{mode:'board',order:'PO-0001207'}],
    ['manufactured-output',{mode:'receiving'}],
  ]){
    const response=await page.request.get(base+'/api/'+endpoint+'?'+new URLSearchParams({factory:config.context.factory,...query}));
    assert.equal(response.status(),200);
    assert.ok((await response.json()).rows.length>0);
  }
  console.log('PASS existing Planning, Production, Quality and Warehouse browser and operational reads.');
  if(process.argv.includes('--learning-ui')) {
    let labels=ar;
    let setup;
    let item;
    for(const [locale,width] of [[ar,390],[ar,1440],[en,1440]]) {
      if(locale!==labels) await page.getByRole('button',{name:'English',exact:true}).click();
      labels=locale;
      await page.setViewportSize({width,height:900});
      await page.goto(base+'/?view=lean');
      await openSettings(page,labels);
      setup=page.locator('details').filter({has:page.locator('summary').getByText(labels.changeoverVerifyConfiguration,{exact:true})}).last();
      await setup.locator('summary').click();
      const select=setup.getByLabel(labels.productionOrder);
      const planned=select.locator('option').filter({hasText:'PO-0000493'});
      await planned.waitFor({state:'attached',timeout:15000});
      item=await planned.getAttribute('value');
      await select.selectOption(item);
      await setup.getByText(labels.changeoverNoRecipeForScope,{exact:true}).waitFor();
      assert.equal(await page.locator('.lean-page').getAttribute('dir'),locale===ar?'rtl':'ltr');
      assert.ok(await setup.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
      if(screenshots) await setup.screenshot({path:path.join(screenshots,`aps-setup-${locale===ar?'ar':'en'}-${width}.png`)});
    }
    const planUrl=base+'/api/aps-changeover/estimate?'+new URLSearchParams({factory:config.context.factory,item});
    const live=await page.request.get(planUrl);
    assert.equal(live.status(),200);
    const result=await live.json();
    assert.equal(result.available,true);
    assert.equal(result.advisory.state,'outsidePilot');
    assert.equal((await anonymous.request.get(planUrl)).status(),401);
    const configUrl=base+'/api/aps-changeover/configuration?'+new URLSearchParams({factory:config.context.factory,item});
    assert.equal((await viewer.request.get(configUrl)).status(),403);
    console.log(`PASS real installed Planning advisory browser request (${result.advisory.state}), department smoke, and authorized setup gate in English desktop and Arabic RTL desktop/mobile.`);
    const sampleRecipe=randomUUID();
    const reviewed=[];
    await page.route('**/api/aps-changeover/configuration?*',route=>{
      if(route.request().method()==='POST') {
        reviewed.push(route.request().postDataJSON());
        return route.fulfill({json:{revision:'2'}});
      }
      return route.fulfill({json:{available:true,configuration:{revision:'1',runs:[],recipes:[
        {id:sampleRecipe,version:1,created_at:'2026-11-01T09:00:00Z'},
      ],history:[],plan:{revision:1,line:option,start:'2026-11-28T09:00:00Z'}}}});
    });
    await page.route('**/api/aps-changeover/matrix?*',route=>route.fulfill({json:{available:true,more:false,scopeLimited:false,rows:[
      {id:randomUUID(),before_name:'Controlled 50 mm',before_name_ar:'عينة ٥٠ مم',after_name:'Controlled 75 mm',after_name_ar:'عينة ٧٥ مم',
        before_version:1,after_version:2,equipment_revision:'Controlled tooling',epoch:'Controlled fixture',
        advice:{time:{state:'active',value:'180',unit:'s',review_due:false},
          scrap:{state:'withheld',reason:'evidenceChanged'}}},
    ]}}));
    for(const [locale,width] of [[en,1440],[ar,1440],[ar,390]]) {
      if(locale!==labels) await page.getByRole('button',{name:'العربية',exact:true}).click();
      labels=locale;
      await page.setViewportSize({width,height:900});
      await page.goto(base+'/?view=lean');
      await openSettings(page,locale);
      const setupSummary=page.locator('summary').getByText(locale.changeoverVerifyConfiguration,{exact:true});
      await setupSummary.click();
      setup=setupSummary.locator('..');
      const select=setup.getByLabel(locale.productionOrder);
      await select.locator('option').nth(1).waitFor({state:'attached',timeout:15000});
      await select.selectOption(await select.locator('option').nth(1).getAttribute('value'));
      await setup.getByRole('combobox',{name:locale.changeoverVerifiedRecipeRevision,exact:true}).selectOption(sampleRecipe);
      await setup.getByLabel(locale.changeoverEquipmentRevision).fill('Controlled tooling');
      await setup.getByLabel(locale.changeoverConfigurationEpoch).fill('Controlled configuration');
      const save=setup.getByRole('button',{name:locale.changeoverApproveSetup,exact:true});
      assert.equal(await save.isEnabled(),false);
      await setup.getByLabel(locale.changeoverApprovalNote,{exact:true}).fill('Controlled physical configuration');
      await save.click();
      await setup.getByText(locale.changeoverConfigurationSaved,{exact:false}).waitFor({timeout:15000});
      const matrixSummary=page.locator('summary').getByText(locale.changeoverMatrix,{exact:true});
      await matrixSummary.click();
      await page.locator('.lean-changeover-matrix').getByText('180',{exact:false}).waitFor({timeout:15000});
      assert.ok(await setup.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
      assert.ok(await page.locator('.lean-changeover-matrix').evaluate(element=>element.scrollWidth<=element.clientWidth+1));
      if(screenshots) await setup.screenshot({path:path.join(screenshots,`aps-populated-setup-${locale===ar?'ar':'en'}-${width}.png`)});
    }
    assert.equal(reviewed.length,3);
    assert.ok(reviewed.every(payload=>payload.recipe===sampleRecipe&&payload.expected==='1'&&payload.planRevision===1));
    console.log('PASS controlled populated setup form and partial/stale matrix in English desktop and Arabic RTL desktop/mobile. No fixture browser writes reached the database.');
  }
  if(process.argv.includes('--live-scrap-read')) await checkLiveScrapReader(page);
  if(process.argv.includes('--scrap-ui')) await checkScrapReview(page);
  if(process.argv.includes('--governance-ui')) await checkGovernancePrecision(page,viewer,defaults,option);
  if(process.argv.includes('--live-qualification'))
    await withQualificationBrowserFixture(config,option,fixture=>checkGovernancePrecision(page,viewer,defaults,option,fixture));
  if(screenshots) console.log(screenshots);
} finally {
  await browser.close();
}
