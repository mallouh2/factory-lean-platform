begin;

-- The Sales line owns demand. A current Sales Production request supplies its
-- approved priority. Demand without a production request has normal priority.
create function private.sales_receipt_priority(f uuid, l uuid) returns integer
language sql stable security definer set search_path='' as $$
  select coalesce(min(array_position(array['urgent','high','normal','low'],r.priority)),3)
  from public.production_requests r
  where (r.factory_id,r.sales_order_line_id)=(f,l) and r.request_type='SALES_PRODUCTION'
$$;

create function private.reserve_received_stock(f uuid, p uuid, u text, newly_eligible numeric,
  receipt uuid, source_item uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
  l record; candidate record; free numeric; physical_shortfall numeric; incoming numeric;
  budget numeric; reserved_now numeric; replaced numeric; remaining_target numeric;
begin
  if newly_eligible is null or newly_eligible<=0 then return; end if;
  perform private.fulfillment_lock(f);
  select least(b.on_hand-b.reserved,private.output_stock_free(f,p,u)) into free
  from public.finished_goods_balances b where (b.factory_id,b.product_id,b.unit)=(f,p,u) for update;
  budget:=least(newly_eligible,coalesce(free,0));

  for l in
    select x.id,x.quantity,x.dispatched_quantity,s.promised_delivery
    from public.sales_order_lines x join public.sales_orders s on (s.factory_id,s.id)=(x.factory_id,x.order_id)
    where (x.factory_id,x.product_id,x.unit)=(f,p,u) and s.status='approved'
    order by private.sales_receipt_priority(f,x.id),s.requested_delivery nulls last,s.created_at,s.id,x.id
  loop
    exit when budget<=0;
    physical_shortfall:=greatest(l.quantity-l.dispatched_quantity-coalesce((select r.quantity
      from public.finished_goods_reservations r where (r.factory_id,r.line_id)=(f,l.id)),0),0);
    if physical_shortfall=0 then continue; end if;
    select coalesce(sum(a.quantity),0) into incoming from public.sales_incoming_allocations a
      where (a.factory_id,a.line_id)=(f,l.id);
    reserved_now:=least(greatest(physical_shortfall-incoming,0),budget);

    -- Reconcile only the exclusively owned, unproduced balance of an approved
    -- standalone requirement. Never rewrite a plan, a receipt or a pledge.
    if reserved_now<budget and reserved_now<physical_shortfall and incoming<=physical_shortfall
       and l.promised_delivery is null and auth.uid() is not null then
      -- Some receipt paths already hold the factory work lock. Never wait for it
      -- while holding the structure lock, since execution takes them in reverse order.
      if not pg_try_advisory_xact_lock(hashtextextended(f::text,0)) then
        raise exception 'Receipt allocation state changed concurrently' using errcode='40001';
      end if;
      for candidate in
        select a.id as allocation_id,a.quantity,o.id as item_id,o.target_quantity,o.request_id
        from public.sales_incoming_allocations a
        join public.production_orders o on (o.factory_id,o.id)=(a.factory_id,a.item_id)
        join public.production_requests r on (r.factory_id,r.id)=(o.factory_id,o.request_id)
        where (a.factory_id,a.line_id)=(f,l.id) and a.quantity>0 and a.received_quantity=0
          and (o.product_id,o.unit)=(p,u) and o.target_quantity=a.quantity
          and r.request_type='SALES_PRODUCTION' and r.sales_order_line_id=l.id
          and o.status='planned' and o.line_id is null and o.start_time is null and o.expected_finish is null
          and o.planning_locked_at is null and not o.planning_ever_scheduled
          and o.actual_line_id is null and o.actual_start is null and o.actual_finish is null
          and o.execution_started_at is null and o.execution_interrupted_at is null and o.produced_quantity=0
          and o.replacement_original_item_id is null and o.quality_origin_rejection_id is null
          and not exists(select 1 from public.sales_incoming_allocations b
            where (b.factory_id,b.item_id)=(f,o.id) and b.id<>a.id and (b.quantity>0 or b.received_quantity>0))
          and not exists(select 1 from public.production_entries e where (e.factory_id,e.order_id)=(f,o.id))
          and not exists(select 1 from public.production_plan_revisions h where (h.factory_id,h.item_id)=(f,o.id))
          and not exists(select 1 from private.production_execution_runs h where (h.factory_id,h.item_id)=(f,o.id))
          and not exists(select 1 from public.material_requests m where (m.factory_id,m.production_item_id)=(f,o.id))
          and not exists(select 1 from private.production_stock_reservations m
            where (m.factory_id,m.item_id)=(f,o.id) and m.reserved>0)
          and not exists(select 1 from private.aps_combined_order_drafts d where (d.factory_id,d.parent_order_id)=(f,o.id))
          and not exists(select 1 from private.aps_combined_demand_links d
            join private.aps_combined_order_drafts b on (b.factory_id,b.parent_order_id)=(d.factory_id,d.parent_order_id)
            where (d.factory_id,d.source_item_id)=(f,o.id) and b.confirmed_at is null)
        order by o.created_at,o.id
        for update of o,a nowait
      loop
        replaced:=least(candidate.quantity,budget-reserved_now,physical_shortfall-reserved_now);
        exit when replaced<=0;
        remaining_target:=candidate.target_quantity-replaced;
        update public.sales_incoming_allocations a set quantity=a.quantity-replaced,
          released_quantity=a.released_quantity+replaced where a.id=candidate.allocation_id;
        if remaining_target=0 then
          update public.production_orders set status='cancelled' where id=candidate.item_id;
        else
          update public.production_orders set target_quantity=remaining_target where id=candidate.item_id;
        end if;
        insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id)
          values(f,gen_random_uuid(),auth.uid(),'APS_RECEIPT_RECONCILIATION',jsonb_build_object(
            'receipt',receipt,'receipt_item',source_item,'sales_line',l.id,'product',p,'unit',u,
            'request',candidate.request_id,'incoming_allocation',candidate.allocation_id,'quantity',replaced,
            'previous_target',candidate.target_quantity,'remaining_target',remaining_target),candidate.item_id);
        reserved_now:=reserved_now+replaced;
        exit when reserved_now>=budget or reserved_now>=physical_shortfall;
      end loop;
    end if;
    if reserved_now<=0 then continue; end if;
    perform private.reserve_finished(f,l.id,reserved_now);
    if source_item is not null then
      insert into public.sales_incoming_allocations(factory_id,line_id,item_id,quantity,received_quantity)
        values(f,l.id,source_item,0,reserved_now) on conflict(factory_id,line_id,item_id) do update
        set received_quantity=public.sales_incoming_allocations.received_quantity+excluded.received_quantity;
    end if;
    budget:=budget-reserved_now;
  end loop;
