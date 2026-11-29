// Canonical local preview. The scalability fixture only overrides one browser's read response.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH ||
  'C:/Users/Temp/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const root = 'D:/FactoryLean/Preview/review-20261108';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
const config = read(`${root}/runtime.json`);
assert.equal(config.marker, 'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost, '127.0.0.1');
assert.equal(config.applicationPort, 29721);
const owner = read(`${root}/local-credentials.json`).accounts.find(account => account.id === config.context.owner);
assert.ok(owner);
const en = read('src/locales/en.json');
const ar = read('src/locales/ar.json');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-lean-history-layout-'));
const base = 'http://127.0.0.1:29721';
const browser = await chromium.launch({ channel: 'msedge', headless: true });

try {
  const context = await browser.newContext({viewport: {width: 1440, height: 900}});
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/?view=productionHistory`);
  await page.locator('input[name=email]').fill(owner.email);
  await page.locator('input[name=password]').fill(owner.password);
  await page.locator('form button.primary').click();
  await page.locator('.production-history').waitFor({timeout: 60000});
  if (await page.locator('html').getAttribute('lang') === 'ar') await page.getByRole('button', {name: 'English', exact: true}).click();
  await page.getByRole('button', {name: `${en.historyFilterColumn} ${en.historyOrder}`, exact: true}).click();
  const filter = page.locator('.history-column-popover:popover-open');
  await filter.getByRole('searchbox').fill('07');
  const option = filter.getByRole('option', {name: 'PO-0001207', exact: true});
  await option.waitFor({state: 'attached'});
  const historyResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/production-history' && url.searchParams.has('order');
  });
  await filter.locator('select[multiple]').selectOption({value: await option.getAttribute('value')});
  await filter.getByRole('button', {name: en.historyApply, exact: true}).click();
  const filtered = await historyResponse;
  assert.ok(filtered.ok(), `History response ${filtered.status()}`);
  const completed = await filtered.json();
  assert.ok(completed.rows.length);
  assert.ok(completed.rows.every(row => row.item_code === 'PO-0001207' && row.request_code === 'PO-0001206'));
  const factory = new URL(filtered.url()).searchParams.get('factory');
  const get = async (endpoint, extra) => {
    const response = await page.request.get(`${base}/api/${endpoint}?` + new URLSearchParams({factory,...extra}));
    assert.ok(response.ok(), `${endpoint} response ${response.status()}`);
    return response.json();
  };
  assert.deepEqual((await get('production-history',{field:'order',search:'PO-0001206'})).rows,[]);
  const active = (await get('production-history',{field:'order',search:'PO-0001205'})).rows;
  const searchOrders = (search, page=1) => get('production-history',{field:'order',search,values_page:String(page)});
  for (const term of ['07','207','1207','0001207','PO-0001207','po-0001207','  1207  ','0012']) {
    const matches = await searchOrders(term);
    assert.ok(matches.rows.some(row=>row.name==='PO-0001207'), `Search missed PO-0001207 for ${term}`);
  }
  assert.deepEqual(await searchOrders('no-such-po'),{rows:[],total:0});
  const firstMatching = await searchOrders('PO-');
  const nextMatching = await searchOrders('PO-',2);
  assert.equal(firstMatching.total,nextMatching.total);
  assert.equal(nextMatching.rows.length,Math.max(0,Math.min(firstMatching.total-50,50)));
  assert.ok(!nextMatching.rows.some(row=>firstMatching.rows.some(first=>first.id===row.id)));
  assert.equal(active[0]?.name,'PO-0001205');
  const activeHistory = await get('production-history',{order:active[0].id});
  assert.ok(activeHistory.rows.length && activeHistory.rows.every(row => row.item_code === 'PO-0001205'));
  const activeDemand = await get('fulfillment',{mode:'combined',detail:'1',item:active[0].id,entry:activeHistory.rows[0].id});
  assert.equal(activeDemand.reference,'PO-0001205');
  assert.ok(activeDemand.demands.filter(row => row.sales).length >= 2);
  const standalone = (await get('production-history',{field:'order',search:'PO-0000292'})).rows;
  const multiple = await get('production-history',{order:standalone[0].id});
  assert.equal(multiple.total,3);
  assert.equal(new Set(multiple.rows.map(row => row.id)).size,3);
  assert.ok(multiple.rows.every(row => row.item_code === 'PO-0000292'));
  const transferOrder = (await get('production-history',{field:'order',search:'PO-0000489'})).rows[0];
  const transfer = await get('plan-actual',{item:transferOrder.id});
  assert.equal(transfer.order.code,'PO-0000489');
  assert.equal(new Set(transfer.history.map(run=>run.line_id)).size,2);
  const quality = await get('quality',{mode:'board',order:'PO-0001207'});
  assert.ok(quality.rows.length && quality.rows.every(row => row.item_code === 'PO-0001207'));
  assert.deepEqual((await get('quality',{mode:'board',order:'PO-0001206'})).rows,[]);
  const received = await get('manufactured-output',{mode:'receiving',target:'4bd2c1cd-953d-4ab4-8d97-08fbd0eef9da'});
  const receipt = received.rows.find(row => row.id==='4bd2c1cd-953d-4ab4-8d97-08fbd0eef9da');
  assert.equal(receipt?.order,'PO-0001207');
  assert.equal(receipt.groups.reduce((total, group) => total + Number(group.received), 0),15);
  const exported = await page.request.post(`${base}/api/table-export`, {
    data:{factory,dataset:'production-history',filters:{order:completed.rows[0].order_id},format:'print',language:'en'},
    headers:{origin:base},
  });
  assert.ok(exported.ok(),`History export ${exported.status()} ${await exported.text().then(body => exported.ok() ? '' : body)}`);
  const print = await exported.text();
  assert.match(print,/PO-0001207/);
  assert.doesNotMatch(print,/PO-0001206/);

  const dialog = page.locator('dialog.history-v2-details');
  const combined = dialog.locator('.aps-combined-history');
  const breakdown = combined.locator('.aps-history-breakdown > summary');
  const open = async words => {
    const rows = page.locator('.history-desktop tbody tr');
    await rows.filter({hasText: 'PO-0001207'}).first().click();
    await page.getByRole('button', {name: words.historyActions + ' ▾', exact: true}).click();
    await page.getByRole('menuitem', {name: words.historyViewDetails, exact: true}).click();
    await combined.waitFor();
  };
  const checkLayout = async (width, direction) => {
    const layout = await dialog.evaluate(element => {
      const scroller = element.querySelector('.history-details-body');
      const cards = [...element.querySelectorAll('.aps-history-card')];
      return {width: Math.round(element.getBoundingClientRect().width), direction: getComputedStyle(element).direction,
        fits: scroller.scrollWidth === scroller.clientWidth,
        nested: [...scroller.querySelectorAll('*')].filter(node => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight).length,
        wraps: [...element.querySelectorAll('.aps-history-reference,.history-details-reference')].some(node =>
          getComputedStyle(node).whiteSpace !== 'nowrap' || node.getClientRects().length !== 1),
        clipsCard: cards.some(card => card.scrollWidth > card.clientWidth + 1)};
    });
    assert.deepEqual(layout, {width, direction, fits:true, nested:0, wraps:false, clipsCard:false});
  };
  const isCombined = response => {
    const url = new URL(response.url());
    return url.pathname === '/api/fulfillment' && url.searchParams.has('entry') && url.searchParams.get('mode') === 'combined';
  };
  const pending = page.waitForResponse(isCombined);
  await open(en);
  const response = await pending;
  assert.ok(response.ok());
  const live = await response.json();
  assert.equal(live.reference, 'PO-0001207');
  await breakdown.click();
  const customer = combined.locator('.aps-history-card').first();
  await customer.locator('summary').click();
  const demand = live.demands.find(row => row.sales);
  const sales = live.salesLines[demand.id];
  const original = live.original.find(row => row.sales_line_id === demand.id);
  assert.ok(sales.customer.includes('Customer C'));
  const values = node => node.locator('dd').allTextContents();
  const qty = value => `${value} ${en.meterShort}`;
  assert.equal(await combined.locator('.aps-history-target bdi').textContent(), qty(15));
  assert.deepEqual(await combined.locator('.aps-history-stage-value>bdi').allTextContents(), [15, 15, 15, 0].map(qty));
  assert.deepEqual(await combined.locator('.aps-history-share').allTextContents(), ['100%', '100%', '100%', '0%']);
  assert.deepEqual(await values(combined.locator('.aps-history-receipt')), ['5 '+en.meterShort+' · 33.3% of receipt', '10 '+en.meterShort+' · 66.7% of receipt']);
  assert.deepEqual(await combined.locator('.aps-history-stages .aps-history-track,.aps-history-receipt .aps-history-track').evaluateAll(
    nodes => nodes.map(node => node.getBoundingClientRect().height)), [18,18,18,18,18]);
  const contrasts = await combined.locator('.aps-history-fill').evaluateAll(nodes => {
    function luminance(color) {
      const rgb = color.match(/\d+/g).slice(0, 3).map(value => Number(value) / 255);
      const [r, g, b] = rgb.map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return .2126*r + .7152*g + .0722*b;
    }
    return nodes.map(node =>
      (luminance(getComputedStyle(node.parentElement).backgroundColor) + .05) /
      (luminance(getComputedStyle(node).backgroundColor) + .05));
  });
  assert.ok(contrasts.every(ratio => ratio >= 3), JSON.stringify(contrasts));
  assert.deepEqual(await combined.locator('.aps-history-receipt .aps-history-fill').evaluateAll(nodes =>
    nodes.map(node => Math.round(parseFloat(node.style.width)))), [33, 67]);
  assert.deepEqual(await values(customer), [qty(original.demand_quantity_at_creation),
    qty(Number(sales.quantity) - Number(sales.delivered)), qty(sales.delivered), qty(sales.reserved),
    qty(Number(sales.quantity) - Number(sales.delivered) - Number(sales.reserved)), demand.source, qty(demand.quantity),
    new Intl.DateTimeFormat('en', {timeZone: 'Asia/Qatar', dateStyle: 'medium', timeStyle: 'short'}).format(new Date(demand.deadline)),
    en['priority_' + original.priority], qty(demand.warehouse_allocated), qty(demand.incoming ?? 0)]);
  assert.deepEqual(await customer.locator('.aps-history-fill').evaluateAll(nodes =>
    nodes.map(node => Math.round(parseFloat(node.style.width)))), [0, 17, 83]);
  assert.ok((await customer.innerText()).includes(sales.customer));
  assert.ok((await customer.innerText()).includes(demand.sales));
  const stock = live.demands.find(row => !row.sales);
  assert.ok((await combined.locator('.aps-history-card').last().innerText()).includes(stock.source));
  assert.equal((await values(combined.locator('.aps-history-card').last())).at(-1), qty(stock.quantity));
  assert.equal(await combined.locator('.aps-history-pool bdi').textContent(), qty(live.availableStock));
  const inventory = combined.locator('.aps-history-inventory');
  assert.equal(Number(live.availableStock),0);
  assert.equal(await inventory.locator('.aps-history-inventory-detail').count(),0);
  assert.equal(Number(sales.reserved),5);
  assert.equal(Number(sales.quantity)-Number(sales.delivered)-Number(sales.reserved),25);
  assert.ok(await combined.getByRole('heading',{name:/Allocation at time of receipt/}).isVisible());
  assert.ok(await combined.getByText('Added to shared inventory at receipt',{exact:true}).isVisible());
  const inventoryResponse = page.waitForResponse(result=>new URL(result.url()).pathname==='/api/warehouse-inventory');
  await inventory.locator('summary').first().click();
  const stockResponse=await inventoryResponse;
  assert.ok(stockResponse.ok());
  const currentStock=await stockResponse.json();
  assert.deepEqual([currentStock.summary.on_hand,currentStock.summary.reserved,currentStock.summary.available].map(Number),[21,21,0]);
  const reservations = inventory.locator('.warehouse-reservations article');
  const customerA=reservations.filter({hasText:'SO-0000286'});
  const customerC=reservations.filter({hasText:'SO-0000287'});
  assert.match(await customerA.innerText(),/\b16\b/);
  assert.match(await customerC.innerText(),/\b5\b/);
  assert.match(await inventory.locator('.aps-history-inventory-detail>p').innerText(),/priority, delivery deadline, and order age/);
  await checkLayout(1080, 'ltr');
  await page.screenshot({path:path.join(output,'live-inventory-en.png')});
  await inventory.locator('summary').first().click();
  await checkLayout(1080, 'ltr');
  await page.screenshot({path: path.join(output, 'live-en-desktop.png')});
  await dialog.getByRole('button', {name: 'العربية', exact: true}).click();
  await page.waitForFunction(() => document.documentElement.dir === 'rtl');
  await checkLayout(1080, 'rtl');
  await page.screenshot({path: path.join(output, 'live-ar-desktop.png')});
  await page.setViewportSize({width: 390, height: 844});
  await checkLayout(390, 'rtl');
  await inventory.locator('summary').first().click();
  await inventory.locator('.warehouse-reservations').waitFor();
  await checkLayout(390, 'rtl');
  assert.ok((await inventory.locator('.aps-history-inventory-detail').innerText()).includes('إجمالي المخزون الفعلي'));
  await page.screenshot({path:path.join(output,'live-inventory-ar-mobile.png')});
  await inventory.locator('summary').first().click();
  await page.screenshot({path: path.join(output, 'live-ar-mobile.png')});
  await dialog.getByRole('button', {name: ar.close, exact: true}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByRole('button',{name:ar.historyFilters+' ▾',exact:true}).click();
  await filter.locator('select').first().selectOption('order');
  await filter.getByRole('searchbox').fill(' 207 ');
  await filter.getByRole('option',{name:'PO-0001207',exact:true}).waitFor({state:'attached'});
  assert.equal(await filter.locator('select[multiple]').inputValue(),await option.getAttribute('value'));
  await filter.getByRole('button',{name:ar.close,exact:true}).click();
  await page.setViewportSize({width: 1440, height: 900});

  const fixture = structuredClone(live);
  fixture.demands = Array.from({length: 10}, (_, index) => ({...demand, id: `fixture-${index}`, sales: `SO-FIXTURE-${index + 1}`, source: `PO-REQ-${index + 1}`}));
  fixture.original = fixture.demands.map(row => ({...original, sales_line_id: row.id}));
  fixture.salesLines = Object.fromEntries(fixture.demands.map((row, index) => [row.id,
    {...sales, customer: `عميل اختبار ${index + 1} · Layout review customer`} ]));
  await page.route('**/api/fulfillment?**', route => isCombined(route.request()) ? route.fulfill({json:fixture}) : route.fallback());
  await open(ar);
  await breakdown.click();
  assert.equal(await combined.locator('.aps-history-card').count(), 10);
  assert.equal(await combined.locator(':scope > dl.aps-history-stages').count(), 1);
  assert.equal(await combined.locator('.aps-history-allocation[open]').count(), 0);
  await checkLayout(1080, 'rtl');
  await page.setViewportSize({width: 390, height: 844});
  await combined.locator('.aps-history-card').last().locator('summary').click();
  await checkLayout(390, 'rtl');
  assert.ok(await dialog.locator('.history-details-body').evaluate(node => node.scrollTop > 0));
  assert.ok(await dialog.getByRole('button', {name: ar.close, exact: true}).isVisible());
  await page.screenshot({path: path.join(output, 'fixture-ar-mobile.png')});
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({live:live.reference, active:activeDemand.reference, activeCustomers:activeDemand.demands.filter(row=>row.sales).length, standalone:multiple.total, transferLines:new Set(transfer.history.map(run=>run.line_id)).size, minBarContrast:Math.min(...contrasts).toFixed(2), sales:demand.sales, source:demand.source, replenishment:stock.source,
    recorded:live.order.item.produced_quantity, received:live.received, allocated:demand.warehouse_allocated,
    reserved:sales.reserved, delivered:demand.customer_delivered, fixture:10, screenshots:output}));
} finally {
  await browser.close();
}
