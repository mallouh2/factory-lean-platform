import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

const pg = 'D:/FactoryLean/Preview/review-20261108/pgsql/bin/psql.exe';
const args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
  '-p', '29719', '-U', 'quality_fixture', '-d', 'factory_lean_quality_local'];
const tag = 'dispatch-integrity-' + randomUUID().slice(0, 8);
const factory = '74c49f46-08fc-4608-9b1f-50b3fb7c8ab5';
const order = '572b5d8a-30f8-4964-a44d-0fbf6131ad05';
const line = '8566973e-d69b-4a79-8df8-7ac7225fd3dc';
const actor = '8aefbd66-278b-40b3-917f-f5a6b3e1347f';

function session(name) {
  const child = spawn(pg, args, { env: { ...process.env, PGAPPNAME: tag + '-' + name }, windowsHide: true });
  const connection = { child, out: '', err: '', done: once(child, 'close').then(([status]) => status) };
  child.stdout.on('data', value => connection.out += value);
  child.stderr.on('data', value => connection.err += value);
  child.stdin.on('error', () => {});
  return connection;
}

async function query(statement) {
  const connection = session('observer');
  connection.child.stdin.end(statement);
  assert.equal(await connection.done, 0, connection.err);
  return connection.out.trim();
}

async function waitFor(check) {
  for (let i = 0; i < 45; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw Error('The expected database lock or shipment was not observed');
}

const start = `begin; set local statement_timeout='18s';
  set local request.jwt.claim.sub='${actor}'; set local request.jwt.claim.role='authenticated';`;
const snapshot = `select json_build_array(l.dispatched_quantity, l.quantity-l.dispatched_quantity,
  r.quantity,b.on_hand,(select count(*) from public.finished_goods_movements m
  where m.sales_line_id=l.id and m.kind='dispatch'))
  from public.sales_order_lines l join public.finished_goods_reservations r on r.line_id=l.id
  join public.finished_goods_balances b on (b.factory_id,b.product_id,b.unit)=(l.factory_id,l.product_id,l.unit)
  where l.id='${line}' and l.factory_id='${factory}';`;

const identity = await query("select current_database(),inet_server_addr(),inet_server_port(),current_setting('data_directory');");
assert.equal(identity, 'factory_lean_quality_local|127.0.0.1|29719|D:/FactoryLean/Preview/review-20261108/data');
const before = await query(snapshot);
const [previousDelivered, remaining, reserved, onHand, previousMovements] = JSON.parse(before);
assert.ok(remaining > 0 && remaining === reserved && onHand >= remaining);

function attempt(pooled) {
  const key = randomUUID();
  const call = pooled
    ? `public.dispatch_sales_quantity('${factory}','${order}','${line}',${remaining},'${key}')`
    : `public.dispatch_sales_order('${factory}','${order}',null,'${key}')`;
  return `do $attempt$ declare result uuid; begin
    result:=${call};
    if result is distinct from ${call} then raise exception 'Dispatch replay changed result';end if;
    if (select dispatched_quantity from public.sales_order_lines where id='${line}')<>${previousDelivered + remaining}
      or (select count(*) from public.finished_goods_movements
          where sales_line_id='${line}' and kind='dispatch')<>${previousMovements + 1}
      or (select b.on_hand from public.finished_goods_balances b join public.sales_order_lines l
          on (l.factory_id,l.product_id,l.unit)=(b.factory_id,b.product_id,b.unit)
          where l.id='${line}')<>${onHand - remaining}
    then raise exception 'The command did not deduct exactly one remaining shipment';end if;
    begin
      perform public.dispatch_sales_quantity('${factory}','${order}','${line}',${remaining},gen_random_uuid());
      raise exception 'A fresh key duplicated the shipment';
    exception when others then if sqlerrm<>'fulfillment_state' then raise;end if;end;
    raise notice 'DISPATCH_READY';
  end $attempt$;`;
}

const writer = session('pooled');
const contender = session('normal');
try {
  writer.child.stdin.write(start + '\n' + attempt(true) + '\n');
  await waitFor(() => {
    if (writer.child.exitCode !== null) throw Error(writer.err);
    return writer.err.includes('DISPATCH_READY');
  });
  contender.child.stdin.end(start + '\n' + attempt(false) + '\nrollback;\n');
  await waitFor(async () => (await query(`select r.wait_event from pg_stat_activity r
    join pg_stat_activity w on w.pid=any(pg_blocking_pids(r.pid))
    where r.application_name='${tag}-normal' and w.application_name='${tag}-pooled';`)) === 'advisory');
  writer.child.stdin.end('rollback;\n');
  assert.equal(await writer.done, 0, writer.err);
  assert.equal(await contender.done, 0, contender.err);
  assert.ok(contender.err.includes('DISPATCH_READY'));
  assert.equal(await query(snapshot), before);
  console.log('PASS normal dispatch waited for the pooled dispatch on the same order. Each transaction deducted once, retries were idempotent, and both transactions rolled back.');
} finally {
  for (const connection of [writer, contender]) {
    if (connection.child.exitCode === null) connection.child.kill();
  }
}
