import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';

const root='D:/FactoryLean/Preview/review-20261108';
const out='D:/FactoryLean/Reports/Project-Continuity/APS-3C2-20261209';
const parse=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const cfg=parse(root+'/runtime.json');
assert.equal(cfg.root,root);
assert.equal(cfg.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
const base='http://127.0.0.1:29721';
const url=base+'/?view=warehouse&capacity=1';
const api='/api/warehouses/capacity?'+new URLSearchParams({factory:cfg.context.factory,warehouse:cfg.context.finished_warehouse});
const product='c785063a-2e2c-4eba-a081-53beb4921d3c';
const {chromium}=createRequire(import.meta.url)('C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const account=parse(root+'/local-credentials.json').accounts.find(value=>value.id===cfg.context.owner);
assert.ok(account);
mkdirSync(out,{recursive:true});
const evidence={scope:{kind:'warehouse'},limits:[{id:'positions',dimension:'positions',unit:'position',value:'100',source:'Controlled fixture · measured bay count'}],
  conversions:[{constraint:'positions',product,unit:'meter',packaging:'Controlled pipe bundle',source:'Controlled count',unitsPerPackage:'1',positionsPerPackage:'1',stackingRule:'Single layer'}],
  opening:{at:'2026-12-09T08:00:00.000Z',complete:true,reference:'Controlled physical count',differences:'',
    loads:[{id:'group-a',label:'Controlled group A',product,unit:'meter',packaging:'Controlled pipe bundle',quantity:'85',kind:'finished',source:'Controlled count'}]}};
const fixture={installed:true,canEdit:true,canApprove:true,head:{revision:3,state:'draft',effective_at:'2026-12-09T07:00:00.000Z',evidence},
  approved:{revision:2,state:'approved',effective_at:'2026-12-09T07:00:00.000Z',evidence},
  movements:[{ledger:'finished',movement:'7dd13111-8061-453d-8f8d-ee23ffebf259',item:product,unit:'meter',kind:'receipt',quantity:'25',
    warehouse:cfg.context.finished_warehouse,posted_at:'2026-12-09T10:00:00.000Z'},
    {ledger:'finished',movement:'bef193c5-a385-46cf-b8c1-bcdc27a897d1',item:product,unit:'meter',kind:'departure',quantity:'20',
    warehouse:null,posted_at:'2026-12-09T11:00:00.000Z'}],
  review:{state:'incomplete',opening:[{occupancy:'85',unit:'position'}],knownBreach:null}};
const browser=await chromium.launch({channel:'msedge',headless:true});
const names=[];
try {
  const anonymous=await browser.newContext();
  assert.equal((await anonymous.request.get(base+api)).status(),401);
  await anonymous.close();
  for(const [lang,width,controlled] of [['en',1440,false],['ar',1440,false],['ar',390,false],['en',1440,true],['ar',1440,true],['ar',390,true]]) {
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
    try {
      assert.equal((await context.request.post(base+'/api/auth',{headers:{origin:base},data:{email:account.email,password:account.password}})).status(),200);
      const response=await context.request.get(base+api);
      assert.equal(response.status(),200);
      assert.equal((await response.json()).installed,false);
      const outside='/api/warehouses/capacity?'+new URLSearchParams({factory:cfg.context.factory,warehouse:'7a776a9c-53df-47de-b112-1026c559d3f7'});
      assert.equal((await context.request.get(base+outside)).status(),403);
      await context.addInitScript(language=>localStorage.setItem('factory-language',language),lang);
      await context.route('**/*',route=>{
        const req=route.request(),dest=new URL(req.url());
        if(dest.origin!==base||!['GET','HEAD'].includes(req.method()))return route.abort();
        if(controlled&&dest.pathname==='/api/warehouses/capacity')return route.fulfill({json:fixture});
        return route.continue();
      });
      const page=await context.newPage();
      const crashes=[];
      page.on('pageerror',error=>crashes.push(error.message));
      await page.goto(url);
      const dialog=page.locator('dialog[open]').filter({has:page.locator('.warehouse-capacity')});
      if(!await dialog.isVisible()){
        const management=page.getByRole('button',{name:lang==='ar'?'الإدارة والسجلات':'Management & Records',exact:false});
        if(await management.isVisible())await management.click();
        const manage=page.getByRole('button',{name:lang==='ar'?'إدارة المستودعات':'Manage Warehouses',exact:false});
        if(await manage.isVisible())await manage.click();
        const manual=page.getByRole('button',{name:lang==='ar'?'سعة المستودع':'Warehouse Capacity',exact:true});
        if(await manual.isVisible())await manual.click();
      }
      await dialog.waitFor();
      const status=dialog.locator('.warehouse-capacity-status');
      await status.getByText(lang==='ar'?'الإشغال الحالي غير متاح':'Current occupancy unavailable',{exact:true}).waitFor();
      assert.equal(await dialog.locator('.warehouse-v1-body').evaluate(el=>getComputedStyle(el).direction),lang==='ar'?'rtl':'ltr');
      assert.ok(await dialog.locator('.warehouse-capacity').evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Capacity workflow overflows');
      const shot=async name=>{
        await dialog.screenshot({path:path.join(out,name),style:'nextjs-portal{visibility:hidden!important}'});
        names.push(name);
      };
      if(!controlled){
        await status.getByText(lang==='ar'?'السعة غير مهيأة':'Capacity not configured',{exact:true}).waitFor();
        await shot(`canonical-${lang}-${width}.png`);
        await dialog.getByRole('button',{name:lang==='ar'?'معاينة الإعداد':'Preview configuration',exact:true}).click();
        await dialog.getByLabel(lang==='ar'?'نطاق القياس':'Measurement scope').selectOption('zone');
        await dialog.getByLabel(lang==='ar'?'اسم المنطقة':'Zone name').fill(lang==='ar'?'منطقة معاينة':'Preview bay');
        await dialog.getByLabel(lang==='ar'?'نوع القياس':'Measurement type').selectOption('mass');
        assert.equal(await dialog.getByRole('button',{name:lang==='ar'?'حفظ المسودة':'Save draft'}).isEnabled(),false);
        if(width===390) await shot('preview-ar-390.png');
      } else {
        if(lang==='ar'){
          await dialog.getByRole('button',{name:'تحرير المسودة',exact:true}).click();
          await dialog.getByText('تحويلات المنتجات والتعبئة',{exact:true}).click();
          await dialog.getByLabel('قاعدة التكديس الموثّقة').scrollIntoViewIfNeeded();
          await shot(`controlled-conversions-ar-${width}.png`);
          assert.deepEqual(crashes,[]);
          continue;
        }
        await dialog.getByText('Review the pending draft',{exact:true}).click();
        await dialog.getByText('Controlled fixture · measured bay count',{exact:false}).waitFor();
        await shot('controlled-review-en-1440.png');
        await dialog.getByRole('button',{name:'Edit draft',exact:true}).click();
        await dialog.getByText('Product and packaging conversions',{exact:true}).click();
        await dialog.getByLabel('Verified stacking rule').scrollIntoViewIfNeeded();
        await shot('controlled-conversions-en-1440.png');
        await dialog.getByText('Product and packaging conversions',{exact:true}).click();
        await dialog.getByText('Opening reconciliation',{exact:true}).click();
        const amount=dialog.getByLabel('Quantity physically present');
        assert.equal(await amount.inputValue(),'85');
        await shot('controlled-opening-en-1440.png');
        await dialog.getByRole('button',{name:'Close preview',exact:true}).click();
        await dialog.getByText('Physical movements',{exact:true}).click();
        await dialog.getByText('Departure ·',{exact:false}).click();
        await dialog.getByText('Physical origin unresolved',{exact:false}).waitFor();
        await dialog.locator('details[open]').getByRole('textbox',{name:'Attribution reason'}).scrollIntoViewIfNeeded();
        await shot('controlled-movement-en-1440.png');
      }
      assert.deepEqual(crashes,[]);
    } finally {await context.close();}
  }
} finally {await browser.close();}
writeFileSync(path.join(out,'browser.json'),JSON.stringify({url,names,canonicalWrites:0,controlledReadInterception:true},null,2)+'\n');
console.log('PASS canonical English and Arabic desktop and Arabic mobile, controlled review, conversions, opening and movement attribution.');
