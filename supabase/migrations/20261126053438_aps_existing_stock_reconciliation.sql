begin;

-- The existing receipt writer and existing-pool events share the allocation loop.
-- Keep separate audit event types so a pooled reservation cannot imply a receipt.
do $shared$
declare body text; revised text; signature text;
begin
  body:=pg_get_functiondef('private.reserve_received_stock(uuid,uuid,text,numeric,uuid,uuid)'::regprocedure);
  signature:='private.reserve_received_stock(f uuid, p uuid, u text, newly_eligible numeric, receipt uuid, source_item uuid)';
  revised:=replace(body,signature,
    'private.allocate_available_finished_stock(f uuid, p uuid, u text, newly_eligible numeric, receipt uuid, source_item uuid, event_kind text)');
  if revised=body then raise exception 'Unexpected receipt allocator signature'; end if;
  body:=revised;
  revised:=replace(body,'''APS_RECEIPT_RECONCILIATION'',jsonb_build_object(
            ''receipt'',receipt,',
    'event_kind,jsonb_build_object(
            case when event_kind=''APS_RECEIPT_RECONCILIATION'' then ''receipt'' else ''availability_event'' end,receipt,');
  if revised=body then raise exception 'Unexpected receipt audit contract'; end if;
  execute revised;
end $shared$;

create or replace function private.reserve_received_stock(f uuid,p uuid,u text,newly_eligible numeric,receipt uuid,source_item uuid) returns void
language sql security definer set search_path='' as $$
  select private.allocate_available_finished_stock(f,p,u,newly_eligible,receipt,source_item,'APS_RECEIPT_RECONCILIATION')
$$;

create function public.aps_reconcile_existing_stock(factory uuid,product uuid,unit text,expected_available numeric,request_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  intent jsonb:=jsonb_build_object('product',product,'unit',unit,'expected_available',expected_available);
  result uuid; available numeric; reserved_before numeric;
begin
  perform private.require_permission(factory,'warehouse','edit');
  perform private.require_permission(factory,'orders','edit');
  perform private.require_permission(factory,'sales_orders','view');
  -- Execution and receipts take these locks in the same order.
  perform pg_advisory_xact_lock(hashtextextended(factory::text,0));
  result:=private.fulfillment_retry(factory,request_id,'aps_existing_stock',intent);
  if result is not null then return result; end if;
  perform private.require_permission(factory,'warehouse','edit');
  perform private.require_permission(factory,'orders','edit');
  perform private.require_permission(factory,'sales_orders','view');
  if expected_available is null or expected_available<=0 or expected_available::text in ('NaN','Infinity','-Infinity')
     or not exists(select 1 from public.products p
       where (p.factory_id,p.id,p.stock_unit)=(factory,product,aps_reconcile_existing_stock.unit) and p.stage='finished')
  then raise exception 'fulfillment_invalid'; end if;
  select least(b.on_hand-b.reserved,private.output_stock_free(factory,product,aps_reconcile_existing_stock.unit)),b.reserved
    into available,reserved_before from public.finished_goods_balances b
    where (b.factory_id,b.product_id,b.unit)=(factory,product,aps_reconcile_existing_stock.unit) for update;
  if available is distinct from expected_available then raise exception 'warehouse_stock_changed'; end if;

  perform private.allocate_available_finished_stock(factory,product,unit,available,request_id,null,'APS_EXISTING_STOCK_RECONCILIATION');
  if not exists(select 1 from public.finished_goods_balances b
    where (b.factory_id,b.product_id,b.unit)=(factory,product,aps_reconcile_existing_stock.unit) and b.reserved>reserved_before)
  then raise exception 'aps_no_eligible_stock_demand'; end if;
  insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id)
    values(factory,request_id,auth.uid(),'aps_existing_stock',intent,request_id);
  return request_id;
end $$;

do $events$
declare body text; revised text;
begin
  body:=pg_get_functiondef('public.change_sales_order(uuid,uuid,jsonb,text,uuid)'::regprocedure);
  revised:=replace(body,';reallocate boolean:=false;', ';reallocate boolean:=false;stock_before jsonb;');
  if revised=body then raise exception 'Unexpected Sales amendment declaration'; end if;
  body:=revised;
  revised:=replace(body,'if cancel or reallocate then
 for l in',
    'if cancel or reallocate then
 select jsonb_object_agg(x.product_id::text||'':''||x.unit,private.output_stock_free(factory,x.product_id,x.unit))
 into stock_before from (select distinct sl.product_id,sl.unit from public.sales_order_lines sl
 where (sl.factory_id,sl.order_id)=(factory,sales_order)) x;
 for l in');
  if revised=body then raise exception 'Unexpected Sales reservation release'; end if;
  body:=revised;
  revised:=replace(body,'if not cancel and s.status=''approved'' then',
    'if stock_before is not null then
 for a in select distinct sl.product_id,sl.unit from public.sales_order_lines sl
   where (sl.factory_id,sl.order_id)=(factory,sales_order) order by 1,2 loop
   perform private.allocate_available_finished_stock(factory,a.product_id,a.unit,
     private.output_stock_free(factory,a.product_id,a.unit)-(stock_before->>(a.product_id::text||'':''||a.unit))::numeric,
     request_id,null,''APS_EXISTING_STOCK_RECONCILIATION'');
 end loop;end if;
 if not cancel and s.status=''approved'' then');
  if revised=body then raise exception 'Unexpected completed Sales change contract'; end if;
  execute revised;

  body:=pg_get_functiondef('public.adjust_finished_stock(uuid,uuid,text,numeric,text,uuid)'::regprocedure);
  revised:=replace(body,';l record;begin',';l record;stock_before numeric;begin');
  if revised=body then raise exception 'Unexpected adjustment declaration'; end if;
  body:=revised;
  revised:=replace(body,'perform private.finished_balance(factory,product,unit);',
    'perform private.finished_balance(factory,product,unit);
 stock_before:=private.output_stock_free(factory,product,unit);');
  if revised=body then raise exception 'Unexpected adjustment stock balance'; end if;
  body:=revised;
  revised:=replace(body,'-- Fill genuine unallocated demand, not an existing production commitment a second time.',
    'if quantity>0 then
   perform private.allocate_available_finished_stock(factory,product,unit,
     private.output_stock_free(factory,product,unit)-stock_before,result,null,''APS_EXISTING_STOCK_RECONCILIATION'');
 end if;');
  if revised=body then raise exception 'Unexpected adjustment allocation contract'; end if;
  body:=revised;
  revised:=replace(body,'order by t_s.created_at,t_l.id loop',
    'order by private.sales_receipt_priority(factory,t_l.id),t_s.requested_delivery nulls last,t_s.created_at,t_s.id,t_l.id loop');
  if revised=body then raise exception 'Unexpected adjustment priority'; end if;
  execute revised;
end $events$;

revoke all on function private.allocate_available_finished_stock(uuid,uuid,text,numeric,uuid,uuid,text)
  from public,anon,authenticated,service_role;
revoke all on function public.aps_reconcile_existing_stock(uuid,uuid,text,numeric,uuid) from public,anon,service_role;
grant execute on function public.aps_reconcile_existing_stock(uuid,uuid,text,numeric,uuid) to authenticated;

commit;