end $$;

-- Keep existing authorization, gates, Quality holds, posting and retry paths.
-- Only the receipt's eligible residual is admitted to the shared allocator.
do $wiring$
declare signature regprocedure; body text; revised text; old_call text; new_call text;
begin
  for signature,old_call,new_call in values
    ('public.receive_warehouse_stock(uuid,uuid,text,text,numeric,text,text,text,uuid)'::regprocedure,
      'perform private.reserve_received_stock(factory,item,unit);',
      'perform private.reserve_received_stock(factory,item,unit,quantity,result,null);'),
    ('public.quality_command(uuid,text,jsonb,uuid)'::regprocedure,
      'perform private.reserve_received_stock(factory,q.product_id,q.unit);',
      'perform private.reserve_received_stock(factory,q.product_id,q.unit,q.quantity,movement,null);'),
    ('public.receive_manufactured_output(uuid,uuid,jsonb,bigint,uuid)'::regprocedure,
      'perform private.reserve_received_stock(factory,h.product_id,h.unit);',
      'perform private.reserve_received_stock(factory,h.product_id,h.unit,leftover,m,coalesce(private.output_work_demand(factory,h.item_id),h.item_id));'),
    ('private.capture_finished_good()'::regprocedure,
      'perform private.reserve_received_stock(new.factory_id,job.product_id,new.unit);',
      'perform private.reserve_received_stock(new.factory_id,job.product_id,new.unit,leftover,new.id,job.id);'),
    ('private.aps_allocate_legacy_receipt(uuid,uuid)'::regprocedure,
      'perform private.reserve_received_stock(f,job.product_id,job.unit);',
      'perform private.reserve_received_stock(f,job.product_id,job.unit,unallocated,e,job.id);')
  loop
    body:=pg_get_functiondef(signature);
    revised:=replace(body,old_call,new_call);
    if revised=body then raise exception 'Unexpected receipt contract for %',signature; end if;
    if signature='public.receive_warehouse_stock(uuid,uuid,text,text,numeric,text,text,text,uuid)'::regprocedure then
      revised:=replace(revised,'-- Receive physical stock without creating production or replacing committed incoming work.',
        '-- Allocate only the newly received quantity. Preserve committed incoming work.');
    end if;
    if signature='public.receive_manufactured_output(uuid,uuid,jsonb,bigint,uuid)'::regprocedure then
      body:=revised;
      revised:=replace(body,'order by private.aps_receipt_priority(factory,ia.item_id,ia.line_id),
      case when private.aps_receipt_priority(factory,ia.item_id,ia.line_id) is not null then so.requested_delivery end nulls last,
      so.created_at,ia.id',
        'order by private.sales_receipt_priority(factory,ia.line_id),so.requested_delivery nulls last,so.created_at,so.id,ia.id');
      if revised=body then raise exception 'Unexpected manufactured receipt ranking'; end if;
    elsif signature='private.capture_finished_good()'::regprocedure then
      body:=revised;
      revised:=replace(body,'order by private.aps_receipt_priority(new.factory_id,t_a.item_id,t_a.line_id),
      case when private.aps_receipt_priority(new.factory_id,t_a.item_id,t_a.line_id) is not null then s.requested_delivery end nulls last,
      s.created_at,t_a.id',
        'order by private.sales_receipt_priority(new.factory_id,t_a.line_id),s.requested_delivery nulls last,s.created_at,s.id,t_a.id');
      if revised=body then raise exception 'Unexpected legacy receipt ranking'; end if;
    elsif signature='private.aps_allocate_legacy_receipt(uuid,uuid)'::regprocedure then
      body:=revised;
      revised:=replace(body,'order by private.aps_receipt_priority(f,job.id,a.line_id),s.requested_delivery nulls last,s.created_at,a.id',
        'order by private.sales_receipt_priority(f,a.line_id),s.requested_delivery nulls last,s.created_at,s.id,a.id');
      if revised=body then raise exception 'Unexpected legacy acknowledgment ranking'; end if;
    end if;
    execute revised;
  end loop;
end $wiring$;

-- A receipt can attribute stock to a Sales line that was not in the original
-- combined draft. Expose its Sales order ID through the existing guarded reader.
do $read$
declare body text; revised text;
begin
  body:=pg_get_functiondef('public.aps_combined_planning_read(uuid,uuid)'::regprocedure);
  revised:=replace(body,'''source'',l.source,''sales'',s.code,',
    '''source'',l.source,''sales'',s.code,''sales_order_id'',s.id,');
  if revised=body then raise exception 'Unexpected combined demand reader contract'; end if;
  execute revised;
end $read$;

drop function private.reserve_received_stock(uuid,uuid,text);
revoke all on function private.sales_receipt_priority(uuid,uuid),
  private.reserve_received_stock(uuid,uuid,text,numeric,uuid,uuid) from public,anon,authenticated,service_role;

commit;
