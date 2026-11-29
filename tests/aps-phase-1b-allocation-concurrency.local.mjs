import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';

const root = 'D:/FactoryLean/Preview/review-20261108';
const {context} = JSON.parse(readFileSync(`${root}/runtime.json`,'utf8').replace(/^\ufeff/,''));
const {factory, owner} = context;
assert.match(factory,/^[a-f0-9-]{36}$/);
assert.match(owner,/^[a-f0-9-]{36}$/);
const tag = `aps-reserve-${randomUUID().slice(0,8)}`;
const args = ['-X','-qAt','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d','factory_lean_quality_local'];

function session(label) {
  const child = spawn(`${root}/pgsql/bin/psql.exe`,args,{env:{...process.env,PGAPPNAME:`${tag}-${label}`},windowsHide:true});
  const connection = {child, out:'', err:'', done:once(child,'close').then(([status]) => status)};
  child.stdout.on('data', data => connection.out += data);
  child.stderr.on('data', data => connection.err += data);
  child.stdin.on('error', () => {});
  return connection;
}

async function query(sql) {
  const connection = session('read');
  connection.child.stdin.end(sql);
  assert.equal(await connection.done,0,connection.err);
  return connection.out.trim();
}

async function waitFor(check) {
  for (let i=0; i<65; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve,80));
  }
  throw Error('Expected reservation or lock was not observed');
}

assert.equal(await query("select current_database(),inet_server_addr(),inet_server_port(),current_setting('data_directory');"),
  'factory_lean_quality_local|127.0.0.1|29719|D:/FactoryLean/Preview/review-20261108/data');
const product = await query(`select product_id from public.production_orders where factory_id='${factory}' and code='PO-0001207';`);
assert.match(product,/^[a-f0-9-]{36}$/);
const state = `select jsonb_build_array(b.on_hand,b.reserved,private.output_stock_free(b.factory_id,b.product_id,b.unit),
  (select count(*) from public.finished_goods_movements where factory_id=b.factory_id and product_id=b.product_id),
  (select count(*) from public.sales_orders where factory_id=b.factory_id),
  (select jsonb_agg(to_jsonb(o) order by o.code) from public.production_orders o
    where o.factory_id=b.factory_id and o.code in ('PO-0001199','PO-0001205')),
  (select jsonb_agg(to_jsonb(a) order by a.id) from public.sales_incoming_allocations a
    where a.factory_id=b.factory_id and a.item_id in (select id from public.production_orders
      where factory_id=b.factory_id and code in ('PO-0001199','PO-0001205'))))
  from public.finished_goods_balances b where (b.factory_id,b.product_id,b.unit)=('${factory}','${product}','meter');`;
const before = await query(state);
const [onHand, reserved, free] = JSON.parse(before);
assert.ok(free > 0 && free <= onHand-reserved);
const testReceipt = process.argv.includes('--receipt');
const testExisting = process.argv.includes('--existing');

