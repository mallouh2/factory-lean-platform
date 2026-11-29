-- Canonical local preview only. Business setup and shipments roll back.
begin;
set local statement_timeout='30s';
set local lock_timeout='5s';

do $target$
begin
  if current_database()<>'factory_lean_quality_local'
    or inet_server_addr() is distinct from '127.0.0.1'::inet or inet_server_port() is distinct from 29719
    or lower(replace(current_setting('data_directory'),chr(92),'/'))<>'d:/factorylean/preview/review-20261108/data'
  then raise exception 'Unexpected dispatch test database'; end if;
end $target$;

create function pg_temp.dispatch_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Dispatch test: %',label; end if;
end$$;

create function pg_temp.dispatch_reject(statement text, expected text) returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Dispatch unexpectedly succeeded: %',statement;
exception when others then
  if sqlerrm<>expected then raise; end if;
end$$;

create function pg_temp.dispatch_state(f uuid) returns jsonb language sql stable as $$
  select jsonb_build_array(
    (select jsonb_agg(to_jsonb(x) order by x.id) from public.sales_orders x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by x.id) from public.sales_order_lines x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by x.id) from public.sales_incoming_allocations x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by x.line_id) from public.finished_goods_reservations x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by x.product_id,x.unit) from public.finished_goods_balances x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by x.id) from public.finished_goods_movements x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.finished_goods_source_allocations x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.finished_goods_source_reservations x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by x.id) from public.inventory_transactions x where factory_id=f),
    (select jsonb_agg(to_jsonb(x) order by x.request_id) from public.fulfillment_commands x where factory_id=f)
  )
$$;

do $scenario$
declare
  x jsonb:=mp_test.fixture('dispatch-integrity-'||gen_random_uuid());
  f uuid:=(x->>'factory')::uuid;
  p1 uuid; p2 uuid; p3 uuid; p4 uuid;
  whole uuid; partial uuid; single uuid; wrapped uuid;
  l1 uuid; l2 uuid; l3 uuid; l4 uuid; l5 uuid;
  before_state jsonb; first_result uuid; request_key uuid;
  review_factory constant uuid:='7e38d4d2-bbe8-497e-877b-fc8ee1166864';
  review_order constant uuid:='60347e49-c009-4295-99fd-c1ddcf0360fa';
  review_line constant uuid:='d961744c-a89a-405a-9258-b67fe858881c';
