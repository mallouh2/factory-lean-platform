-- Execute the installed pooled receipt path in a synthetic factory and roll back.
begin;
set local statement_timeout = '30s';
set local lock_timeout = '5s';

do $guard$
begin
  if inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 29719
    or current_database() <> 'factory_lean_quality_local'
    or lower(replace(current_setting('data_directory'), chr(92), '/')) <> 'd:/factorylean/preview/review-20261108/data'
  then raise exception 'Expected the canonical preview database'; end if;
end $guard$;

create function pg_temp.sale(f uuid, p uuid, due timestamptz) returns uuid language plpgsql as $$
declare sale uuid; line uuid;
begin
  sale := public.create_sales_order(f, jsonb_build_object('requested_delivery',due,
    'lines',jsonb_build_array(jsonb_build_object('product_id',p,'quantity',30,'unit','meter'))),gen_random_uuid());
  perform public.approve_sales_order(f,sale,gen_random_uuid());
  select id into strict line from public.sales_order_lines where factory_id=f and order_id=sale;
  return line;
end $$;

create function pg_temp.reserved(f uuid, line uuid) returns numeric language sql stable as $$
  select coalesce((select quantity from public.finished_goods_reservations where factory_id=f and line_id=line),0)
$$;

do $checks$
declare
  x jsonb := mp_test.fixture('aps-allocation-audit-' || gen_random_uuid());
  f uuid := (x->>'factory')::uuid;
  plain uuid; partial uuid; ranked uuid; priorities uuid; planned uuid := (x->>'product')::uuid;
  first_line uuid; later_line uuid; earlier_line uuid; future_line uuid; partial_line uuid;
  higher_line uuid; lower_line uuid; future_item uuid; priority_undated uuid; ledger uuid;
  protected jsonb; protected_factory uuid; protected_product uuid; protected_line uuid; protected_item uuid; approved_plan jsonb;
  receipt uuid := gen_random_uuid(); received uuid; order_id uuid;
  clock_base timestamptz := clock_timestamp();
  corrected boolean := to_regprocedure('private.sales_receipt_priority(uuid,uuid)') is not null;