function attempt() {
  if (testExisting) return `begin; set local statement_timeout='18s';
    set local request.jwt.claim.sub='${owner}'; set local request.jwt.claim.role='authenticated';
    do $attempt$ declare key uuid:=gen_random_uuid(); begin
      perform public.aps_reconcile_existing_stock('${factory}','${product}','meter',${free},key);
      perform public.aps_reconcile_existing_stock('${factory}','${product}','meter',${free},key);
      if not exists(select 1 from public.finished_goods_balances b where (b.factory_id,b.product_id,b.unit)=('${factory}','${product}','meter')
        and b.on_hand=${onHand} and b.reserved=${reserved+free})
        or (select count(*) from public.fulfillment_commands where factory_id='${factory}' and operation='APS_EXISTING_STOCK_RECONCILIATION'
          and payload->>'availability_event'=key::text)<>1
      then raise exception 'Existing-stock reservation or retry did not conserve stock'; end if;
      begin
        perform public.aps_reconcile_existing_stock('${factory}','${product}','meter',${free},gen_random_uuid());
        raise exception 'Duplicate request with stale expected availability succeeded';
      exception when others then if sqlerrm<>'warehouse_stock_changed' then raise;end if;
      end;
      raise notice 'RESERVATION_READY';
    end $attempt$;`;
  if (testReceipt) return `begin; set local statement_timeout='18s';
    set local request.jwt.claim.sub='${owner}'; set local request.jwt.claim.role='authenticated';
    do $attempt$ declare key uuid:=gen_random_uuid(); credit uuid; active_before jsonb; begin
      select to_jsonb(o) into strict active_before from public.production_orders o where factory_id='${factory}' and code='PO-0001205';
      credit:=public.receive_warehouse_stock('${factory}','${product}','finished','meter',10,'external_receipt','','',key);
      if credit is distinct from public.receive_warehouse_stock('${factory}','${product}','finished','meter',10,'external_receipt','','',key)
        or not exists(select 1 from public.production_orders where factory_id='${factory}' and code='PO-0001199' and target_quantity=9.5)
        or (select to_jsonb(o) from public.production_orders o where factory_id='${factory}' and code='PO-0001205') is distinct from active_before
        or not exists(select 1 from public.finished_goods_balances b where (b.factory_id,b.product_id,b.unit)=('${factory}','${product}','meter')
          and b.on_hand=${onHand+10} and b.reserved=${reserved+10} and b.on_hand-b.reserved=${free})
        or (select count(*) from public.fulfillment_commands where factory_id='${factory}' and operation='APS_RECEIPT_RECONCILIATION' and payload->>'receipt'=credit::text)<>1
      then raise exception 'Receipt race violated the new-stock budget, priority, retry, or active-order protection'; end if;
      raise notice 'RESERVATION_READY';
    end $attempt$;`;
  return `begin; set local statement_timeout='18s';
    set local request.jwt.claim.sub='${owner}'; set local request.jwt.claim.role='authenticated';
    do $attempt$ declare sale uuid; line uuid; key uuid:=gen_random_uuid(); begin
      sale:=public.create_sales_order('${factory}',jsonb_build_object('customer_reference','Rollback reservation race',
        'lines',jsonb_build_array(jsonb_build_object('product_id','${product}','unit','meter','quantity',${free}))),gen_random_uuid());
      perform public.approve_sales_order('${factory}',sale,key);
      perform public.approve_sales_order('${factory}',sale,key);
      select id into strict line from public.sales_order_lines where order_id=sale;
      if not exists(select 1 from public.finished_goods_reservations r where r.line_id=line and r.quantity=${free})
        or not exists(select 1 from public.finished_goods_balances b
          where (b.factory_id,b.product_id,b.unit)=('${factory}','${product}','meter') and b.on_hand=${onHand} and b.reserved=${reserved+free})
      then raise exception 'Unexpected reservation or inventory quantity'; end if;
      raise notice 'RESERVATION_READY';
    end $attempt$;`;
}

const first = session('first');
const second = session('second');
try {
  first.child.stdin.write(attempt() + '\n');
  await waitFor(() => first.err.includes('RESERVATION_READY'));
  second.child.stdin.end(attempt() + '\nrollback;\n');
  await waitFor(async () => (await query(`select r.wait_event_type from pg_stat_activity r
    join pg_stat_activity w on w.pid=any(pg_blocking_pids(r.pid))
    where r.application_name='${tag}-second' and w.application_name='${tag}-first';`)) === 'Lock');
  first.child.stdin.end('rollback;\n');
  assert.equal(await first.done,0,first.err);
  assert.equal(await second.done,0,second.err);
  assert.ok(second.err.includes('RESERVATION_READY'));
  assert.equal(await query(state),before);
  console.log(testExisting
    ? 'PASS competing existing-stock commands serialized, retried once, rejected stale availability, and rolled back.'
    : testReceipt
    ? 'PASS concurrent receipts serialized, each retry posted once, active work and old stock were protected, and both transactions rolled back.'
    : `PASS competing Sales reservations serialized for ${free} m of pooled stock, retries reserved once, and both transactions rolled back.`);
} finally {
  for (const connection of [first,second]) if (connection.child.exitCode === null) connection.child.kill();
}