begin
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'DSP-A','Dispatch product A','meter','meter','EXTERNAL') returning id into p1;
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'DSP-B','Dispatch product B','meter','meter','EXTERNAL') returning id into p2;
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'DSP-C','Dispatch product C','meter','meter','EXTERNAL') returning id into p3;
  insert into public.products(factory_id,code,name,unit,stock_unit,supply_source)
    values(f,'DSP-D','Dispatch product D','meter','meter','EXTERNAL') returning id into p4;

  perform public.adjust_finished_stock(f,p1,'meter',8,'Rollback opening stock A',gen_random_uuid());
  perform public.adjust_finished_stock(f,p2,'meter',2,'Rollback opening stock B',gen_random_uuid());
  whole:=public.create_sales_order(f,jsonb_build_object('lines',jsonb_build_array(
    jsonb_build_object('product_id',p1,'quantity',8,'unit','meter'),
    jsonb_build_object('product_id',p2,'quantity',4,'unit','meter'))),gen_random_uuid());
  perform public.approve_sales_order(f,whole,gen_random_uuid());
  select id into strict l1 from public.sales_order_lines where order_id=whole and product_id=p1;
  select id into strict l2 from public.sales_order_lines where order_id=whole and product_id=p2;
  before_state:=pg_temp.dispatch_state(f);
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_order(%L,%L,null,gen_random_uuid())',f,whole),'fulfillment_hold');
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_order(%L,%L,%L,gen_random_uuid())',f,whole,l1),'fulfillment_hold');
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_quantity(%L,%L,%L,8,gen_random_uuid())',f,whole,l1),'fulfillment_hold');
  perform pg_temp.dispatch_check(pg_temp.dispatch_state(f)=before_state,'incomplete order rejections changed operational rows');
  perform pg_temp.dispatch_check(not (public.pooled_dispatch_context(f,whole)->>'complete_order_dispatchable')::boolean,
    'Warehouse offered a complete order with a short line');

  perform public.adjust_finished_stock(f,p2,'meter',2,'Rollback stock to complete line B',gen_random_uuid());
  before_state:=pg_temp.dispatch_state(f);
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_order(%L,%L,%L,gen_random_uuid())',f,whole,l1),'fulfillment_hold');
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_quantity(%L,%L,%L,8,gen_random_uuid())',f,whole,l1),'fulfillment_hold');
  perform pg_temp.dispatch_check(pg_temp.dispatch_state(f)=before_state,'multi-line selection changed a now-ready order');
  perform pg_temp.dispatch_check((public.pooled_dispatch_context(f,whole)->>'complete_order_dispatchable')::boolean,
    'Warehouse did not offer the ready complete shipment');
  request_key:=gen_random_uuid();
  first_result:=public.dispatch_sales_order(f,whole,null,request_key);
  perform pg_temp.dispatch_check(first_result=public.dispatch_sales_order(f,whole,null,request_key),'whole shipment replay failed');
  perform pg_temp.dispatch_check((select count(*)=2 and sum(dispatched_quantity)=12 from public.sales_order_lines where order_id=whole),
    'whole shipment did not deliver both lines');
  perform pg_temp.dispatch_check((select count(*)=2 and sum(stock_delta)=-12 from public.finished_goods_movements
    where factory_id=f and sales_line_id in (l1,l2) and kind='dispatch'),'whole shipment did not deduct exactly once per line');

  perform public.adjust_finished_stock(f,p1,'meter',5,'Rollback partial order stock',gen_random_uuid());
  partial:=public.create_sales_order(f,jsonb_build_object('lines',jsonb_build_array(
    jsonb_build_object('product_id',p1,'quantity',9,'unit','meter','release_when_ready',true))),gen_random_uuid());
  perform public.approve_sales_order(f,partial,gen_random_uuid());
  select id into strict l3 from public.sales_order_lines where order_id=partial;
  before_state:=pg_temp.dispatch_state(f);
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_quantity(%L,%L,%L,6,gen_random_uuid())',f,partial,l3),'pooled_dispatch_unavailable');
  perform pg_temp.dispatch_check(pg_temp.dispatch_state(f)=before_state,'over-allocation rejection changed stock');
  request_key:=gen_random_uuid();
  first_result:=public.dispatch_sales_quantity(f,partial,l3,3,request_key);
  perform pg_temp.dispatch_check(first_result=public.dispatch_sales_quantity(f,partial,l3,3,request_key),'partial retry failed');
  perform pg_temp.dispatch_check((select dispatched_quantity=3 and quantity-dispatched_quantity=6 from public.sales_order_lines where id=l3)
    and (select quantity=2 from public.finished_goods_reservations where line_id=l3)
    and (select count(*)=1 and sum(stock_delta)=-3 from public.finished_goods_movements where sales_line_id=l3 and kind='dispatch'),
    'eligible partial shipment lost or duplicated the remaining obligation');
  before_state:=pg_temp.dispatch_state(f);
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_quantity(%L,%L,%L,7,gen_random_uuid())',f,partial,l3),'pooled_dispatch_unavailable');
  perform pg_temp.dispatch_check(pg_temp.dispatch_state(f)=before_state,'over-remaining rejection changed operational rows');

  perform public.adjust_finished_stock(f,p3,'meter',4,'Rollback single complete order stock',gen_random_uuid());
  single:=public.create_sales_order(f,jsonb_build_object('lines',jsonb_build_array(
    jsonb_build_object('product_id',p3,'quantity',4,'unit','meter'))),gen_random_uuid());
  perform public.approve_sales_order(f,single,gen_random_uuid());
  select id into strict l4 from public.sales_order_lines where order_id=single;
  before_state:=pg_temp.dispatch_state(f);
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_quantity(%L,%L,%L,1,gen_random_uuid())',f,single,l4),'fulfillment_hold');
  perform pg_temp.dispatch_check(pg_temp.dispatch_state(f)=before_state,'complete single-line rejection changed stock');
  perform public.dispatch_sales_quantity(f,single,l4,4,gen_random_uuid());
  perform pg_temp.dispatch_check((select dispatched_quantity=4 from public.sales_order_lines where id=l4),
    'fully eligible single remaining line could not ship through the pool');

  perform public.adjust_finished_stock(f,p4,'meter',3,'Rollback source wrapper stock',gen_random_uuid());
  wrapped:=public.create_sales_order(f,jsonb_build_object('lines',jsonb_build_array(
    jsonb_build_object('product_id',p4,'quantity',4,'unit','meter'))),gen_random_uuid());
  perform public.approve_sales_order(f,wrapped,gen_random_uuid());
  select id into strict l5 from public.sales_order_lines where order_id=wrapped;
  before_state:=pg_temp.dispatch_state(f);
  perform pg_temp.dispatch_reject(format(
    'select public.source_stock_command(%L,''dispatch'',%L::jsonb,''[]'',gen_random_uuid())',
    f,jsonb_build_object('sales_order',wrapped,'line',l5)),'fulfillment_hold');
  perform pg_temp.dispatch_check(pg_temp.dispatch_state(f)=before_state,'source-picked rejection left a stock or reservation change');
  perform public.adjust_finished_stock(f,p4,'meter',1,'Rollback source wrapper completion',gen_random_uuid());
  perform public.source_stock_command(f,'dispatch',jsonb_build_object('sales_order',wrapped,'line',l5),
    jsonb_build_array(jsonb_build_object('sales_line_id',l5,'source_id',null,'quantity','4')),gen_random_uuid());
  perform pg_temp.dispatch_check((select dispatched_quantity=4 from public.sales_order_lines where id=l5),
    'eligible source-picked dispatch no longer worked');

  perform set_config('request.jwt.claim.sub','3eb63f3c-3245-4b25-b6d3-01a4d47faf01',true);
  before_state:=pg_temp.dispatch_state(review_factory);
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_order(%L,%L,null,gen_random_uuid())',review_factory,review_order),'fulfillment_hold');
  perform pg_temp.dispatch_reject(format('select public.dispatch_sales_quantity(%L,%L,%L,1,gen_random_uuid())',review_factory,review_order,review_line),'fulfillment_hold');
  perform pg_temp.dispatch_check(pg_temp.dispatch_state(review_factory)=before_state,'APS review order dispatch probes changed operational rows');
  raise notice 'PASS complete and partial policy, source-picked route, limits, retries, atomic rejection and APS order';
end $scenario$;

rollback;
