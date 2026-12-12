import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';

const root='D:/FactoryLean/Preview/review-20261108';
const out='D:/FactoryLean/Reports/Project-Continuity/APS-3D2-20261210';
const parse=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const config=parse(root+'/runtime.json');
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.root,root);
assert.equal(config.databasePort,29719);
assert.equal(config.backendPort,29720);
assert.equal(config.applicationPort,29721);
const accounts=parse(root+'/local-credentials.json').accounts;
const owner=accounts.find(account=>account.id===config.context.owner);
const worker=accounts.find(account=>account.id===config.context.worker);
assert.ok(owner&&worker);
const sample=parse(out+'/controlled-browser-fixture.json');
const base='http://127.0.0.1:29721';
const api=base+'/api/finance/settings?'+new URLSearchParams({factory:config.context.factory});
const finance=base+'/?view=finance';
const {chromium}=createRequire(import.meta.url)('C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const browser=await chromium.launch({channel:'msedge',headless:true});
const login=async(context,account)=>{
  const response=await context.request.post(base+'/api/auth',{headers:{origin:base},data:{email:account.email,password:account.password}});
  assert.equal(response.status(),200);
};
const results={live:{},controlled:[]};
const labels={en:{heading:'Financial settings',cash:'Available unrestricted cash',reserve:'Minimum operating reserve',
  periods:'Expected cash movements',costs:'Item costs',save:'Save financial settings',source:'Source or responsible person'},
  ar:{heading:'الإعدادات المالية',cash:'السيولة المتاحة غير المقيّدة',reserve:'الحد الأدنى للاحتياطي التشغيلي',
    periods:'التدفقات النقدية المتوقعة',costs:'تكاليف الأصناف',save:'حفظ الإعدادات المالية',source:'المصدر أو الشخص المسؤول'}};

try{
  const signedOut=await browser.newContext();
  results.live.signedOut=(await signedOut.request.get(api)).status();
  assert.equal(results.live.signedOut,401);
  await signedOut.close();
  const restricted=await browser.newContext();
  await login(restricted,worker);
  results.live.worker=(await restricted.request.get(api)).status();
  assert.equal(results.live.worker,403);
  await restricted.close();
  const current=await browser.newContext();
  await login(current,owner);
  const pending=await current.request.get(api);
  assert.equal(pending.status(),200);
  assert.deepEqual(await pending.json(),{installed:false,canEdit:false});
  const data=await current.request.get(base+'/api/data');
  assert.equal(data.status(),200);
  const broad=await data.json();
  assert.equal([...Object.keys(broad),...Object.keys(broad.tables)].some(name=>/finance|cost_estimates|goods_receipts/i.test(name)),false);
  results.live.migrationAbsent=true;
  results.live.broadSnapshotExcludesFinance=true;
  await current.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base||!['GET','HEAD'].includes(req.method())||/readiness|production-materials/i.test(url.pathname)) return route.abort();
    return route.continue();
  });
  const planning=await current.newPage();
  await planning.goto(base+'/?view=planning');
  await planning.getByRole('heading',{name:'Planning',exact:true}).first().waitFor();
  assert.equal(new URL(planning.url()).searchParams.get('view'),'planning');
  results.live.basicPlanningAvailable=true;
  await current.close();

  for(const [lang,width,blank] of [['en',1440,false],['ar',1440,false],['ar',390,false],['en',1440,true]]){
    const l=labels[lang];
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
    await login(context,owner);
    await context.addInitScript(language=>localStorage.setItem('factory-language',language),lang);
    let loaded=structuredClone(sample);
    loaded.head.input.cash='100000';
    loaded.head.input.reserve='20000';
    loaded.head.input.budget='50000';
    loaded.head.input.periods=[{...loaded.head.input.periods[0],inflows:'30000',supplier:'25000',operating:'20000'}];
    loaded.active=loaded.head;
    loaded.valuation={classification:'authorized-estimate',known:'15407.225',currency:'QAR',missing:['unreconciled-custody','cost']};
    if(blank) loaded={...loaded,head:null,active:null,valuation:{classification:'unknown',known:null,missing:['configuration']}};
    let postCount=0;
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==base) return route.abort();
      if(url.pathname==='/api/data'&&req.method()==='GET'){
        const answer=await route.fetch();
        const body=await answer.json();
        return route.fulfill({response:answer,json:{...body,permissions:[...body.permissions,'finance:view','finance:edit']}});
      }
      if(url.pathname==='/api/finance/settings'){
        if(req.method()==='GET') return route.fulfill({json:loaded});
        if(req.method()==='POST'){
          const input=req.postDataJSON();
          assert.equal(input.settings.cash,'12345.123456789012');
          assert.equal(input.settings.reserve,'0');
          assert.equal(input.settings.periods[0].inflows,'30000');
          const revision=loaded.head.revision+1;
          loaded={...loaded,active:{...loaded.active,revision,input:input.settings},head:{...loaded.head,revision,input:input.settings}};
          postCount++;
          return route.fulfill({json:{revision}});
        }
      }
      return ['GET','HEAD'].includes(req.method())&&!/readiness|production-materials/i.test(url.pathname)?route.continue():route.abort();
    });
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(finance);
    const region=page.getByRole('region',{name:l.heading,exact:true});
    await region.getByLabel(l.cash,{exact:true}).waitFor();
    assert.equal(await region.evaluate(el=>getComputedStyle(el).direction),lang==='ar'?'rtl':'ltr');
    assert.equal(await region.getByLabel(l.cash,{exact:true}).getAttribute('dir'),'ltr');
    await page.addStyleTag({content:`.financial-settings::before{content:'${lang==='ar'?'معاينة ببيانات تجريبية':'Controlled review data'}';display:block;color:#925900;padding-block-end:6px}`});
    const file=`finance-${blank?'unconfigured':lang+'-'+width}.png`;
    await page.screenshot({path:path.join(out,file),style:'nextjs-portal{visibility:hidden!important}'});
    if(!blank){
      await region.locator('summary').filter({hasText:l.periods}).click();
      await region.locator('summary').filter({hasText:l.costs}).click();
      assert.equal(await region.getByLabel(l.source,{exact:true}).count(),2);
      assert.equal(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+2),true);
      if(width===390){
        await region.getByLabel(l.source,{exact:true}).first().scrollIntoViewIfNeeded();
        await page.screenshot({path:path.join(out,'finance-costs-ar-390.png'),style:'nextjs-portal{visibility:hidden!important}'});
      }
      if(lang==='en'){
        await region.getByLabel(l.cash,{exact:true}).fill('12345.123456789012');
        await region.getByLabel(l.reserve,{exact:true}).fill('0');
        await region.getByRole('button',{name:l.save,exact:true}).click();
        await region.getByText('Financial settings saved.',{exact:true}).waitFor();
        await page.reload();
        assert.equal(await region.getByLabel(l.cash,{exact:true}).inputValue(),'12345.123456789012');
        assert.equal(await region.getByLabel(l.reserve,{exact:true}).inputValue(),'0');
        assert.equal(postCount,1);
      }
    }else{
      assert.equal(await region.getByLabel(l.cash,{exact:true}).inputValue(),'');
      assert.equal(await region.getByLabel('Remaining Purchasing budget',{exact:true}).inputValue(),'');
    }
    assert.deepEqual(errors,[]);
    results.controlled.push({lang,width,blank,image:file,saveReload:postCount===1});
    await context.close();
  }
}finally{await browser.close();}
writeFileSync(out+'/browser.json',JSON.stringify(results,null,2));
console.log(JSON.stringify(results,null,2));
