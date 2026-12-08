import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';

const [runtime,directory,foreign]=process.argv.slice(2);
const corrected=process.argv.includes('--native-coverage');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const cfg=read(runtime);
assert.equal(cfg.root,'D:/FactoryLean/Preview/review-20261108');
assert.equal(cfg.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.match(foreign,/^[a-f0-9-]{36}$/);
assert.notEqual(foreign,cfg.context.factory);
const accounts=read(path.join(cfg.root,'local-credentials.json')).accounts;
const require=createRequire(import.meta.url);
const {chromium,request}=require(process.env.PLAYWRIGHT_MODULE_PATH||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const base='http://127.0.0.1:29721';
const analysisApi=factory=>`${base}/api/demand-history?descriptive=1&factory=${factory}`;
const api=analysisApi(cfg.context.factory);
const coverageApi=factory=>`${base}/api/demand-history?factory=${factory}&coverage=1`;
const pipe='c785063a-2e2c-4eba-a081-53beb4921d3c';
const incomplete='bc30c4b6-84d1-407d-a68e-a4138f186740';
const collecting='38457e55-9c0d-4380-bb58-9b2a12e86d19';
const deepLink=product=>`${base}/?view=sales&history=1&demandAnalysis=1&demandProduct=${product}`;

async function login(client,id){
  const account=accounts.find(item=>item.id===id);
  assert.ok(account);
  const response=await client.post(base+'/api/auth',{headers:{origin:base},
    data:{email:account.email,password:account.password}});
  assert.equal(response.status(),200);
}

const client=await request.newContext();
let committed;
try{
  assert.equal((await client.get(api)).status(),401);
  if(corrected)assert.equal((await client.get(coverageApi(cfg.context.factory))).status(),401);
  await login(client,cfg.context.viewer);
  assert.equal((await client.get(api)).status(),403);
  if(corrected)assert.equal((await client.get(coverageApi(cfg.context.factory))).status(),403);
  await login(client,cfg.context.owner);
  assert.equal((await client.get(analysisApi(foreign))).status(),403);
  if(corrected)assert.equal((await client.get(coverageApi(foreign))).status(),403);
  const response=await client.get(`${api}&product=${pipe}`);
  assert.equal(response.status(),200);
  assert.equal(response.headers()['cache-control'],'private, no-store');
  committed=await response.json();
  assert.equal(committed.state,'insufficient');
  assert.equal(committed.analysis.evidence,'native');
  assert.equal(committed.analysis.buckets[0].observed,'90');
  assert.equal(committed.analysis.metrics.average,null);
  assert.equal(committed.analysis.coverage.verified,0);
  if(corrected){
    assert.equal(committed.analysis.basis,'registered_then_confirmed');
    assert.equal(committed.analysis.sourceState,null);
    assert.ok(committed.analysis.revisions.net.some(([week,amount])=>week==='2026-11-23'&&amount==='90'));
    assert.ok(committed.analysis.delivery.dated.length);
    const source=await client.get(coverageApi(cfg.context.factory));
    assert.equal(source.status(),200);
    assert.equal((await source.json()).revision,'0');
  }else assert.equal(committed.analysis.coverage.closed,1);
  assert.match(committed.source_digest,/^[a-f0-9]{64}$/);
  assert.ok(committed.last_successful_at);
  const unresolved=await (await client.get(`${api}&product=${incomplete}`)).json();
  assert.equal(unresolved.state,corrected?'insufficient':'incomplete');
  assert.ok(corrected?unresolved.analysis.delivery.undatedCount>0:unresolved.analysis.undated>0);
  assert.equal(unresolved.analysis.metrics.average,null);
  const empty=await (await client.get(`${api}&product=${collecting}`)).json();
  assert.equal(empty.state,'collecting');
  if(corrected)assert.equal(empty.analysis?.state??'collecting','collecting');
  else assert.equal(empty.analysis,null);
  console.log('PASS live HTTP: native result, unresolved evidence, collecting state and backend permission isolation.');
}finally{await client.dispose();}

fs.mkdirSync(directory,{recursive:true});
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  for(const [lang,width] of [['en',1440],['ar',1440],['en',850],['ar',390]]){
    const labels=read(path.join(cfg.repo,'src','locales',`${lang}.json`));
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
    try{
      await login(context.request,cfg.context.owner);
      await context.addInitScript(value=>localStorage.setItem('factory-language',value),lang);
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      const panel=page.locator('.demand-analysis');
      const status=panel.locator('.demand-status');
      const review=async(product,state)=>{
        await page.goto(deepLink(product));
        await status.getByText(labels[`demandState_${state}`],{exact:true}).waitFor();
        assert.equal(await panel.getByLabel(labels.product,{exact:true}).inputValue(),product);
        assert.equal(await panel.evaluate(el=>getComputedStyle(el).direction),lang==='ar'?'rtl':'ltr');
        assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Demand analysis panel overflows');
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Page overflows');
      };
      const capture=kind=>page.locator('.demand-history').screenshot({path:path.join(directory,`${kind}-${lang}-${width}.png`),
        style:'nextjs-portal,.language-control{visibility:hidden!important}'});
      await review(pipe,'insufficient');
      await panel.getByText(corrected?labels.demandNativeCoverageNeeded:labels.demandNativeContinues,{exact:true}).waitFor();
      const chart=panel.locator('.demand-chart');
      const totals=chart.locator('[data-demand-total]');
      assert.equal(await totals.innerText(),corrected?'95':'90');
      assert.equal(await chart.locator('.demand-axis > div > bdi').count(),5);
      assert.ok(await chart.locator('bdi').evaluateAll(values=>values.every(value=>!/[٠-٩۰-۹]/u.test(value.textContent))));
      assert.ok(await chart.locator('.demand-plot-bar').evaluateAll(bars=>bars.every(bar=>bar.getBoundingClientRect().width<=39)));
      assert.equal(await panel.locator('.demand-technical').getAttribute('open'),null);
      await panel.getByText(labels.demandAnalysisDetails,{exact:true}).press('Enter');
      const disclosure=panel.getByText(labels.demandWeeklyValues,{exact:true});
      await disclosure.press('Enter');
      const values=panel.locator('.demand-technical details[open]');
      await values.getByText('90',{exact:true}).waitFor();
      await disclosure.press('Enter');
      const persisted=page.waitForResponse(res=>{
        const url=new URL(res.url());
        return url.pathname==='/api/demand-history'&&url.searchParams.get('descriptive')==='1'&&
          url.searchParams.get('product')===pipe&&res.status()===200;
      });
      await page.reload();
      const reread=await (await persisted).json();
      assert.equal(reread.revision,committed.revision);
      assert.equal(reread.source_digest,committed.source_digest);
      assert.deepEqual(reread.analysis,committed.analysis);
      await status.getByText(labels.demandState_insufficient,{exact:true}).waitFor();
      if(corrected){
        await panel.getByText(labels.demandRegistrationBasis,{exact:true}).waitFor();
        assert.equal(await panel.locator('.demand-technical').getAttribute('open'),null);
      }
      await capture('native-insufficient');
      await review(incomplete,corrected?'insufficient':'incomplete');
      if(corrected){
        await panel.getByText(labels.demandUndatedDeliveryNotice,{exact:false}).waitFor();
        await panel.getByText(labels.demandDeliveryRequirements,{exact:true}).press('Enter');
        await panel.getByText(labels.demandUndatedDelivery,{exact:false}).waitFor();
      }else await panel.getByText(labels.demandUnassignedEvidence,{exact:false}).waitFor();
      await capture(corrected?'undated-delivery':'unresolved');
      await review(collecting,'collecting');
      if(!corrected)await panel.getByText(labels.demandHint_collecting,{exact:true}).waitFor();
      await page.getByRole('button',{name:labels.historyReturnToRecords,exact:true}).press('Enter');
      await panel.waitFor({state:'detached'});
      await page.locator('.demand-history .history-filters').waitFor();
      await page.locator('.demand-history').getByText(labels.historyConfirmedOnly,{exact:true}).waitFor();
      await page.goto(base+'/?view=sales');
      const firstAction=page.getByRole('button',{name:labels.salesCreate,exact:true});
      await firstAction.waitFor();
      assert.ok((await firstAction.boundingBox()).y<360,'New order is below the first screen');
      assert.equal(await page.locator('.demand-history').getAttribute('open'),null);
      if(lang==='en'&&width===1440)await page.locator('main.main-content').screenshot({
        path:path.join(directory,'after-sales.png'),style:'nextjs-portal{display:none!important}.fulfillment-orders{max-height:490px;overflow:hidden}'});
      await page.getByText(labels.historyTitle,{exact:true}).first().click();
      await page.getByRole('button',{name:labels.historyImport,exact:true}).click();
      await page.getByText(labels.historyImportOptional,{exact:true}).waitFor();
      await page.locator('.history-wizard').waitFor();
      await capture('import-optional');
      if(lang==='en'&&width===1440){
        const wizard=page.locator('.history-wizard');
        await wizard.getByRole('button',{name:labels.historyTrySample,exact:true}).click();
        await wizard.getByText(labels.historySynthetic,{exact:true}).waitFor();
        await wizard.getByRole('button',{name:labels.next,exact:true}).click();
        await wizard.getByLabel(labels.historyConfirmMappings,{exact:true}).check();
        await wizard.getByRole('button',{name:labels.next,exact:true}).click();
        await wizard.getByRole('button',{name:labels.historyValidate,exact:true}).click();
        await wizard.getByText(labels.historySyntheticSave,{exact:true}).waitFor();
        assert.equal(await wizard.getByRole('button',{name:labels.historyStage,exact:true}).isDisabled(),true);
        await capture('import-sample-review');
      }
      assert.deepEqual(errors,[]);
      console.log(`PASS actual browser ${lang} ${width}px: native, insufficient and unresolved evidence, collection, reload and Sales navigation.`);
    }finally{await context.close();}
  }
}finally{await browser.close();}
