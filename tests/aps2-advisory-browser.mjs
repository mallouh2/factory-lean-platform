import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';

const runtime=process.argv[2];
assert.ok(runtime,'Pass the existing canonical runtime JSON');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const config=read(runtime);
assert.equal(path.resolve(config.root),path.resolve('D:/FactoryLean/Preview/review-20261108'));
assert.equal(path.resolve(config.repo).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
assert.equal(config.applicationPort,29721);
assert.equal(config.databasePort,29719);
const account=read(path.join(config.root,'local-credentials.json')).accounts.find(a=>a.id===config.context.owner);
assert.ok(account);
const base='http://127.0.0.1:29721',require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE_PATH||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const browser=await chromium.launch({channel:'msedge',headless:true});
const screenshots=process.argv.includes('--screenshots')?fs.mkdtempSync(path.join(os.tmpdir(),'aps2-advisory-')):null;
const jobs=new Set(['PO-0001197','PO-0001199','PO-0001201','PO-0001205']);
const lines=['APS1B-L1','APS1B-L2'];
try{
  const layouts=process.argv.includes('--en-only')?[['en',1440]]:[['en',1440],['ar',1440],['ar',390]];
  for(const [lang,width] of layouts){
    const labels=read(path.join(config.repo,'src','locales',lang+'.json'));
    const context=await browser.newContext({viewport:{width,height:900}});
    try{
      const auth=await context.request.post(base+'/api/auth',{headers:{origin:base},
        data:{email:account.email,password:account.password}});
      assert.equal(auth.status(),200);
      await context.addInitScript(value=>localStorage.setItem('factory-language',value),lang);
      const page=await context.newPage();
      const operations=[];
      page.on('request',request=>{if(request.method()!=='GET')operations.push(new URL(request.url()).pathname);});
      await page.goto(base+'/?view=planning');
      const panel=page.locator('.aps-review');
      await panel.getByText(labels.apsReviewTitle,{exact:true}).waitFor();
      assert.equal(await page.locator('.planning-page').getAttribute('dir'),lang==='ar'?'rtl':'ltr');
      await panel.getByText(labels.apsReviewTitle,{exact:true}).press('Enter');
      await panel.getByRole('heading',{name:labels.apsReviewSelect}).waitFor();
      const fields=panel.locator('fieldset');
      const choose=async(field,wanted)=>{
        for(const label of await field.locator('label.aps-review-option').all()){
          const text=await label.innerText(),input=label.locator('input');
          if(await input.isChecked()&&!wanted(text))await input.uncheck();
        }
        for(const label of await field.locator('label.aps-review-option').all()){
          if(wanted(await label.innerText()))await label.locator('input').check();
        }
      };
      await choose(fields.nth(0),text=>lines.some(code=>text.includes(code)));
      await choose(fields.nth(1),text=>jobs.has(text.trim()));
      assert.equal(await fields.nth(0).locator(':checked').count(),2);
      assert.equal(await fields.nth(1).locator(':checked').count(),4);
      const search=panel.getByRole('searchbox');
      await search.fill(' 1201 ');
      assert.equal(await fields.nth(1).locator('.aps-review-option').count(),1);
      await search.fill('ZZZZ-nonmatching');
      await panel.getByText(labels.noResults,{exact:true}).waitFor();
      await search.clear();
      assert.equal(await fields.nth(1).locator(':checked').count(),4);
      if(screenshots)await panel.screenshot({path:path.join(screenshots,`scope-${lang}-${width}.png`)});
      const response=page.waitForResponse(r=>r.url()===base+'/api/planning-shadow');
      await panel.getByRole('button',{name:labels.apsReviewRun}).click();
      assert.equal((await response).status(),200);
      await panel.getByText(labels.apsReviewConditional,{exact:true}).waitFor();
      await panel.locator('.fl-timeline-row').filter({hasText:labels.apsReviewCandidate}).first().waitFor();
      await panel.getByText(labels.apsDecisionConditional,{exact:true}).waitFor();
      const live=await (await response).json();
      await panel.getByText(live.review.id?labels.apsDecisionApplyPending:labels.apsDecisionUnavailable,{exact:true}).waitFor();
      assert.equal(await panel.getByRole('button',{name:labels.apsDecisionApprove,exact:true}).count(),0);
      const plot=panel.locator('.fl-timeline-plot');
      assert.equal(await plot.locator('.fl-timeline-group').count(),2);
      const protectedBar=plot.getByRole('button',{name:new RegExp(labels.apsReviewProtectedRun)});
      assert.equal(await protectedBar.count(),1);
      await protectedBar.focus();
      assert.match(await panel.locator('.fl-timeline-detail').innerText(),/PO-0001205/);
      await protectedBar.click();
      assert.equal(await protectedBar.getAttribute('aria-pressed'),'true');
      assert.equal(await plot.evaluate(el=>getComputedStyle(el).direction),'ltr');
      const metrics=panel.locator('.fl-operational-value');
      assert.equal(await metrics.count(),4);
      assert.ok(await metrics.evaluateAll(nodes=>nodes.every(el=>
        el.dir==='ltr'&&!/[٠-٩۰-۹]/u.test(el.textContent))),'Expected Western digits in isolated values');
      assert.equal(await metrics.nth(2).evaluate(el=>getComputedStyle(el).fontSize),
        await metrics.nth(3).evaluate(el=>getComputedStyle(el).fontSize));
      assert.match(await metrics.nth(3).innerText(),/[%٪]/u);
      const excluded=panel.locator('.aps-review-exclusions');
      await excluded.locator('summary').press('Enter');
      await excluded.getByRole('heading',{name:labels.apsReviewProtectedExcluded}).waitFor();
      await excluded.getByText('PO-0001205',{exact:true}).waitFor();
      await panel.getByText(labels.apsReviewChangedLegend,{exact:true}).waitFor();
      if(screenshots)await excluded.screenshot({path:path.join(screenshots,`exclusions-${lang}-${width}.png`)});
      await excluded.locator('summary').press('Enter');
      const bars=await plot.locator('button.fl-timeline-bar').evaluateAll(nodes=>nodes.map(el=>
        [parseFloat(el.style.inlineSize),parseFloat(el.style.insetInlineStart)]));
      assert.ok(bars.every(([size,start])=>size>0&&size+start<=100.001));
      if(width<500)assert.ok(await panel.locator('.fl-timeline-scroll').evaluate(el=>el.scrollWidth>el.clientWidth));
      await page.emulateMedia({reducedMotion:'reduce'});
      assert.equal(await protectedBar.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
      await page.emulateMedia({reducedMotion:'no-preference'});
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Advisory overflows its card');
      if(screenshots)await panel.screenshot({path:path.join(screenshots,`${lang}-${width}.png`)});
      await panel.getByText(labels.apsReviewEvidence,{exact:true}).click();
      await panel.locator('.aps-review-evidence').getByText(labels.apsReviewApproved,{exact:true}).waitFor();
      await panel.getByText(labels.apsReviewChecked,{exact:true}).waitFor();
      assert.ok(operations.every(route=>route==='/api/planning-shadow'));
      console.log(`PASS ${lang} ${width}px, canonical read-only comparison, keyboard, protected work and evidence.`);
      if(process.argv.includes('--review-controls')){
        const fixture={...live,recommendationClass:'basic',approvalBlockers:[],
          review:{id:crypto.randomUUID(),revision:1,classification:'verified',state:'presented'}};
        await page.route(base+'/api/planning-shadow',route=>route.fulfill({json:fixture}));
        await page.route(base+'/api/planning-shadow/review',route=>{
          const request=route.request().postDataJSON();
          assert.equal(request.operation,'approve');
          assert.equal(request.expected,1);
          assert.ok(request.request);
          return route.fulfill({json:{...fixture.review,state:'approved',revision:2}});
        });
        await panel.getByRole('button',{name:labels.apsReviewRun}).click();
        await panel.getByRole('button',{name:labels.apsDecisionApprove,exact:true}).click();
        await panel.getByLabel(labels.apsDecisionReason).fill('Controlled review only');
        if(screenshots)await panel.locator('form.aps-review-decision').screenshot({path:path.join(screenshots,`approval-${lang}-${width}.png`)});
        await panel.getByRole('button',{name:labels.apsDecisionApprove,exact:true}).last().click();
        await panel.getByText(labels.apsDecisionApproved,{exact:true}).waitFor();
        await panel.getByText(labels.apsDecisionApplyPending,{exact:true}).waitFor();
        console.log(`PASS ${lang} ${width}px, controlled approval controls and status feedback.`);
        if(lang==='en'){
          const same={...fixture,optimized:fixture.baseline,recommendation:'checked_dispatch'};
          await page.route(base+'/api/planning-shadow',route=>route.fulfill({json:same}),{times:1});
          await panel.getByRole('button',{name:labels.apsReviewRun}).click();
          await panel.getByText(labels.apsReviewNoImprovement,{exact:true}).waitFor();
          assert.equal(await panel.locator('.aps-review-metrics [data-tone="success"]').count(),0);

          // Delay only the intercepted response so the transient loading state is visible.
          let finish;
          const responseGate=new Promise(resolve=>{finish=resolve;});
          await page.route(base+'/api/planning-shadow',async route=>{
            await responseGate;
            await route.fulfill({status:503,json:{error:'controlled_unavailable'}});
          },{times:1});
          await panel.getByRole('button',{name:labels.apsReviewRun}).click();
          try{
            await panel.getByRole('status').getByText(labels.apsReviewComparing,{exact:true}).waitFor();
            assert.equal(await panel.getByRole('button',{name:labels.apsReviewComparing}).isEnabled(),false);
          }finally{finish();}
          await panel.getByRole('alert').getByText(labels.apsReviewUnavailable,{exact:true}).waitFor();
          console.log('PASS controlled equal comparison, loading feedback, duplicate suppression and service error.');
        }
      }
    }finally{await context.close();}
  }
  if(screenshots)console.log(screenshots);
}finally{await browser.close();}
