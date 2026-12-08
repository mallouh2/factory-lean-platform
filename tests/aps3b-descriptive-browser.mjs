import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {describeDemand,describeRecordedDemand} from '../src/services/aps3b-descriptive.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const cfg=read(process.argv[2]),directory=process.argv[3];
assert.equal(cfg.root,'D:/FactoryLean/Preview/review-20261108');
assert.ok(directory);
fs.mkdirSync(directory,{recursive:true});
const owner=read(path.join(cfg.root,'local-credentials.json')).accounts.find(item=>item.id===cfg.context.owner);
assert.ok(owner);
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE_PATH||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const base='http://127.0.0.1:29721';
const product='c785063a-2e2c-4eba-a081-53beb4921d3c';
const coverageFixture=process.argv.includes('--native-coverage');
const asOf=coverageFixture?'2026-12-07T13:00:00Z':'2026-12-06T13:00:00Z';
const date=days=>new Date(Date.parse('2026-10-12T00:00:00Z')+days*86400000).toISOString().slice(0,10);
const row=(i,quantity,state,completeness='complete')=>({date:date(i*7),end:date(i*7+7),quantity,state,unit:'meter',
  grain:'week',source:'fixture',evidence:{completeness}});
const imported=[row(0,'47','positive'),row(1,'0','zero'),row(3,'21','censored','partial'),
  row(4,'66','exceptional'),row(5,null,'unknown','unknown')];
const native=[{unit:'meter',due:date(6*7),confirmedAt:'2026-11-20T08:00:00Z',demand:'31'},
  {unit:'meter',due:date(7*7+2),confirmedAt:'2026-11-25T08:00:00Z',demand:'18'}];
const snapshot={zone:'Asia/Qatar',asOf};
const authority={revision:1,action:'native_only',from:'2026-10-12',zone:'Asia/Qatar',reason:'Illustrative receipt coverage'};
const interruption={revision:2,action:'suspected',from:'2026-10-19',through:'2026-10-19',incident:'20000000-0000-0000-0000-000000000001'};
const analysis=coverageFixture?describeRecordedDemand({status:'complete',snapshot:{...snapshot,asOf:'2026-12-07T13:00:00Z'},
  native:[8,0,10,0,12,0,9,11].flatMap((quantity,index)=>quantity?[{unit:'meter',booked:date(index*7),
    due:index===0?null:date(index*7+8),firstConfirmed:String(quantity),ordered:String(quantity),confirmedAt:date(index*7)}]:[]),imported:[]},
  'meter',{eligibleFrom:'2026-10-12',events:[interruption,authority],unwitnessed:0}):
  describeDemand({status:'complete',snapshot,native,imported},'meter');
