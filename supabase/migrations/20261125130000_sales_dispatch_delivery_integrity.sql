begin;

-- A line can ship separately only when Sales explicitly allows release as
-- ready. Otherwise the request must cover every remaining line together.
-- A single remaining line can take the pooled route if it ships in full.
create function private.sales_dispatch_scope_allowed(
  f uuid, sales uuid, target_line uuid, amount numeric
) returns boolean
language sql stable set search_path='' as $$
  with remaining as (
    select l.id, l.release_when_ready, l.quantity-l.dispatched_quantity as outstanding,
      coalesce(r.quantity,0) as reserved
    from public.sales_order_lines l
    left join public.finished_goods_reservations r
      on (r.factory_id,r.line_id)=(l.factory_id,l.id)
    where (l.factory_id,l.order_id)=(f,sales) and l.quantity>l.dispatched_quantity
  )
  select case when target_line is null
    then coalesce((select bool_and(reserved>=outstanding) from remaining),false)
    else exists (
      select from remaining l where l.id=target_line
      and (l.release_when_ready or (
        coalesce(amount,l.outstanding)=l.outstanding and l.reserved>=l.outstanding
        and not exists(select from remaining other where other.id<>l.id)
      ))
    )
  end
$$;

-- The Warehouse dialog offers full dispatch only when pooled stock can
-- supply the complete order. Source-identified stock uses the existing pick path.
create function private.sales_order_pool_ready(f uuid, sales uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(select from public.sales_orders s where (s.factory_id,s.id)=(f,sales) and s.status='approved')
    and private.sales_dispatch_scope_allowed(f,sales,null,null)
    and not exists (
      select from (
        select l.product_id,l.unit,sum(l.quantity-l.dispatched_quantity) as required,
          bool_or(exists(select from public.finished_goods_source_reservations a
            where (a.factory_id,a.sales_line_id)=(l.factory_id,l.id) and a.quantity>0)) as requires_pick
        from public.sales_order_lines l
        where (l.factory_id,l.order_id)=(f,sales) and l.quantity>l.dispatched_quantity
        group by l.product_id,l.unit
      ) remaining
      left join private.finished_goods_unattributed u
        on (u.factory_id,u.product_id,u.unit)=(f,remaining.product_id,remaining.unit)
      where remaining.requires_pick or coalesce(u.quantity,0)<remaining.required
        or private.output_pool_held(f,remaining.product_id,remaining.unit)
    )
$$;

create or replace function private.pooled_dispatch_available(f uuid, l uuid)
returns numeric language sql stable set search_path='' as $$
  select case
    when s.status<>'approved' or private.output_pool_held(f,x.product_id,x.unit)
      or not private.sales_dispatch_scope_allowed(f,s.id,x.id,x.quantity-x.dispatched_quantity) then 0
    when x.release_when_ready then v.quantity
    when v.quantity=x.quantity-x.dispatched_quantity then v.quantity
    else 0 end
  from public.sales_order_lines x join public.sales_orders s on s.id=x.order_id and s.factory_id=x.factory_id
  left join public.finished_goods_reservations r on r.factory_id=f and r.line_id=x.id
  left join private.finished_goods_unattributed u on u.factory_id=f and u.product_id=x.product_id and u.unit=x.unit
  cross join lateral (
    select greatest(least(x.quantity-x.dispatched_quantity,coalesce(r.quantity,0)-coalesce(
      (select sum(a.quantity) from public.finished_goods_source_reservations a
        where a.factory_id=f and a.sales_line_id=x.id),0),coalesce(u.quantity,0)),0) as quantity
  ) v
  where x.factory_id=f and x.id=l
$$;

-- Both commands retain their existing posting, source, reservation, and retry
-- behavior. The source-picked command delegates to dispatch_sales_order.
do $migration$
declare original text; updated text;
begin
  original:=pg_get_functiondef('public.dispatch_sales_order(uuid,uuid,uuid,uuid)'::regprocedure);
  updated:=replace(original,'l record;old uuid;all_ready boolean;','l record;old uuid;');
  updated:=replace(updated,'old:=private.fulfillment_retry(factory,request_id,''dispatch'',p);if old is not null then return old;end if;',
    'perform pg_advisory_xact_lock(hashtextextended(factory::text,0));
     old:=private.fulfillment_retry(factory,request_id,''dispatch'',p);if old is not null then return old;end if;
     perform private.require_permission(factory,''warehouse'',''issue'');');
  if updated=original or position('all_ready boolean' in updated)>0
    or position('select bool_and(coalesce(r.quantity,0)' in updated)=0
    or position('if line is null and not all_ready then raise exception ''fulfillment_hold'';end if;' in updated)=0
    or position('pg_advisory_xact_lock' in updated)=0
  then raise exception 'sales_order_dispatch_contract_changed'; end if;
  updated:=regexp_replace(updated,
    ' select bool_and\(coalesce\(r\.quantity,0\).*?if line is null and not all_ready then raise exception ''fulfillment_hold'';end if;',
    ' if not private.sales_dispatch_scope_allowed(factory,sales_order,line,null)
      then raise exception ''fulfillment_hold'';end if;','s');
  if position('all_ready' in updated)>0 then raise exception 'sales_order_dispatch_scope_not_replaced'; end if;
  execute updated;

  original:=pg_get_functiondef('public.dispatch_sales_quantity(uuid,uuid,uuid,numeric,uuid)'::regprocedure);
  updated:=replace(original,'if quantity>private.pooled_dispatch_available(factory,line) then',
    'if not private.sales_dispatch_scope_allowed(factory,sales_order,line,quantity)
      then raise exception ''fulfillment_hold'';end if;
     if quantity>private.pooled_dispatch_available(factory,line) then');
  if updated=original then raise exception 'sales_pooled_dispatch_contract_changed'; end if;
  execute updated;

  original:=pg_get_functiondef('public.pooled_dispatch_context(uuid,uuid)'::regprocedure);
  updated:=replace(original,'return jsonb_build_object(''rows'',',
    'return jsonb_build_object(''complete_order_dispatchable'',private.sales_order_pool_ready(factory,sales_order),''rows'',');
  updated:=replace(updated,'''id'',l.id,''ordered'',','''id'',l.id,''allows_partial'',l.release_when_ready,''ordered'',');
  if position('private.sales_order_pool_ready' in updated)=0 or position('allows_partial' in updated)=0
  then raise exception 'sales_pooled_dispatch_read_contract_changed'; end if;
  execute updated;
end $migration$;

revoke all on function private.sales_dispatch_scope_allowed(uuid,uuid,uuid,numeric),private.sales_order_pool_ready(uuid,uuid)
from public,anon,authenticated,service_role;

commit;
