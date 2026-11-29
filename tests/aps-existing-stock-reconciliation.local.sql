-- Canonical local only. Roll back both the demonstration equivalent and the
-- synthetic reservation-release and adjustment scenarios.
begin;
set local statement_timeout='35s';
set local lock_timeout='5s';

do $guard$
begin
  if inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 29719
    or current_database()<>'factory_lean_quality_local'
    or lower(replace(current_setting('data_directory'),chr(92),'/'))<>'d:/factorylean/preview/review-20261108/data'
  then raise exception 'Expected the canonical local preview database'; end if;
end $guard$;

create function pg_temp.check_existing(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception '%',label; end if;
end $$;

create function pg_temp.stock_sale(f uuid,p uuid,q numeric,due timestamptz) returns uuid language plpgsql as $$
declare sale uuid;
begin
  sale:=public.create_sales_order(f,jsonb_build_object('requested_delivery',due,'lines',jsonb_build_array(
    jsonb_build_object('product_id',p,'unit','meter','quantity',q))),gen_random_uuid());
  perform public.approve_sales_order(f,sale,gen_random_uuid());
  return sale;
end $$;

do $demo$
declare
  f constant uuid:='7e38d4d2-bbe8-497e-877b-fc8ee1166864';
  actor constant uuid:='3eb63f3c-3245-4b25-b6d3-01a4d47faf01';
  p uuid; history uuid; future uuid; active uuid; l uuid;
  key uuid:=gen_random_uuid(); first_result uuid; active_before jsonb; evidence_before jsonb; evidence_after jsonb;
begin
  select product_id,id into strict p,history from public.production_orders where factory_id=f and code='PO-0001207';
  select id into strict future from public.production_orders where factory_id=f and code='PO-0001199';
  select id,to_jsonb(o) into strict active,active_before from public.production_orders o where factory_id=f and code='PO-0001205';
  select x.id into strict l from public.sales_order_lines x join public.sales_orders s on s.id=x.order_id where s.factory_id=f and s.code='SO-0000286';
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  -- The published demonstration can be checked again after the approved command.
  -- Replay its original request instead of manufacturing a new 10 m stock pool.
  if private.output_stock_free(f,p,'meter')=0 and (select target_quantity=9.5 from public.production_orders where id=future) then
    select c.request_id into strict key from public.fulfillment_commands c
      where c.factory_id=f and c.operation='aps_existing_stock' and c.payload->>'product'=p::text
        and c.payload->>'expected_available'='10';
    perform pg_temp.check_existing(public.aps_reconcile_existing_stock(f,p,'meter',10,key)=key,'Live reconciliation did not replay');
    perform pg_temp.check_existing((select quantity=16 from public.finished_goods_reservations where line_id=l)
      and (select quantity=4.5 from public.sales_incoming_allocations where item_id=active and line_id=l)
      and (select on_hand=21 and reserved=21 from public.finished_goods_balances where (factory_id,product_id,unit)=(f,p,'meter'))
      and private.projected_finished(f,p,'meter')=-4, 'Live demonstration no longer matches the reviewed result');
    raise notice 'PASS live existing-stock result and original request replay';
    return;
  end if;
  perform pg_temp.check_existing((select target_quantity=19.5 from public.production_orders where id=future), 'Unexpected baseline for the 10 m fixture');
  select jsonb_build_array((select jsonb_agg(to_jsonb(m) order by id) from public.finished_goods_movements m
    where factory_id=f and product_id=p and stock_delta<>0),
    (select jsonb_agg(to_jsonb(a) order by id) from public.sales_incoming_allocations a where item_id in (history,active))) into evidence_before;
  begin
    perform public.aps_reconcile_existing_stock(f,p,'meter',9,gen_random_uuid());
    raise exception 'Stale available quantity was accepted';
  exception when others then if sqlerrm<>'warehouse_stock_changed' then raise; end if;
  end;
  first_result:=public.aps_reconcile_existing_stock(f,p,'meter',10,key);
  perform pg_temp.check_existing(first_result=key and public.aps_reconcile_existing_stock(f,p,'meter',10,key)=key,'Identical retry did not replay');
  perform pg_temp.check_existing((select quantity=16 from public.finished_goods_reservations where line_id=l)
    and (select target_quantity=9.5 and status='planned' from public.production_orders where id=future)
    and (select quantity=9.5 and released_quantity>=10 from public.sales_incoming_allocations where item_id=future and line_id=l)
    and (select quantity=4.5 from public.sales_incoming_allocations where item_id=active and line_id=l)
    and (select to_jsonb(o) from public.production_orders o where id=active)=active_before
    and (select on_hand=21 and reserved=21 from public.finished_goods_balances where (factory_id,product_id,unit)=(f,p,'meter'))
    and private.output_stock_free(f,p,'meter')=0 and (select dispatched_quantity=0 from public.sales_order_lines where id=l),
    'Stock was not conserved or an existing commitment changed');
  select jsonb_build_array((select jsonb_agg(to_jsonb(m) order by id) from public.finished_goods_movements m
    where factory_id=f and product_id=p and stock_delta<>0),
    (select jsonb_agg(to_jsonb(a) order by id) from public.sales_incoming_allocations a where item_id in (history,active))) into evidence_after;
  perform pg_temp.check_existing(evidence_before=evidence_after,'Historical receipts or active allocations changed');
  perform pg_temp.check_existing((select count(*)=1 from public.fulfillment_commands
    where factory_id=f and operation='APS_EXISTING_STOCK_RECONCILIATION' and payload->>'availability_event'=key::text),
    'Existing-stock reconciliation audit missing or duplicated');
  perform pg_temp.check_existing(private.projected_finished(f,p,'meter')=-4 and private.purchase_incoming(f,p,'meter')=0
    and (select minimum_stock=5 and maximum_stock=10 from public.products where id=p), 'Unexpected projected replenishment inputs');
  perform pg_temp.check_existing(exists(select from private.warehouse_inventory_rows(f) j
    where j->>'id'=p::text and (j->>'projected')::numeric=-4 and (j->>'suggested_quantity')::numeric=14),
    'Warehouse did not offer the verified 14 m replenishment quantity');
  raise notice 'PASS existing 10 m, stale check, replay, historical evidence, protected work, and Warehouse replenishment proposal';
end $demo$;

do $automatic$
declare
  x jsonb:=mp_test.fixture('aps-existing-stock-'||gen_random_uuid());
  f uuid:=(x->>'factory')::uuid; p uuid:=(x->>'product')::uuid;
  holder uuid; early uuid; urgent uuid; early_line uuid; urgent_line uuid; early_item uuid; urgent_item uuid;
  release_key uuid:=gen_random_uuid(); at_now timestamptz:=clock_timestamp(); scheduled_before jsonb;
begin
  perform public.receive_warehouse_stock(f,p,'finished','meter',10,'external_receipt','','',gen_random_uuid());
  holder:=pg_temp.stock_sale(f,p,10,at_now+interval '1 day');
  early:=pg_temp.stock_sale(f,p,10,at_now+interval '2 days');
  urgent:=pg_temp.stock_sale(f,p,10,at_now+interval '3 days');
  select id into strict early_line from public.sales_order_lines where order_id=early;
  select id into strict urgent_line from public.sales_order_lines where order_id=urgent;
  select item_id into strict early_item from public.sales_incoming_allocations where line_id=early_line;
  select item_id into strict urgent_item from public.sales_incoming_allocations where line_id=urgent_line;
  update public.production_requests set priority='urgent' where factory_id=f and sales_order_line_id=urgent_line;
  perform public.change_sales_order(f,holder,'{"cancel":true}','Rollback release test',release_key);
  perform public.change_sales_order(f,holder,'{"cancel":true}','Rollback release test',release_key);
  perform pg_temp.check_existing((select quantity=10 from public.finished_goods_reservations where line_id=urgent_line)
    and (select status='cancelled' from public.production_orders where id=urgent_item)
    and (select target_quantity=10 from public.production_orders where id=early_item)
    and (select on_hand=10 and reserved=10 from public.finished_goods_balances where (factory_id,product_id,unit)=(f,p,'meter')),
    'Release did not prioritize the urgent order and retire exactly its requirement');
  perform public.adjust_finished_stock(f,p,'meter',6,'Rollback qualified stock increase',gen_random_uuid());
  perform pg_temp.check_existing((select quantity=6 from public.finished_goods_reservations where line_id=early_line)
    and (select target_quantity=4 from public.production_orders where id=early_item)
    and (select on_hand=16 and reserved=16 from public.finished_goods_balances where (factory_id,product_id,unit)=(f,p,'meter')),
    'Positive adjustment did not apply the shared allocation');
  perform public.configure_working_calendar(f,127,'00:00','23:59');
  perform public.plan_product_item(f,early_item,(x->>'line')::uuid,at_now+interval '1 day');
  select to_jsonb(o) into strict scheduled_before from public.production_orders o where id=early_item;
  perform public.adjust_finished_stock(f,p,'meter',4,'Rollback scheduled protection check',gen_random_uuid());
  begin
    perform public.aps_reconcile_existing_stock(f,p,'meter',4,gen_random_uuid());
    raise exception 'Scheduled work was eligible for automatic replacement';
  exception when others then if sqlerrm<>'aps_no_eligible_stock_demand' then raise; end if;
  end;
  perform pg_temp.check_existing((select to_jsonb(o) from public.production_orders o where id=early_item)=scheduled_before,
    'Automatic adjustment or manual reconciliation changed the approved plan');
  perform set_config('request.jwt.claim.sub',x->>'viewer',true);
  begin
    perform public.aps_reconcile_existing_stock(f,p,'meter',4,gen_random_uuid());
    raise exception 'Unauthorized user reconciled stock';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS Sales release, receipt and adjustment ranking, protected schedule, and unauthorized refusal';
end $automatic$;

rollback;
