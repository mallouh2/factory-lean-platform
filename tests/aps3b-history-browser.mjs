import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {historyFields,parseHistoryFile} from '../src/services/aps3b-import.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const cfg=read(process.argv[2]);
assert.equal(cfg.root,root);
assert.equal(cfg.applicationPort,29721);
assert.equal(cfg.backendPort,29720);
assert.equal(cfg.databasePort,29719);
assert.equal(cfg.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
const accounts=read(path.join(root,'local-credentials.json')).accounts;
const base='http://127.0.0.1:29721';
const url=`${base}/api/demand-history?factory=${cfg.context.factory}`;
const analysis='&analysis=1&product=c785063a-2e2c-4eba-a081-53beb4921d3c';
const screenshotDir=process.argv[3]?.startsWith('--')?null:process.argv[3];
const installed=process.argv.includes('--installed');
const flagValue=key=>process.argv.includes(key)?process.argv[process.argv.indexOf(key)+1]:null;
const foreignFactory=flagValue('--foreign')??'00000000-0000-4000-8000-000000000000';
assert.match(foreignFactory,/^[a-f\d-]{36}$/i);
assert.notEqual(foreignFactory,cfg.context.factory);
const proofPath=flagValue('--rollback-evidence');
const visualEvidence=installed&&proofPath?read(proofPath):null;
if(screenshotDir)fs.mkdirSync(screenshotDir,{recursive:true});
const require=createRequire(import.meta.url);
const {chromium,request}=require(process.env.PLAYWRIGHT_MODULE_PATH||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const login=async(client,id)=>{
  const account=accounts.find(a=>a.id===id);
  assert.ok(account);
  assert.equal((await client.post(base+'/api/auth',{headers:{origin:base},data:{email:account.email,password:account.password}})).status(),200);
};
const client=await request.newContext();
let sample,excelSample,liveHistory;
try{
  assert.equal((await client.get(url)).status(),401);
  assert.equal((await client.get(url+analysis)).status(),401);
  await login(client,cfg.context.viewer);
  assert.equal((await client.get(url)).status(),403);
  assert.equal((await client.get(url+analysis)).status(),403);
  await login(client,cfg.context.owner);
  assert.equal((await client.get(base+'/api/demand-history?factory='+foreignFactory)).status(),403);
  assert.equal((await client.get(base+'/api/demand-history?factory='+foreignFactory+analysis)).status(),403);
  const live=await client.get(url);
  assert.equal(live.status(),200,await live.text());
  assert.equal(live.headers()['cache-control'],'private, no-store');
  const body=await live.json();
  assert.equal(body.installed,installed);
  liveHistory=body;
  const line=body.native.filter(x=>x.code==='APS1B-PIPE');
  assert.equal(line.length,3);
  assert.equal(new Set(line.map(x=>x.booked)).size,1);
  assert.equal(line.reduce((sum,x)=>sum+Number(x.demand),0),90);
  assert.ok(body.native.some(x=>/^CUT-/u.test(x.code)&&x.original===null&&x.demand===null));
  assert.equal(body.imported.length,0);
  if(installed){
    const analytical=await client.get(url+analysis);
    assert.equal(analytical.status(),200,await analytical.text());
    const evidence=await analytical.json();
    assert.equal(evidence.status,'complete');
    assert.equal(evidence.expected,3);
    assert.equal(evidence.snapshot.zone,'Asia/Qatar');
    assert.deepEqual(evidence.native.map(row=>row.id).sort(),line.map(row=>row.id).sort());
    assert.deepEqual(evidence.imported,[]);
    assert.match(evidence.revision,/^[a-f0-9]{64}$/);
    assert.equal((await (await client.get(url+analysis+'&source=imported')).json()).expected,0);
    assert.equal((await client.get(url+analysis+'&to=2026-02-30')).status(),400);
    console.log('PASS authorized analytical endpoint and permission isolation against the canonical adapter.');
  }
  const before=await client.get(url+'&origin=2026-11-25T00:00:00.000Z');
  const earlier=await before.json();
  assert.equal(earlier.native.filter(x=>x.product==='c785063a-2e2c-4eba-a081-53beb4921d3c').length,0);
  assert.equal(earlier.products.length,0);
  const csv=await client.get(url+'&template=csv&sample=1');
  assert.equal(csv.status(),200);
  sample=await csv.body();
  const excel=await client.get(url+'&template=xlsx');
  assert.equal(excel.status(),200);
  const workbook=await excel.body();
  assert.equal((await parseHistoryFile('template.xlsx',workbook)).sheets[0].headers.includes('record_id'),true);
  const excelSampleResponse=await client.get(url+'&template=xlsx&sample=1');
  assert.equal(excelSampleResponse.status(),200);
  excelSample=await excelSampleResponse.body();
  assert.equal((await parseHistoryFile('synthetic.xlsx',excelSample)).sample,true);
  if(installed){
    const setup={sheet:'CSV',grain:'week',source:'worksheet-review',start:'2025-11-03',end:'2026-11-29',aliases:{},
      mapping:Object.fromEntries(historyFields.map((key,i)=>[key,i]))};
    const multipart={factory:cfg.context.factory,file:{name:'demand-history-synthetic.csv',mimeType:'text/csv',buffer:sample},
      setup:JSON.stringify(setup),action:'preview'};
    const preview=await client.post(url,{headers:{origin:base},multipart});
    assert.equal(preview.status(),200,await preview.text());
    const data=await preview.json();
    assert.equal(data.sample,true);
    const stage=await client.post(url,{headers:{origin:base},multipart:{...multipart,action:'stage',token:data.token,attested:'yes'}});
    assert.equal(stage.status(),400);
    assert.equal((await stage.json()).error,'historySynthetic');
    const excelPreview=await client.post(url,{headers:{origin:base},multipart:{...multipart,
      file:{name:'demand-history-synthetic.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:excelSample},
      setup:JSON.stringify({...setup,sheet:'Demand'})}});
    assert.equal(excelPreview.status(),200,await excelPreview.text());
    assert.deepEqual((await excelPreview.json()).counts,data.counts);
    await login(client,cfg.context.viewer);
    const denied=await client.post(url,{headers:{origin:base},data:{factory:cfg.context.factory,
      batch:'00000000-0000-4000-8000-000000000001',token:'0'.repeat(64),reason:'Fixture permission check',decision:'approved'}});
    assert.equal(denied.status(),403);
    await login(client,cfg.context.owner);
    assert.equal((await (await client.get(url)).json()).batches.length,0);
    console.log('PASS normal application refuses synthetic stage and unauthorized decision. The installed import ledger remains empty.');
  }
  if(screenshotDir){
    const csvTemplate=await client.get(url+'&template=csv');
    assert.equal(csvTemplate.status(),200);
    fs.writeFileSync(path.join(screenshotDir,'demand-history-template.csv'),await csvTemplate.body());
    fs.writeFileSync(path.join(screenshotDir,'demand-history-template.xlsx'),workbook);
    fs.writeFileSync(path.join(screenshotDir,'demand-history-synthetic.csv'),sample);
    fs.writeFileSync(path.join(screenshotDir,'demand-history-synthetic.xlsx'),excelSample);
  }
  assert.equal((await client.post(url,{headers:{origin:'https://example.com'},data:{}})).status(),403);
  console.log('PASS canonical native demand, as-of boundary, authenticated access, foreign scope, CSV and Excel templates.');
}finally{await client.dispose();}

const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  for(const [lang,width] of [['en',1440],['ar',1440],['ar',390]]){
    const labels=read(path.join(cfg.repo,'src','locales',lang+'.json'));
    const context=await browser.newContext({viewport:{width,height:885},reducedMotion:'reduce'});
    try{
      await login(context.request,cfg.context.owner);
      await context.addInitScript(value=>localStorage.setItem('factory-language',value),lang);
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.goto(base+'/?view=sales&history=1');
      const panel=page.locator('.demand-history');
      await panel.getByText(installed?labels.historyConfirmedOnly:labels.historyMigrationRequired,{exact:true}).waitFor();
      assert.equal(await panel.evaluate(el=>getComputedStyle(el).direction),lang==='ar'?'rtl':'ltr');
      assert.ok(await panel.locator('.fl-operational-value').evaluateAll(values=>
        values.every(value=>value.dir==='ltr'&&!/[٠-٩۰-۹]/u.test(value.textContent))));
      await panel.getByText('APS1B-PIPE',{exact:true}).first().waitFor();
      const capture=kind=>screenshotDir&&panel.screenshot({
        path:path.join(screenshotDir,`integrated-${kind}-${lang}-${width}.png`),
        style:'nextjs-portal,.language-control{visibility:hidden!important}',
      });
      const checkOverflow=async()=>{
        assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'History panel overflow');
        assert.ok(await panel.locator('.history-table').evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth+2)),
          'A history table overflowed its container');
        assert.deepEqual(errors,[]);
      };
      await checkOverflow();
      await capture('history');
      if(lang==='en'){
        const requestBrowse=async params=>{
          const response=await context.request.get(url+'&'+new URLSearchParams({page:'1',...params}));
          assert.equal(response.status(),200,await response.text());
          return response.json();
        };
        const fixture=liveHistory.native.find(row=>row.code==='APS1B-PIPE');
        const search=fixture.order.slice(2).toLowerCase();
        const product=fixture.product;
        const date=fixture.booked;
        const scoped=await requestBrowse({search:' '+search+' ',product,from:date,to:date});
        assert.ok(scoped.native.length>0);
        assert.equal(scoped.native.length,scoped.nativeSummary.total);
        assert.ok(scoped.native.every(row=>row.order.toLowerCase().includes(search)&&row.product===product&&row.booked===date));
        const secondPage=await requestBrowse({search,product,from:date,to:date,page:'2'});
        assert.equal(secondPage.native.length,0);
        assert.equal(secondPage.nativeSummary.total,scoped.nativeSummary.total);
        const unresolved=await requestBrowse({unresolved:'1'});
        assert.ok(unresolved.native.some(row=>row.original===null));
        assert.equal(unresolved.nativeSummary.total,unresolved.nativeSummary.unresolved);
        const paused=page.waitForResponse(response=>response.url().includes('search='+search));
        await panel.getByLabel(labels.historySearchOrder).fill(search);
        await paused;
        await panel.getByRole('button',{name:fixture.order,exact:true}).first().waitFor();
        await panel.getByLabel(labels.historySearchOrder).fill('no matching reference');
        await panel.getByText(labels.historyNoRecords,{exact:true}).waitFor();
        await panel.getByLabel(labels.historySearchOrder).clear();
        await panel.getByLabel(labels.product,{exact:true}).selectOption(product);
        await panel.getByLabel(labels.historyFrom,{exact:true}).fill(date);
        await panel.getByLabel(labels.historyTo,{exact:true}).fill(date);
        await panel.getByRole('button',{name:fixture.order,exact:true}).first().waitFor();
        await panel.getByLabel(labels.product,{exact:true}).selectOption('');
        await panel.getByLabel(labels.historyFrom,{exact:true}).clear();
        await panel.getByLabel(labels.historyTo,{exact:true}).clear();
        console.log('PASS canonical native product, date and substring filters, unresolved records and page offset.');
      }
      await panel.getByRole('button',{name:labels.historyImport,exact:true}).press('Enter');
      const wizard=panel.locator('.history-wizard');
      const input=wizard.locator('input[type=file]');
      if(lang==='en'){
        for(const [name,buffer] of [['history-review.xlsx',excelSample],['history-review.csv',sample]]){
          const inspection=page.waitForResponse(response=>response.url().includes('/api/demand-history')&&response.request().method()==='POST');
          await input.setInputFiles({name,mimeType:name.endsWith('.xlsx')?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv',buffer});
          const inspected=await inspection;
          assert.equal(inspected.status(),200,await inspected.text());
          const sheet=(await inspected.json()).sheets[0];
          assert.equal(sheet.mapping.product,1);
          assert.equal(sheet.first,'2025-11-03');
          assert.ok(sheet.matches.some(match=>match.code==='APS1B-PIPE'&&match.product));
          await wizard.getByText(labels.historySuggestedDates,{exact:false}).waitFor();
          assert.equal(await wizard.getByLabel(labels.historyStart,{exact:true}).inputValue(),'');
          assert.equal(await wizard.getByRole('button',{name:labels.next,exact:true}).isDisabled(),true);
        }
      }
      await wizard.getByRole('button',{name:labels.historyTrySample}).click();
      await wizard.getByText('factory-lean-synthetic-demand.csv',{exact:true}).waitFor();
      assert.equal(await wizard.getByLabel(labels.historyStart,{exact:true}).inputValue(),'2025-11-03');
      assert.equal(await wizard.getByLabel(labels.historyEnd,{exact:true}).inputValue(),'2026-11-29');
      assert.equal(await wizard.getByLabel(labels.historyConfirmCoverage).isChecked(),true);
      const next=()=>wizard.getByRole('button',{name:labels.next,exact:true});
      await next().press('Enter');
      assert.equal(await next().isDisabled(),true);
      await wizard.getByText(labels.historyColumnMapping,{exact:true}).press('Enter');
      const revision=wizard.locator('.history-column-mapping[open] select').nth(historyFields.indexOf('revision'));
      assert.equal(await revision.inputValue(),String(historyFields.indexOf('revision')));
      await wizard.getByText(labels.historyColumnMapping,{exact:true}).press('Enter');
      await wizard.getByLabel(labels.historyConfirmMappings).check();
      await next().press('Enter');
      const validate=()=>wizard.getByRole('button',{name:labels.historyValidate}).press('Enter');
      await validate();
      const tile=key=>wizard.locator(`.history-categories [data-state="${key}"]`);
      const count=key=>tile(key).locator('bdi').textContent();
      await tile('accepted').waitFor();
      const counts=await Promise.all(['accepted','mapping','rejected','duplicate'].map(count));
      assert.deepEqual(counts,['4','1','2','1']);
      assert.equal(counts.reduce((sum,value)=>sum+Number(value),0),8);
      assert.equal(await wizard.locator('.history-validation-bar span').count(),4);
      assert.equal(await wizard.locator('.history-step-content').evaluate(el=>getComputedStyle(el).animationName),'none');
      await wizard.getByText(labels.historyNativeOverlap,{exact:true}).waitFor();
      await wizard.getByText(labels.historyQuantityInvalid,{exact:true}).waitFor();
      await wizard.getByText(labels.historySyntheticSave,{exact:true}).waitFor();
      assert.equal(await wizard.getByRole('button',{name:labels.historyStage,exact:true}).isDisabled(),true);
      await checkOverflow();
      await capture('validation');
      await tile('accepted').press('Enter');
      await wizard.getByRole('cell',{name:labels.historyState_zero,exact:true}).waitFor();
      await wizard.getByRole('cell',{name:labels.historyState_missing,exact:true}).waitFor();
      await tile('duplicate').press('Enter');
      await wizard.getByText(labels.historyDuplicate,{exact:true}).waitFor();
      await tile('mapping').press('Enter');
      await wizard.getByLabel(labels.historyMapProduct+' EXTERNAL-PIPE').selectOption('c785063a-2e2c-4eba-a081-53beb4921d3c');
      await wizard.getByText(labels.historyValidateRequired,{exact:true}).waitFor();
      assert.equal(await wizard.getByRole('button',{name:labels.historyStage,exact:true}).count(),0);
      await validate();
      await tile('mapping').waitFor();
      assert.equal(await count('accepted'),'5');
      assert.equal(await count('mapping'),'0');
      assert.equal(await wizard.getByRole('button',{name:labels.historyStage,exact:true}).isDisabled(),true);
      await checkOverflow();
      console.log(`PASS ${lang} ${width}px · coverage confirmation, keyboard steps, exact suggested matches, category conservation, correction, revalidation and preview-only gate.`);
      if(visualEvidence&&screenshotDir){
        for(const state of ['staged','approved','withdrawn']){
          const evidence=visualEvidence[state], marker='ROLLBACK EVIDENCE · DISPLAY ONLY';
          const routePattern=base+'/api/demand-history?*';
          await page.route(routePattern,route=>{
            if(route.request().method()!=='GET')throw Error('Visual audit must be read-only');
            const batch=new URL(route.request().url()).searchParams.get('batch');
            return route.fulfill({json:batch?{...evidence,source:marker}:{...liveHistory,batches:[{
              id:evidence.id,source:marker,filename:marker,createdAt:evidence.createdAt,
              approvedAt:evidence.decisions.find(d=>d.decision==='approved')?.recorded_at??null,
              invalidatedAt:evidence.decisions.find(d=>d.decision==='invalidated')?.recorded_at??null,
            }]}});
          });
          await page.reload();
          await panel.getByRole('button',{name:new RegExp(marker)}).click();
          const details=panel.locator('.history-native-detail');
          await details.getByRole('heading',{name:new RegExp(marker)}).waitFor();
          if(state==='staged')assert.equal(await details.getByRole('button',{name:labels.historyPublish}).isDisabled(),true);
          else{
            await details.getByText(labels.historyProvenance,{exact:true}).press('Enter');
            await details.getByText(state==='approved'?labels.historyPublished:labels.historyInvalidated,{exact:false}).first().waitFor();
          }
          if(state==='withdrawn')assert.equal(await details.getByRole('button',{name:labels.historyInvalidate}).count(),0);
          await details.screenshot({path:path.join(screenshotDir,`rollback-${state}-${lang}-${width}.png`),
            style:'nextjs-portal,.language-control{visibility:hidden!important}'});
          await page.unroute(routePattern);
        }
        const after=await (await context.request.get(url)).json();
        assert.equal(after.batches.length,0);
        console.log(`PASS ${lang} ${width}px · display-only staged, approved and withdrawn views using rollback evidence.`);
      }
      if(lang==='en'){
        await page.goto(base+'/?view=planning&coverage=c785063a-2e2c-4eba-a081-53beb4921d3c');
        await page.locator('.planning-demand-coverage .coverage-metrics').waitFor();
        assert.ok(await page.locator('.planning-page > .planning-filters').isVisible());
      }
    }finally{await context.close();}
  }
}finally{await browser.close();}