begin
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'AUDIT-PLAIN','Uncovered','meter','meter','EXTERNAL') returning id into plain;
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'AUDIT-PARTIAL','Partially covered','meter','meter','EXTERNAL') returning id into partial;
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'AUDIT-RANKED','Deadline ordering','meter','meter','EXTERNAL') returning id into ranked;
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'AUDIT-PRIORITIES','Customer priority','meter','meter','EXTERNAL') returning id into priorities;

  first_line := pg_temp.sale(f,plain,clock_base + interval '2 days');
  received := public.receive_warehouse_stock(f,plain,'finished','meter',15,'external_receipt','','',receipt);
  if received is distinct from public.receive_warehouse_stock(f,plain,'finished','meter',15,'external_receipt','','',receipt)
    or pg_temp.reserved(f,first_line) <> 15
    or not exists (select 1 from public.finished_goods_balances where factory_id=f and product_id=plain and on_hand=15 and reserved=15)
  then raise exception 'Uncovered receipt or retry did not conserve quantity'; end if;
  select sl.order_id into strict order_id from public.sales_order_lines sl where sl.id=first_line;
  begin
    perform public.dispatch_sales_quantity(f,order_id,first_line,15,gen_random_uuid());
    raise exception 'Incomplete whole shipment unexpectedly accepted';
  exception when others then if sqlerrm <> 'fulfillment_hold' then raise; end if;
  end;
  raise notice 'Uncovered 30 + receipt 15: expected 15 reserved, actual 15; guarded retry and no partial dispatch';

  partial_line := pg_temp.sale(f,partial,clock_base + interval '2 days');
  perform public.receive_warehouse_stock(f,partial,'finished','meter',20,'external_receipt','','',gen_random_uuid());
  perform public.receive_warehouse_stock(f,partial,'finished','meter',15,'external_receipt','','',gen_random_uuid());
  if pg_temp.reserved(f,partial_line) <> 30
    or not exists (select 1 from public.finished_goods_balances where factory_id=f and product_id=partial and on_hand=35 and reserved=30)
  then raise exception 'Partially covered receipt over-allocated'; end if;
  raise notice '30 required, 20 physically covered, receipt 15: expected and actual +10 reserved, 5 free';

  future_line := pg_temp.sale(f,planned,clock_base + interval '2 days');
  select o.id into strict future_item from public.sales_incoming_allocations a join public.production_orders o on o.id=a.item_id
    where a.factory_id=f and a.line_id=future_line and a.quantity=30 and o.status='planned' and o.line_id is null and o.actual_start is null;
  receipt:=gen_random_uuid();
  ledger:=public.receive_warehouse_stock(f,planned,'finished','meter',15,'external_receipt','','',receipt);
  if corrected then
    if public.receive_warehouse_stock(f,planned,'finished','meter',15,'external_receipt','','',receipt)<>ledger
      or pg_temp.reserved(f,future_line)<>15
      or not exists(select 1 from public.production_orders where id=future_item and target_quantity=15 and status='planned')
      or not exists(select 1 from public.sales_incoming_allocations where item_id=future_item and quantity=15 and received_quantity=0 and released_quantity=15)
      or (select count(*) from public.fulfillment_commands where factory_id=f and operation='APS_RECEIPT_RECONCILIATION'
        and result_id=future_item and payload->>'receipt'=ledger::text)<>1
      or not exists(select 1 from public.finished_goods_balances where factory_id=f and product_id=planned and on_hand=15 and reserved=15)
    then raise exception 'Physical receipt did not reconcile exactly 15 m once'; end if;
    perform public.receive_warehouse_stock(f,planned,'finished','meter',16,'external_receipt','','',gen_random_uuid());
    if pg_temp.reserved(f,future_line)<>30
      or not exists(select 1 from public.production_orders where id=future_item and status='cancelled')
      or not exists(select 1 from public.sales_incoming_allocations where item_id=future_item and quantity=0 and released_quantity=30)
      or not exists(select 1 from public.finished_goods_balances where factory_id=f and product_id=planned and on_hand=31 and reserved=30)
    then raise exception 'Final receipt did not retire the unscheduled requirement and conserve the surplus'; end if;
    raise notice 'PASS 30 m future-only: first receipt reserves 15 and reduces requirement to 15; next reserves 15, retires work, leaves 1 free';
  elsif pg_temp.reserved(f,future_line) <> 0
    or not exists (select 1 from public.finished_goods_balances where factory_id=f and product_id=planned and on_hand=15 and reserved=0)
  then raise exception 'Installed pooled receipt did not reproduce the future-coverage result'; end if;

  later_line := pg_temp.sale(f,ranked,clock_base + interval '3 days');
  earlier_line := pg_temp.sale(f,ranked,clock_base + interval '1 day');
  -- Force distinct creation timestamps even on a fast host. Both lines have equal priority.
  update public.sales_orders s set created_at=clock_base - interval '1 minute'
    where exists (select 1 from public.sales_order_lines l where l.id=later_line and l.order_id=s.id);
  perform public.receive_warehouse_stock(f,ranked,'finished','meter',15,'external_receipt','','',gen_random_uuid());
  if corrected then
    if pg_temp.reserved(f,later_line)<>0 or pg_temp.reserved(f,earlier_line)<>15
    then raise exception 'Earlier equal-priority deadline did not win'; end if;
    raise notice 'PASS 15 m goes to earlier deadline at equal priority despite the older competing order';
    lower_line:=pg_temp.sale(f,priorities,clock_base + interval '1 day');
    higher_line:=pg_temp.sale(f,priorities,clock_base + interval '3 days');
    priority_undated:=pg_temp.sale(f,priorities,null);
    insert into public.production_requests(factory_id,code,name,priority,request_type,sales_order_line_id)
      values(f,'','Fixture priority','high','SALES_PRODUCTION',higher_line),
            (f,'','Fixture undated priority','high','SALES_PRODUCTION',priority_undated);
    perform public.receive_warehouse_stock(f,priorities,'finished','meter',15,'external_receipt','','',gen_random_uuid());
    if pg_temp.reserved(f,higher_line)<>15 or pg_temp.reserved(f,lower_line)<>0 or pg_temp.reserved(f,priority_undated)<>0
    then raise exception 'Higher priority or dated-before-undated ordering failed'; end if;
    raise notice 'PASS higher priority wins across deadlines, dated wins within equal priority';

    protected:=mp_test.fixture('aps-scheduled-protection-'||gen_random_uuid());
    protected_factory:=(protected->>'factory')::uuid;
    protected_product:=(protected->>'product')::uuid;
    perform public.configure_working_calendar(protected_factory,127,'00:00','23:59');
    protected_line:=pg_temp.sale(protected_factory,protected_product,clock_base + interval '3 days');
    select item_id into strict protected_item from public.sales_incoming_allocations
      where factory_id=protected_factory and line_id=protected_line;
    perform public.plan_product_item(protected_factory,protected_item,(protected->>'line')::uuid,clock_base + interval '2 days');
    select to_jsonb(o) into strict approved_plan from public.production_orders o where id=protected_item;
    perform public.receive_warehouse_stock(protected_factory,protected_product,'finished','meter',15,'external_receipt','','',gen_random_uuid());
    if pg_temp.reserved(protected_factory,protected_line)<>0
      or (select to_jsonb(o) from public.production_orders o where id=protected_item) is distinct from approved_plan
      or not exists(select 1 from public.sales_incoming_allocations where item_id=protected_item and line_id=protected_line and quantity=30)
      or not exists(select 1 from public.finished_goods_balances where factory_id=protected_factory and product_id=protected_product and on_hand=15 and reserved=0)
    then raise exception 'Existing approved schedule or protected incoming was changed'; end if;
    raise notice 'PASS scheduled 30 m remains unchanged; 15 m left available for authorized planning review';
  elsif pg_temp.reserved(f,later_line)<>15 or pg_temp.reserved(f,earlier_line)<>0 then
    raise exception 'Baseline did not reproduce age-biased ordering';
  end if;
end $checks$;

rollback;