const nativeOnly=describeDemand({status:'complete',snapshot,native,imported:[]},'meter');
assert.equal(analysis.state,'available');
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
  for(const [lang,width] of [['en',1440],['ar',1440],['ar',390]]){
    const labels=read(path.join(cfg.repo,'src','locales',`${lang}.json`));
    const context=await browser.newContext({viewport:{width,height:900},hasTouch:width===390,reducedMotion:'reduce'});
    try{
      assert.equal((await context.request.post(base+'/api/auth',{headers:{origin:base},
        data:{email:owner.email,password:owner.password}})).status(),200);
      await context.addInitScript(value=>localStorage.setItem('factory-language',value),lang);
      const page=await context.newPage(),errors=[];
      let state=analysis.state,result=analysis;
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/api/demand-history?*',async route=>{
        const url=new URL(route.request().url());
        if(route.request().method()!=='GET')throw Error('Visual fixture requires read-only requests');
        if(coverageFixture&&url.searchParams.has('coverage'))return route.fulfill({json:{revision:'2',decisions:[{
          revision:2,action:interruption.action,effective_on:interruption.from,incident_id:interruption.incident,reason:'Controlled fixture',
        },{revision:1,action:authority.action,effective_on:authority.from,reason:authority.reason}],incidents:[]}});
        if(url.searchParams.has('descriptive')){
          return route.fulfill({json:url.searchParams.has('product')?
            {id:product,state,unit:'meter',evidence_changed_at:asOf,last_successful_at:asOf,captured_at:asOf,analysis:result}:
            {products:[{id:product,state,has_gaps:true}]}});
        }
        const response=await route.fetch();
        return route.fulfill({response,json:{...await response.json(),descriptiveInstalled:true,coverageInstalled:coverageFixture}});
      });
      await page.goto(base+'/?view=sales&history=1');
      await page.getByRole('button',{name:labels.demandAnalysisTitle,exact:true}).press('Enter');
      const panel=page.locator('.demand-analysis');
      await panel.getByText(labels.demandAnalysisDetails,{exact:true}).press('Enter');
      await panel.getByLabel(labels.demandAnalysisFilter).selectOption('incomplete');
      await panel.getByLabel(labels.product,{exact:true}).selectOption(product);
      const status=panel.locator('.demand-status');
      await status.getByText(labels.demandState_available,{exact:true}).waitFor();
      const chart=panel.locator('.demand-chart');
      assert.equal(await chart.locator('.demand-week').count(),coverageFixture?9:8);
      assert.equal(await chart.locator('.demand-week[data-open=true]').count(),1);
      for(const mark of ['recorded','zero','unknown'])assert.ok(await chart.locator(`.demand-week[data-mark=${mark}]`).count(),mark);
      assert.equal(await chart.locator('[data-mark="unknown"] .demand-plot-bar').count(),0);
      assert.ok(await chart.locator('.demand-plot-bar').evaluateAll(bars=>bars.every(bar=>bar.getBoundingClientRect().width<=39)));
      const period=chart.getByLabel(labels.demandPeriod,{exact:true});
      if(coverageFixture){
        assert.equal(await chart.locator('[data-demand-total]').innerText(),'50');
        await period.selectOption('1');
        await chart.locator('[data-demand-total]').filter({hasText:/^32$/}).waitFor();
        assert.equal(await chart.locator('.demand-week').count(),6);
        for(const months of ['6','12','3']){
          await period.selectOption(months);
          assert.equal(await chart.locator('[data-demand-total]').innerText(),'50');
        }
        const zero=chart.locator('.demand-week[data-mark="zero"]').last();
        if(width===390)await zero.tap();
        else await zero.hover();
        assert.match(await chart.locator('.demand-week-value').innerText(),/0/);
        await zero.press('ArrowRight');
        assert.match(await chart.locator('.demand-week-value').innerText(),/2026-11-23/);
      }
      assert.equal(await panel.evaluate(el=>getComputedStyle(el).direction),lang==='ar'?'rtl':'ltr');
      assert.ok(await panel.locator('[data-demand-total]').evaluateAll(values=>
        values.every(value=>value.dir==='ltr'&&!/[٠-٩۰-۹]/u.test(value.textContent))));
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Panel overflow');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),'Page overflow');
      await panel.getByText(labels.demandWeeklyValues,{exact:true}).press('Enter');
      if(coverageFixture){
        await panel.getByText(labels.demandRegistrationBasis,{exact:true}).waitFor();
        await panel.getByText(labels.demandDeliveryRequirements,{exact:true}).press('Enter');
        await panel.getByText(labels.demandUndatedDelivery,{exact:false}).waitFor();
        await page.getByText(labels.demandCoverageGovernance,{exact:true}).press('Enter');
        await page.getByText(labels.demandCoverageDecision,{exact:false}).first().waitFor();
      }
      assert.equal(await panel.locator('.demand-technical details[open]').count(),1);
      await panel.getByText(labels.demandAnalysisDetails,{exact:true}).press('Enter');
      await panel.evaluate(el=>{
        const label=document.createElement('p');
        label.className='history-warning';label.textContent='CONTROLLED VISUAL FIXTURE · NO LIVE PUBLICATION';
        el.prepend(label);
      });
      await (coverageFixture?page.locator('.demand-history'):panel).screenshot({path:path.join(directory,`descriptive-${lang}-${width}.png`),
        style:'nextjs-portal,.language-control{visibility:hidden!important}'});
      if(lang==='en'&&coverageFixture){
        const review=async next=>{
          result=next;
          await page.goto(base+`/?view=sales&history=1&demandAnalysis=1&demandProduct=${product}`);
          await chart.locator('[data-demand-total]').waitFor();
        };
        const extras=Array.from({length:40},(_,index)=>{
          const start=date((index-40)*7);
          const observed=index===0?'13':index===30?'7':null;
          return {start,observed,verified:false,open:false,flags:[observed?'partial':'missing']};
        });
        await review({...analysis,buckets:[...extras,...analysis.buckets]});
        await period.selectOption('6');
        assert.equal(await chart.locator('[data-demand-total]').innerText(),'57');
        await period.selectOption('12');
        assert.equal(await chart.locator('[data-demand-total]').innerText(),'70');
        assert.ok(await chart.locator('.demand-plot-scroll').evaluate(el=>el.scrollWidth>el.clientWidth));
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
        const zero={start:'2026-11-16',observed:'0',verified:true,open:false,flags:[]};
        await review({...analysis,buckets:[zero]});
        assert.equal(await chart.locator('[data-demand-total]').innerText(),'0');
        assert.equal(await chart.locator('.demand-week[data-mark="zero"]').count(),1);
        assert.equal(await chart.locator('.demand-plot-bar').count(),0);
        await review({...analysis,buckets:[{...zero,observed:null,verified:false,flags:['missing']}]});
        assert.equal(await chart.locator('[data-demand-total]').innerText(),'—');
        assert.equal(await chart.locator('.demand-week[data-mark="unknown"]').count(),1);
        assert.equal(await chart.locator('.demand-plot-bar').count(),0);
      }
      if(lang==='en'&&!coverageFixture){
        state='stale';result=null;
        await status.getByText(labels.demandState_stale,{exact:true}).waitFor();
        assert.equal(await chart.count(),0);
        state=nativeOnly.state;result=nativeOnly;
        await status.getByText(labels.demandState_insufficient,{exact:true}).waitFor();
        await panel.getByText(labels.demandNativeContinues,{exact:true}).waitFor();
        assert.equal(await chart.locator('.demand-week').count(),2);
      }
      assert.deepEqual(errors,[]);
      console.log(`PASS controlled descriptive UI fixture ${lang} ${width}px, readable chart marks, status filter, keyboard disclosure and no horizontal overflow.`);
    }finally{await context.close();}
  }
}finally{await browser.close();}
