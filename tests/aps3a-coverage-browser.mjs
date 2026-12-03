// Guarded canonical browser verification. Existing fixture credentials stay in memory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';

const root='D:/FactoryLean/Preview/review-20261108';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const config=read(process.argv[2]);
assert.equal(path.resolve(config.root),path.resolve(root));
assert.equal(path.resolve(config.repo).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.applicationPort,29721);
assert.equal(config.backendPort,29720);
assert.equal(config.databasePort,29719);
const accounts=read(path.join(root,'local-credentials.json')).accounts;
const base='http://127.0.0.1:29721', api='/api/planning-demand-coverage';
const product='c785063a-2e2c-4eba-a081-53beb4921d3c';
const query=new URLSearchParams({factory:config.context.factory,product});
const screenshotDir=process.argv[3];
if(screenshotDir)fs.mkdirSync(screenshotDir,{recursive:true});
const capture=(element,name)=>screenshotDir&&element.screenshot({
  path:path.join(screenshotDir,`${name}.png`),
  style:'nextjs-portal, .language-control { visibility: hidden !important; }'
});
const require=createRequire(import.meta.url);
const {chromium,request}=require(process.env.PLAYWRIGHT_MODULE_PATH||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const login=async(context,id)=>{
  const account=accounts.find(a=>a.id===id);
  assert.ok(account);
  const auth=await context.post(base+'/api/auth',{headers:{origin:base},data:{email:account.email,password:account.password}});
  assert.equal(auth.status(),200);
};

const client=await request.newContext();
try{
  assert.equal((await client.get(base+api+'?'+query)).status(),401);
  await login(client,config.context.viewer);
  assert.equal((await client.get(base+api+'?'+query)).status(),403);
  await login(client,config.context.owner);
  const foreign=new URLSearchParams({factory:'8364ccf3-3364-4c59-b34b-258ad449f2cf',product});
  assert.equal((await client.get(base+api+'?'+foreign)).status(),403);
  assert.equal((await client.get(base+api+'?'+query+'&apply=true')).status(),400);
  const absent=new URLSearchParams({factory:config.context.factory,product:'00000000-0000-4000-8000-000000000001'});
  assert.equal((await client.get(base+api+'?'+absent)).status(),404);
  assert.equal((await client.post(base+api,{data:{}})).status(),405);
  const response=await client.get(base+api+'?'+query);
  assert.equal(response.status(),200);
  assert.equal(response.headers()['cache-control'],'private, no-store');
  const report=await response.json();
  assert.equal(report.product.code,'APS1B-PIPE');
  assert.equal(report.outstanding,'90');
  assert.equal(report.categories.physical,'21');
  assert.equal(report.categories.incoming,'65');
  assert.equal(Number(report.categories.other),0);
  assert.equal(report.categories.uncovered,'0');
  assert.equal(report.categories.unresolved,'4');
  assert.equal(report.net,null);
  assert.equal(report.timelyCoverage,null);
  assert.equal(report.events.length,2);
  assert.equal(report.events.reduce((sum,e)=>sum+Number(e.quantity),0),21);
  const combined=report.supply.find(row=>row.reference==='PO-0001205');
  assert.deepEqual([combined.allocated,combined.covered,combined.gap,combined.finish],['15.5','11.5','4',null]);
  const evidence=combined.record;
  assert.deepEqual([evidence.originalTarget,evidence.target,evidence.finished,evidence.unfinished,
    evidence.qualityRejected,evidence.storedWip],['21.5','21.5','8','2','2','2']);
  assert.deepEqual(evidence.receipts.map(receipt=>[receipt.kind,receipt.quantity]),
    [['wip_receipt','2'],['production_receipt','6']]);
  const allocations=report.orders.flatMap(order=>order.links.filter(link=>link.item===combined.id&&Number(link.quantity)>0)
    .map(link=>[order.reference,link.original,link.received,link.quantity]));
  assert.deepEqual(allocations.sort(),[['SO-0000285','11','0','11'],['SO-0000286','10.5','6','4.5']]);
  const reduced=report.supply.find(row=>row.reference==='PO-0001199').record.targetChange;
  assert.deepEqual([reduced.previous,reduced.revised,Number(reduced.quantity)],['19.5','9.5',10]);
  console.log('PASS authenticated local read, factory isolation, invalid and unavailable scopes, method, and controlled quantity evidence.');
} finally {
  await client.dispose();
}

const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  for(const [lang,width] of [['en',1440],['ar',1440],['en',390],['ar',390]]){
    const labels=read(path.join(config.repo,'src','locales',lang+'.json'));
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
    try{
      await login(context.request,config.context.owner);
      await context.addInitScript(value=>localStorage.setItem('factory-language',value),lang);
      const page=await context.newPage();
      const operations=[],pageErrors=[];
      page.on('pageerror',error=>pageErrors.push(error.message));
      page.on('console',message=>{if(message.type()==='error'&&message.text().includes('same key'))pageErrors.push(message.text());});
      page.on('request',req=>{
        if(req.url().includes('/api/planning-demand-coverage')&&req.method()!=='GET')operations.push(req.method());
        if(req.url().includes('/api/planning-shadow'))operations.push('solver');
      });
      const response=page.waitForResponse(r=>r.url().includes(api+'?'));
      await page.goto(base+'/?view=planning&coverage='+product);
      assert.equal((await response).status(),200);
      const panel=page.locator('.planning-demand-coverage');
      await panel.getByText(labels.demandCoverageTimingUnknown,{exact:true}).waitFor();
      assert.equal(await panel.locator('.coverage-metrics [data-unknown=true]').textContent(),labels.demandCoverageUnverified);
      assert.equal(await panel.locator('.coverage-metrics [data-tone=info] .fl-operational-value').textContent(),
        new Intl.NumberFormat(lang,{numberingSystem:'latn',style:'percent',maximumFractionDigits:1}).format(86/90));
      assert.equal(await panel.locator('.coverage-metrics [data-tone=info] .fl-operational-source bdi').textContent(),
        '86 '+labels.demandCoverageMetre);
      assert.equal(await panel.locator('.coverage-categories [data-kind=incoming] bdi').textContent(),
        '65 '+labels.demandCoverageMetre);
      assert.equal(await panel.locator('.coverage-categories [data-kind=unresolved] bdi').textContent(),
        '4 '+labels.demandCoverageMetre);
      assert.equal(await page.locator('.planning-page').getAttribute('dir'),lang==='ar'?'rtl':'ltr');
      assert.ok(await panel.locator('.coverage-metrics bdi[data-unknown=false],.coverage-categories bdi')
        .evaluateAll(rows=>rows.every(row=>row.dir==='ltr'&&!/[٠-٩۰-۹]/u.test(row.textContent))));
      assert.ok(await panel.evaluate(panel=>panel.scrollWidth<=panel.clientWidth+2),'Coverage panel overflow');
      const segments=await panel.locator('.coverage-bar span').evaluateAll(rows=>rows.map(row=>parseFloat(row.style.flexBasis)));
      assert.ok(Math.abs(segments.reduce((sum,value)=>sum+value,0)-100)<0.001);
      assert.ok(await page.locator('.planning-page > .planning-filters').isVisible());
      assert.ok(await page.locator('.planning-page .planning-timeline, .planning-page .planning-gantt-v4').count());
      await capture(panel,`coverage-${lang}-${width}`);
      await panel.locator('.coverage-categories [data-kind=incoming]').press('Enter');
      const table=panel.getByRole('table',{name:labels.demandCoverageIncoming});
      const orderButton=table.getByRole('button',{name:'PO-0001205'});
      await orderButton.waitFor();
      const quantityCells=locator=>locator.locator('.coverage-supply-quantity bdi');
      const quantities=items=>items.map(item=>item+' '+labels.demandCoverageMetre);
      assert.deepEqual(await quantityCells(table.locator('.coverage-supply-totals')).allTextContents(),quantities(['69','65','4']));
      const row=table.locator('.coverage-supply-row').filter({has:page.getByRole('button',{name:'PO-0001205'})});
      assert.deepEqual(await quantityCells(row).allTextContents(),quantities(['15.5','11.5','4']));
      assert.equal(await table.getByText('SO-0000286',{exact:true}).count(),0);
      assert.equal(await table.getByText('PO-0001207',{exact:true}).count(),0);
      assert.ok(await table.evaluate(table=>table.scrollWidth<=table.clientWidth+2),'Incoming table overflow');
      await capture(panel.locator('.coverage-evidence'),`incoming-${lang}-${width}`);
      await orderButton.press('Enter');
      assert.equal(await orderButton.getAttribute('aria-expanded'),'true');
      const detail=table.locator('.coverage-order-detail');
      await detail.getByText('SO-0000286',{exact:true}).waitFor();
      await detail.getByText('SO-0000285',{exact:true}).waitFor();
      await detail.getByText(labels.demandCoverageExplainedGap,{exact:true}).waitFor();
      assert.deepEqual(await detail.locator('.coverage-order-metrics .fl-operational-value').allTextContents(),quantities(['15.5','11.5','4']));
      const split=await detail.locator('.coverage-bar span').evaluateAll(rows=>rows.map(row=>parseFloat(row.style.flexBasis)));
      assert.ok(Math.abs(split[0]-11.5/15.5*100)<0.001);
      assert.ok(Math.abs(split[0]+split[1]-100)<0.001);
      const receipts=detail.locator('.coverage-dates');
      assert.equal(await receipts.getAttribute('open'),null);
      await receipts.locator('summary').press('Enter');
      await receipts.getByText(labels.demandCoverageWipReceipt,{exact:false}).waitFor();
      await receipts.getByText(labels.demandCoverageFinishedReceipt,{exact:false}).waitFor();
      if(lang==='ar')await receipts.getByText('مستودع المنتجات نصف الجاهزة',{exact:false}).waitFor();
      assert.ok(await panel.evaluate(panel=>panel.scrollWidth<=panel.clientWidth+2),'Drill-down overflow');
      await capture(detail,`order-${lang}-${width}`);
      await table.getByRole('button',{name:'PO-0001199'}).press('Enter');
      assert.equal(await orderButton.getAttribute('aria-expanded'),'false');
      assert.match(await detail.locator('.coverage-target-change bdi').first().innerText(),/19\.5.*9\.5/u);
      const history=panel.locator('.coverage-history');
      await history.locator('summary').press('Enter');
      await history.getByRole('button',{name:'PO-0001207'}).waitFor();
      assert.deepEqual(await quantityCells(history).allTextContents(),quantities(['0','0','0']));
      const dates=panel.locator('.coverage-content > .coverage-dates');
      await dates.locator('summary').click();
      await dates.getByText(labels.demandCoverageFinishedReceipt,{exact:false}).first().waitFor();
      if(lang==='en'&&width===1440){
        const intercept=base+api+'?*';
        await page.route(intercept,route=>route.fulfill({status:503,json:{error:'demandCoverageUnavailable'}}));
        await panel.getByRole('button',{name:labels.refresh,exact:true}).click();
        await panel.getByText(labels.demandCoverageUnavailable,{exact:true}).waitFor();
        assert.equal(await panel.locator('.coverage-metrics').count(),0);
        await page.unroute(intercept);
        await panel.getByRole('button',{name:labels.refresh,exact:true}).click();
        await panel.getByText(labels.demandCoverageTimingUnknown,{exact:true}).waitFor();
        const productBox=panel.getByRole('combobox');
        await productBox.fill(' APS1B-PIPE ');
        assert.equal(await panel.locator('.coverage-metrics').count(),0);
        await productBox.press('Enter');
        await panel.getByText(labels.demandCoverageTimingUnknown,{exact:true}).waitFor();
      }
      assert.deepEqual(operations,[]);
      assert.deepEqual(pageErrors,[]);
      console.log(`PASS ${lang} ${width}px, populated quantities, proportional segments, dates, keyboard evidence, and Basic Planning shell.`);
    }finally{await context.close();}
  }
}finally{await browser.close();}
