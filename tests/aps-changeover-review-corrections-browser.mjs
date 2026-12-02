// Read-only checks of the canonical preview and isolated component examples.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {formatChangeoverDuration} from '../src/utils/production-flow.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\ufeff/,''));
const runtime=read(root+'/runtime.json');
assert.equal(runtime.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(runtime.applicationPort,29721);
assert.equal(path.resolve(runtime.app).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const owner=read(root+'/local-credentials.json').accounts.find(account=>account.id===runtime.context.owner);
const en=read(path.join(import.meta.dirname,'../src/locales/en.json'));
const ar=read(path.join(import.meta.dirname,'../src/locales/ar.json'));
const base='http://127.0.0.1:29721';
const browser=await createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE_PATH||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright').chromium
  .launch({channel:'msedge',headless:true});
const screenshots=process.argv.includes('--screenshots')?fs.mkdtempSync(path.join(os.tmpdir(),'aps-review-corrections-')):null;
const layouts=[['en',1440,en],['ar',1440,ar],['ar',390,ar]];
const checkpoint=process.argv.includes('--checkpoint');
for(const [seconds,expected] of [[45,'45 s'],[180,'3 min'],[250,'4 min 10 s'],[3600,'1 h'],[5400,'1 h 30 min'],
  ['60.000000000000000001','1 min 0.000000000000000001 s'],[0,'0 s'],[null,null],['',null]])
  assert.equal(formatChangeoverDuration(seconds),expected);
assert.equal(formatChangeoverDuration('250.5','ar'),'\u20664 \u2067د\u2069 10.5 \u2067ث\u2069\u2069');
const noOverflow=locator=>locator.evaluate(element=>element.scrollWidth<=element.clientWidth+1);
async function shot(locator,name) {
  if(screenshots) await locator.screenshot({path:path.join(screenshots,name+'.png')});
}
async function open(page,label) {
  const summary=page.getByText(label,{exact:true}).and(page.locator('summary'));
  if(await summary.evaluate(element=>!element.parentElement.open)) await summary.click();
  return summary.locator('..');
}
try {
  const context=await browser.newContext({viewport:{width:1440,height:900}});
  await context.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(25000);
  await page.goto(base+'/?view=lean');
  await page.locator('input[name=email]').fill(owner.email);
  await page.locator('input[name=password]').fill(owner.password);
  await page.locator('form button.primary').click();
  await page.locator('.app-shell').waitFor();

  for(const [lang,width,t] of checkpoint?layouts.slice(0,1):layouts) {
    await page.setViewportSize({width,height:900});
    if(lang==='ar'&&await page.getByRole('button',{name:'العربية',exact:true}).isVisible())
      await page.getByRole('button',{name:'العربية',exact:true}).click();
    if(!await page.getByText(t.changeoverStandards,{exact:true}).isVisible())
      await page.getByRole('button',{name:t.leanLibraries,exact:true}).click();
    await open(page,t.changeoverStandards);
    const setup=await open(page,t.changeoverVerifyConfiguration);
    const orders=setup.getByRole('combobox',{name:t.productionOrder,exact:true});
    await orders.selectOption({label:'PO-0001205'});
    const pinned=setup.locator('[data-changeover-pinned-recipe]');
    await pinned.waitFor();
    assert.ok(['1','١'].includes((await pinned.locator('bdi').textContent()).trim()));
    assert.ok((await pinned.textContent()).includes(t.changeoverRecipePinned));
    if(checkpoint) continue;
    const note=setup.getByRole('textbox',{name:t.changeoverApprovalNote,exact:true});
    assert.equal(await note.inputValue(),'');
    assert.equal(await setup.getByRole('button',{name:t.changeoverApproveSetup,exact:true}).isEnabled(),false);
    const tooling=setup.getByRole('textbox',{name:t.changeoverEquipmentRevision,exact:true});
    assert.equal(await tooling.inputValue(),'');
    await tooling.fill('Tool reference example');
    await setup.getByText(t.changeoverSetupEntered,{exact:true}).waitFor();
    await tooling.clear();
    assert.ok(await noOverflow(setup));
    assert.equal(await page.locator('.lean-page').getAttribute('dir'),lang==='ar'?'rtl':'ltr');
    await shot(setup,`setup-${lang}-${width}`);
  }
  const settingsResponse=await page.request.get(base+'/api/aps-changeover?'+new URLSearchParams({factory:runtime.context.factory}));
  assert.ok(settingsResponse.ok());
  const {settings}=await settingsResponse.json();
  assert.equal(settings.planning_enabled,false);
  assert.equal(settings.automatic_opt_in,false);
  const matrixLabels=checkpoint?en:ar;
  const realMatrix=await open(page,matrixLabels.changeoverMatrix);
  const matrixResponse=await page.request.get(base+'/api/aps-changeover/matrix?'+new URLSearchParams({factory:runtime.context.factory,page:'0'}));
  assert.ok(matrixResponse.ok());
  const liveMatrix=await matrixResponse.json();
  assert.equal(liveMatrix.available,true);
  if(liveMatrix.rows.length){
    await realMatrix.locator('.lean-changeover-matrix li').first().waitFor();
    assert.equal(await realMatrix.locator('.lean-changeover-matrix li').count(),liveMatrix.rows.length);
  }else{
    const emptyLabel=settings.line_id?matrixLabels.changeoverMatrixNoDirections:matrixLabels.changeoverMatrixNoPilot;
    await realMatrix.getByText(emptyLabel,{exact:true}).waitFor();
    assert.equal(await realMatrix.getByRole('link',{name:matrixLabels.changeoverOpenDemo}).count(),1);
  }

  if(!checkpoint) {

  // Exercise exact-scope history and a sole unverified candidate without recording either in the factory.
  const setup=await open(page,ar.changeoverVerifyConfiguration);
  const orders=setup.getByRole('combobox',{name:ar.productionOrder,exact:true});
  const item=await orders.inputValue();
  const historic=await orders.locator('option').filter({hasText:'PO-0000493'}).getAttribute('value');
  const configUrl=query=>base+'/api/aps-changeover/configuration?'+new URLSearchParams({factory:runtime.context.factory,item:query});
  const live=(await (await page.request.get(configUrl(item))).json()).configuration;
  const other=(await (await page.request.get(configUrl(historic))).json()).configuration;
  assert.ok(live.pinnedRecipeId);
  await page.route('**/api/aps-changeover/configuration?*',route=>{
    const matched=new URL(route.request().url()).searchParams.get('item')===item;
    return route.fulfill({json:{available:true,configuration:matched?{...live,revision:'1',history:[{
      revision:'1',plan_revision:live.plan.revision,run_id:null,recipe_id:live.pinnedRecipeId,
      equipment_revision:'TEST-TOOL',epoch:'TEST-PROCESS',marked_at:live.plan.start,reason:'Read-only UI fixture',
    }]}:{...other,recipes:live.recipes,pinnedRecipeId:null}}});
  });
  await orders.selectOption({label:'PO-0000493'});
  const sole=setup.getByRole('combobox',{name:ar.changeoverVerifiedRecipeRevision,exact:true});
  await sole.waitFor();
  assert.equal(await sole.inputValue(),'');
  await orders.selectOption({label:'PO-0001205'});
  const tooling=setup.getByRole('textbox',{name:ar.changeoverEquipmentRevision,exact:true});
  await setup.getByText(ar.changeoverSetupVerified,{exact:true}).first().waitFor();
  assert.equal(await tooling.inputValue(),'TEST-TOOL');
  await setup.getByRole('combobox',{name:ar.changeoverConfigurationTarget,exact:true}).selectOption(live.runs[0].id);
  assert.equal(await tooling.inputValue(),'');
  await page.unroute('**/api/aps-changeover/configuration?*');
  }

  // Leave the regular application's historical time validation in place.
  await page.goto(base+'/?view=planning');
  if(!checkpoint) await page.getByRole('button',{name:'English',exact:true}).click();
  await page.setViewportSize({width:1440,height:900});
  const scheduled=page.locator('tr[data-item-id]').filter({hasText:'PO-0000493'}).getByRole('button',{name:/PO-0000493/});
  await scheduled.press('Enter');
  const drawer=page.getByRole('dialog');
  await drawer.locator('.planning-saved-interval').getByText(/14:45|2:45/).waitFor();
  await drawer.getByText(en.planningInvalidStart,{exact:true}).waitFor();
  const liveAdvice=drawer.locator('.changeover-advice:not(.restart-planning-advice)');
  await liveAdvice.getByText(en.changeoverAdvisoryDisabled,{exact:true}).waitFor();
  assert.ok(await liveAdvice.getByText(en.changeoverBasicInUse,{exact:true}).isVisible());
  assert.equal(await drawer.getByRole('combobox',{name:en.changeoverDemoCase,exact:true}).count(),0);
  await liveAdvice.locator('.changeover-basic-amount').getByText('5 min',{exact:true}).waitFor();
  assert.equal(await liveAdvice.locator('details').evaluate(element=>element.open),false);
  await liveAdvice.getByText(en.changeoverAdvisoryDetails,{exact:true}).click();
  await drawer.locator('.changeover-advice-body').getByText(en.changeoverOutsidePilot,{exact:true}).waitFor();

  const demonstration=await context.newPage();
  demonstration.setDefaultTimeout(25000);
  const apiCalls=[];
  demonstration.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url());});
  for(const [lang,width,t] of layouts) {
    await demonstration.setViewportSize({width,height:900});
    await demonstration.goto(base+`/aps-changeover-demo?view=matrix&lang=${lang}`);
    await demonstration.getByRole('heading',{name:t.changeoverMatrix}).waitFor();
    assert.equal(await demonstration.locator('.changeover-demo').getAttribute('dir'),lang==='ar'?'rtl':'ltr');
    const matrix=demonstration.locator('.lean-changeover-matrix');
    assert.equal(await matrix.locator('li').count(),6);
    assert.ok(await matrix.getByText(t.changeoverAwaitingQualification,{exact:true}).count()>0);
    assert.equal(await matrix.getByText(t.changeoverAdvisoryInvalidated,{exact:true}).count(),1);
    assert.ok(await matrix.getByText(formatChangeoverDuration(0,lang),{exact:true}).isVisible());
    assert.ok(await matrix.getByText(formatChangeoverDuration(180,lang),{exact:true}).isVisible());
    await matrix.getByText(t.changeoverTransitionDetails,{exact:true}).first().click();
    assert.ok(await matrix.getByText(/DEMO-TOOL-A/).first().isVisible());
    assert.ok(await noOverflow(matrix));
    await shot(demonstration.locator('.changeover-demo'),`matrix-${lang}-${width}`);

    await demonstration.getByRole('link',{name:t.changeoverDemoPlanning,exact:true}).click();
    const scenario=demonstration.getByRole('combobox',{name:t.changeoverDemoCase});
    const advisor=demonstration.locator('.changeover-advice');
    await advisor.getByText('0.75 '+t.lossKg,{exact:true}).waitFor();
    assert.ok(await advisor.getByText(t.changeoverBothMetrics,{exact:true}).isVisible());
    assert.ok(await advisor.getByText(t.changeoverSourceEngineering,{exact:true}).isVisible());
    await scenario.selectOption({label:t.changeoverDemoTimeOnly});
    assert.equal(await advisor.locator('details').evaluate(element=>element.open),false);
    assert.ok(await advisor.getByText(formatChangeoverDuration(240,lang),{exact:true}).isVisible());
    assert.ok(await advisor.getByText(t.changeoverSourceLearned,{exact:true}).isVisible());
    assert.ok(await advisor.getByText(t.changeoverValueUnknown,{exact:true}).isVisible());
    assert.equal(await advisor.locator('.changeover-basic-amount').count(),0);
    assert.ok(await noOverflow(advisor));
    await shot(demonstration.locator('.changeover-demo'),`planning-${lang}-${width}`);
    await scenario.selectOption({label:t.changeoverDemoMissing});
    assert.ok(await advisor.getByText(t.changeoverBasicInUse,{exact:true}).isVisible());
    assert.equal(await advisor.locator('.changeover-basic-amount').count(),0);
  }
  assert.deepEqual(apiCalls,[]);
  console.log('PASS live pinned setup, authoritative matrix, historical Planning guard and known Basic allowance. PASS isolated matrix/advisory on EN desktop and AR RTL desktop/mobile, with zero API calls.');
  if(screenshots) console.log(screenshots);
} finally {
  await browser.close();
}
