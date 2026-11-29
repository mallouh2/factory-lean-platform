begin;

alter table public.production_requests drop constraint production_requests_request_type_check;
alter table public.production_requests add constraint production_requests_request_type_check
  check (request_type in ('SALES_PRODUCTION','STOCK_REPLENISHMENT','INTERNAL_PRODUCTION','APS_COMBINED'));

alter table private.aps_combined_order_drafts
  add column confirmed_at timestamptz,
  add column confirmed_by uuid references auth.users(id),
  add constraint aps_confirmation_actor check ((confirmed_at is null)=(confirmed_by is null));

create function public.aps_confirm_combined_order(factory uuid, parent uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  draft private.aps_combined_order_drafts;
  fresh private.aps_combined_order_drafts;
  demand private.aps_combined_demand_links;
  source public.production_orders;
  request uuid;
  original_links jsonb;
  priority text;
  deadline timestamptz;
  remaining numeric;
begin
  perform private.aps_combined_require_view(factory);
  perform private.require_permission(factory,'orders','edit');
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'aps_draft_retry' using errcode='40001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(factory::text,0));
  perform private.fulfillment_lock(factory);
  perform private.aps_combined_require_view(factory);
  perform private.require_permission(factory,'orders','edit');

  select * into draft from private.aps_combined_order_drafts d
    where d.factory_id=factory and d.parent_order_id=parent for update;
  if not found then raise exception 'aps_draft_not_found'; end if;
  if draft.confirmed_at is not null then
    if draft.confirmed_by<>auth.uid() then raise exception 'aps_draft_retry_conflict' using errcode='40001'; end if;
    return jsonb_build_object('item_id',parent,'confirmed_at',draft.confirmed_at);
  end if;
  select jsonb_agg(jsonb_build_array(l.source_item_id,l.source_request_id,l.sales_line_id,l.sales_order_id,l.purpose)
    order by l.source_item_id) into original_links
    from private.aps_combined_demand_links l where l.factory_id=factory and l.parent_order_id=parent;

  -- Re-run the Phase 1A checks against current commitments and manufacturing
  -- evidence. The inner rollback preserves the original draft and its links.
  begin
    delete from private.aps_combined_order_drafts d
      where d.factory_id=factory and d.parent_order_id=parent;
    perform public.aps_create_combined_order_draft(
      factory,parent,draft.candidate_line_id,draft.intent->'demands');
    select * into strict fresh from private.aps_combined_order_drafts d
      where d.factory_id=factory and d.parent_order_id=parent;
    if fresh.manufacturing_evidence is distinct from draft.manufacturing_evidence then
      raise exception 'aps_manufacturing_mismatch' using errcode='22023';
    end if;
    if original_links is distinct from (
      select jsonb_agg(jsonb_build_array(l.source_item_id,l.source_request_id,l.sales_line_id,l.sales_order_id,l.purpose)
        order by l.source_item_id)
        from private.aps_combined_demand_links l where l.factory_id=factory and l.parent_order_id=parent
    ) then raise exception 'aps_demand_ineligible' using errcode='22023'; end if;
    raise sqlstate 'P1B01';
  exception when sqlstate 'P1B01' then null;
  end;

  if exists (
    select from public.finished_goods_balances b
    where (b.factory_id,b.product_id,b.unit)=(factory,draft.product_id,draft.unit)
      and least(b.on_hand-b.reserved,private.output_stock_free(factory,draft.product_id,draft.unit))>0
  ) and exists (select from private.aps_combined_demand_links l
    where l.factory_id=factory and l.parent_order_id=parent and l.sales_line_id is not null)
  then raise exception 'aps_review_existing_stock' using errcode='22023'; end if;

  select r.priority into priority from private.aps_combined_demand_links l
    join public.production_requests r on (r.factory_id,r.id)=(l.factory_id,l.source_request_id)
    where l.factory_id=factory and l.parent_order_id=parent
    order by array_position(array['urgent','high','normal','low'],r.priority) limit 1;
  select min(case when s.id is not null then s.requested_delivery else r.required_by end)
    into deadline from private.aps_combined_demand_links l
    join public.production_requests r on (r.factory_id,r.id)=(l.factory_id,l.source_request_id)
    left join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.sales_order_id)
    where l.factory_id=factory and l.parent_order_id=parent;

  insert into public.production_requests(factory_id,code,name,requested_by,requested_by_name,priority,required_by,request_type)
  values(factory,'','Combined production',auth.uid(),
    (select display_name from public.memberships where factory_id=factory and user_id=auth.uid()),
    priority,deadline,'APS_COMBINED') returning id into request;
  insert into public.production_orders(id,factory_id,request_id,product_id,target_quantity,unit)
    values(parent,factory,request,draft.product_id,draft.total_quantity,draft.unit);

  for demand in select l.* from private.aps_combined_demand_links l
    where l.factory_id=factory and l.parent_order_id=parent order by l.source_item_id
  loop
    select * into strict source from public.production_orders o
      where o.factory_id=factory and o.id=demand.source_item_id for update;
    if source.line_id is not null or source.start_time is not null or source.expected_finish is not null
      or source.planning_locked_at is not null
    then raise exception 'aps_source_unschedule_required' using errcode='22023'; end if;
    if exists (select from public.material_requests r
      left join private.material_request_progress p on (p.factory_id,p.request_id)=(r.factory_id,r.id)
      where r.factory_id=factory and r.production_item_id=source.id
        and (r.status in ('ISSUED','RECEIVED') or coalesce(p.issued,0)>0 or coalesce(p.reserved,0)>0))
      or exists (select from private.production_stock_reservations r
        where r.factory_id=factory and r.item_id=source.id and r.reserved>0)
    then raise exception 'aps_source_material_custody' using errcode='22023'; end if;

    if demand.sales_line_id is not null then
      update public.sales_incoming_allocations a set quantity=a.quantity-demand.proposed_quantity
        where a.factory_id=factory and a.line_id=demand.sales_line_id and a.item_id=source.id
          and a.quantity>=demand.proposed_quantity;
      if not found then raise exception 'aps_demand_ineligible' using errcode='22023'; end if;
      insert into public.sales_incoming_allocations(factory_id,line_id,item_id,quantity)
        values(factory,demand.sales_line_id,parent,demand.proposed_quantity)
        on conflict (factory_id,line_id,item_id) do update
        set quantity=public.sales_incoming_allocations.quantity+excluded.quantity;
    end if;
    remaining:=source.target_quantity-demand.proposed_quantity;
    if remaining=0 then
      update public.production_orders set status='cancelled' where id=source.id;
    else
      update public.production_orders set target_quantity=remaining where id=source.id;
    end if;
  end loop;

  update private.aps_combined_order_drafts d set confirmed_at=clock_timestamp(),confirmed_by=auth.uid()
    where d.factory_id=factory and d.parent_order_id=parent returning * into draft;
  return jsonb_build_object('item_id',parent,'confirmed_at',draft.confirmed_at);
end$$;

create function public.aps_discard_combined_draft(factory uuid, parent uuid, request_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare draft private.aps_combined_order_drafts; result uuid; action jsonb; intent jsonb;
begin
  perform private.aps_combined_require_view(factory);
  perform private.require_permission(factory,'orders','edit');
  perform pg_advisory_xact_lock(hashtextextended(factory::text,0));
  perform private.fulfillment_lock(factory);
  perform private.aps_combined_require_view(factory);
  perform private.require_permission(factory,'orders','edit');
  intent:=jsonb_build_object('parent',parent);
  -- Store the original evidence in the existing audit payload, while checking
  -- retries against the user action rather than against a deleted draft.
  select c.payload into action from public.fulfillment_commands c
    where c.factory_id=factory and c.request_id=aps_discard_combined_draft.request_id;
  if found then
    if action->'intent' is distinct from intent then raise exception 'request_conflict'; end if;
    return private.fulfillment_retry(factory,request_id,'APS_DISCARD_DRAFT',action);
  end if;
  if request_id is null then raise exception 'fulfillment_invalid'; end if;
  select * into draft from private.aps_combined_order_drafts d
    where d.factory_id=factory and d.parent_order_id=parent for update;
  if not found then raise exception 'aps_draft_not_found'; end if;
  if draft.confirmed_at is not null then raise exception 'aps_confirmed_order_locked' using errcode='22023'; end if;
  action:=jsonb_build_object('intent',intent,'evidence',public.aps_combined_order_draft(factory,parent));
  delete from private.aps_combined_order_drafts d
    where d.factory_id=factory and d.parent_order_id=parent returning d.parent_order_id into result;
  insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id)
    values(factory,request_id,auth.uid(),'APS_DISCARD_DRAFT',action,result);
  return result;
end$$;

create function private.aps_receipt_priority(f uuid, i uuid, l uuid) returns integer
language sql stable security definer set search_path='' as $$
  select min(array_position(array['urgent','high','normal','low'],r.priority))
  from public.production_requests r
  where r.factory_id=f and r.sales_order_line_id=l and r.request_type='SALES_PRODUCTION'
    and exists(select from private.aps_combined_order_drafts d
      where (d.factory_id,d.parent_order_id)=(f,i) and d.confirmed_at is not null)
$$;

create function public.aps_swap_unreceived_allocations(factory uuid, first_item uuid, first_line uuid,
  second_item uuid, second_line uuid, quantity numeric, reason text, request_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare
  left_job public.production_orders; right_job public.production_orders;
  left_draft private.aps_combined_order_drafts; right_draft private.aps_combined_order_drafts;
  left_allocation public.sales_incoming_allocations; right_allocation public.sales_incoming_allocations;
  left_order public.sales_orders; right_order public.sales_orders;
  intent jsonb; previous uuid;
begin
  perform private.aps_combined_require_view(factory);
  perform private.require_permission(factory,'orders','edit');
  if request_id is null or first_item is null or second_item is null or first_item=second_item
    or first_line is null or second_line is null or first_line=second_line
    or quantity is null or quantity<=0 or quantity>='Infinity'::numeric
    or coalesce(length(btrim(reason)),0) not between 1 and 2000 then
    raise exception 'aps_quantity_invalid' using errcode='22023';
  end if;
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'aps_draft_retry' using errcode='40001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(factory::text,0));
  perform private.fulfillment_lock(factory);
  perform private.aps_combined_require_view(factory);
  perform private.require_permission(factory,'orders','edit');
  intent:=jsonb_build_object('first_item',first_item,'first_line',first_line,
    'second_item',second_item,'second_line',second_line,'quantity',quantity,'reason',btrim(reason));
  previous:=private.fulfillment_retry(factory,request_id,'APS_SWAP_UNRECEIVED',intent);
  if previous is not null then return previous; end if;

  select * into left_job from public.production_orders o where (o.factory_id,o.id)=(factory,first_item) for update;
  select * into right_job from public.production_orders o where (o.factory_id,o.id)=(factory,second_item) for update;
  select * into left_draft from private.aps_combined_order_drafts d
    where (d.factory_id,d.parent_order_id)=(factory,first_item) and d.confirmed_at is not null;
  select * into right_draft from private.aps_combined_order_drafts d
    where (d.factory_id,d.parent_order_id)=(factory,second_item) and d.confirmed_at is not null;
  if left_draft.parent_order_id is null or right_draft.parent_order_id is null
    or left_job.status is distinct from 'planned' or right_job.status is distinct from 'planned'
    or left_job.actual_start is not null or right_job.actual_start is not null
    or left_job.expected_finish is null or right_job.expected_finish is null
    or (left_job.product_id,left_job.unit,left_draft.manufacturing_evidence)
        is distinct from (right_job.product_id,right_job.unit,right_draft.manufacturing_evidence)
    or (left_job.unit='piece' or exists(select from public.products p
          where (p.factory_id,p.id)=(factory,left_job.product_id) and p.length_parent_id is not null))
        and quantity<>trunc(quantity)
  then raise exception 'aps_manufacturing_mismatch' using errcode='22023'; end if;

  select s.* into left_order from public.sales_orders s join public.sales_order_lines l on (l.factory_id,l.order_id)=(s.factory_id,s.id)
    where (l.factory_id,l.id)=(factory,first_line) and s.status='approved' for share of s,l;
  select s.* into right_order from public.sales_orders s join public.sales_order_lines l on (l.factory_id,l.order_id)=(s.factory_id,s.id)
    where (l.factory_id,l.id)=(factory,second_line) and s.status='approved' for share of s,l;
  if left_order.id is null or right_order.id is null
    or right_job.expected_finish>coalesce(least(left_order.requested_delivery,left_order.promised_delivery),left_job.expected_finish)
    or left_job.expected_finish>coalesce(least(right_order.requested_delivery,right_order.promised_delivery),right_job.expected_finish)
  then raise exception 'aps_sales_commitment_change' using errcode='22023'; end if;

  select a.* into left_allocation from public.sales_incoming_allocations a
    where (a.factory_id,a.item_id,a.line_id)=(factory,first_item,first_line) for update;
  select a.* into right_allocation from public.sales_incoming_allocations a
    where (a.factory_id,a.item_id,a.line_id)=(factory,second_item,second_line) for update;
  if left_allocation.id is null or right_allocation.id is null
    or least(left_allocation.quantity,right_allocation.quantity)<quantity
    or greatest(left_allocation.received_quantity,right_allocation.received_quantity)>0
    then raise exception 'aps_quantity_exceeds_demand' using errcode='22023';
  end if;
  update public.sales_incoming_allocations a set quantity=a.quantity-aps_swap_unreceived_allocations.quantity
    where a.id in (left_allocation.id,right_allocation.id);
  insert into public.sales_incoming_allocations(factory_id,item_id,line_id,quantity)
    values(factory,first_item,second_line,quantity),(factory,second_item,first_line,quantity)
    on conflict on constraint sales_incoming_allocations_factory_id_line_id_item_id_key do update
      set quantity=public.sales_incoming_allocations.quantity+excluded.quantity;
  insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id)
    values(factory,request_id,auth.uid(),'APS_SWAP_UNRECEIVED',intent,first_item);
  return first_item;
end$$;

create function private.aps_legacy_pending(f uuid, e uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from private.aps_combined_order_drafts d
    join public.production_entries p on (p.factory_id,p.order_id)=(d.factory_id,d.parent_order_id)
    where (p.factory_id,p.id)=(f,e) and d.confirmed_at is not null
      and not exists(select from private.manufactured_outputs h where (h.factory_id,h.entry_id)=(f,e))
      and not exists(select from public.production_receipt_acknowledgments a where (a.factory_id,a.entry_id)=(f,e)))
$$;

create function private.aps_allocate_legacy_receipt(f uuid,e uuid) returns void
language plpgsql security definer set search_path='' as $$
declare allocation record; unallocated numeric; take numeric; job public.production_orders;
begin
  select o.* into job from public.production_orders o
    join public.production_entries p on (p.factory_id,p.order_id)=(o.factory_id,o.id)
    join private.aps_combined_order_drafts d on (d.factory_id,d.parent_order_id)=(o.factory_id,o.id)
    where (p.factory_id,p.id)=(f,e) and d.confirmed_at is not null;
  if not found then return; end if;
  select received_good into strict unallocated from public.finished_goods_entry_receipts r
    where (r.factory_id,r.entry_id)=(f,e);
  for allocation in
    select a.id,a.line_id,a.quantity from public.sales_incoming_allocations a
    join public.sales_order_lines l on (l.factory_id,l.id)=(a.factory_id,a.line_id)
    join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.order_id)
    where (a.factory_id,a.item_id)=(f,job.id) and a.quantity>0 and s.status='approved'
    order by private.aps_receipt_priority(f,job.id,a.line_id),s.requested_delivery nulls last,s.created_at,a.id
    for update of a
  loop
    take:=least(unallocated,allocation.quantity);
    exit when take<=0;
    perform private.reserve_finished(f,allocation.line_id,take);
    update public.sales_incoming_allocations a set quantity=a.quantity-take,received_quantity=a.received_quantity+take
      where a.id=allocation.id;
    unallocated:=unallocated-take;
  end loop;
  perform private.reserve_received_stock(f,job.product_id,job.unit);
end$$;

create function private.aps_guard_confirmed_order() returns trigger
language plpgsql security definer set search_path='' as $$
declare draft private.aps_combined_order_drafts; target_line uuid;
  route private.production_input_routes; route_count integer; latest_recipe uuid; recipe_hash text;
begin
  select * into draft from private.aps_combined_order_drafts d
    where (d.factory_id,d.parent_order_id)=(old.factory_id,old.id) and d.confirmed_at is not null;
  if not found then
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if tg_op='DELETE' then raise exception 'aps_confirmed_order_locked' using errcode='22023'; end if;
  if (new.product_id,new.unit,new.target_quantity,new.request_id) is distinct from
     (old.product_id,old.unit,old.target_quantity,old.request_id) or new.status='cancelled'
  then raise exception 'aps_confirmed_order_locked' using errcode='22023'; end if;
  if new.status<>'active' and new.line_id is not distinct from old.line_id then return new; end if;
  target_line:=case when new.status='active' then coalesce(new.actual_line_id,new.line_id) else new.line_id end;
  if target_line is null then return new; end if;
  select count(*) into route_count from private.production_input_routes r
    join public.production_routing_steps s on s.id=r.routing_step_id
    join public.work_centers w on w.id=s.work_center_id
    where r.factory_id=new.factory_id and r.product_id=new.product_id and w.line_id=target_line;
  if route_count>1 then raise exception 'aps_manufacturing_mismatch' using errcode='22023'; end if;
  if route_count=1 then
    select r.* into route from private.production_input_routes r
    join public.production_routing_steps s on s.id=r.routing_step_id
    join public.work_centers w on w.id=s.work_center_id
    where r.factory_id=new.factory_id and r.product_id=new.product_id and w.line_id=target_line;
  else
    select r.* into route from private.production_input_routes r
    where r.factory_id=new.factory_id and r.product_id=new.product_id and r.scope='00000000-0000-0000-0000-000000000000';
  end if;
  select b.id into latest_recipe from public.products p join public.bom_versions b
    on (b.factory_id,b.product_id)=(p.factory_id,coalesce(p.formula_product_id,p.length_parent_id,p.id))
    where (p.factory_id,p.id)=(new.factory_id,new.product_id) and b.output_unit='kg'
    order by b.version desc,b.created_at desc,b.id desc limit 1;
  select encode(sha256(convert_to(jsonb_agg(to_jsonb(b) order by b.id)::text,'UTF8')),'hex') into recipe_hash
    from public.bom_items b where (b.factory_id,b.bom_id)=(new.factory_id,latest_recipe);
  if latest_recipe is distinct from draft.recipe_id
    or recipe_hash is distinct from draft.manufacturing_evidence->>'recipe_content_hash'
    or route.mode is distinct from draft.manufacturing_evidence->>'route_mode'
    or route.scope::text is distinct from draft.manufacturing_evidence->>'route_scope'
    or route.revision::text is distinct from draft.manufacturing_evidence->>'route_revision'
  then raise exception 'aps_manufacturing_mismatch' using errcode='22023'; end if;
  return new;
end$$;

create trigger aps_confirmed_order_guard before update or delete on public.production_orders
for each row execute function private.aps_guard_confirmed_order();

create function public.aps_combined_planning_read(factory uuid, item uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  perform private.aps_combined_require_view(factory);
  if item is not null then
    with original as (
      select coalesce(l.sales_line_id,l.source_item_id) as demand_id,l.sales_line_id,l.purpose,
        sum(l.proposed_quantity) as quantity,min(r.required_by) as required_by,
        string_agg(source.code,', ' order by source.code) as source
      from private.aps_combined_demand_links l
      join public.production_orders source on (source.factory_id,source.id)=(l.factory_id,l.source_item_id)
      join public.production_requests r on (r.factory_id,r.id)=(l.factory_id,l.source_request_id)
      where (l.factory_id,l.parent_order_id)=(factory,item)
      group by coalesce(l.sales_line_id,l.source_item_id),l.sales_line_id,l.purpose
    ), current_allocation as (
      select a.line_id,a.quantity,a.received_quantity from public.sales_incoming_allocations a
      where (a.factory_id,a.item_id)=(factory,item)
        and (a.quantity>0 or a.received_quantity>0)
    )
    select jsonb_build_object('reference',o.code,'quantity',d.total_quantity,'unit',d.unit,'confirmed_at',d.confirmed_at,
      'alternatives',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'code',p.code) order by p.expected_finish),'[]')
        from private.aps_combined_order_drafts sibling
        join public.production_orders p on (p.factory_id,p.id)=(sibling.factory_id,sibling.parent_order_id)
        where sibling.factory_id=factory and sibling.confirmed_at is not null and p.id<>o.id
          and p.status='planned' and p.actual_start is null and p.expected_finish is not null
          and o.status='planned' and o.actual_start is null and o.expected_finish is not null
          and (p.product_id,p.unit,sibling.manufacturing_evidence)=(o.product_id,o.unit,d.manufacturing_evidence)),
      'demands',(select jsonb_agg(jsonb_build_object(
        'id',coalesce(l.demand_id,a.line_id),'source',l.source,'sales',s.code,
        'purpose',coalesce(l.purpose,'SALES_PRODUCTION'),'quantity',coalesce(l.quantity,0),
        'incoming',a.quantity,'deadline',case when s.id is not null then s.requested_delivery else l.required_by end,
        'warehouse_allocated',coalesce(a.received_quantity,0),'customer_delivered',sl.dispatched_quantity)
        order by (s.id is null),private.aps_receipt_priority(factory,item,sl.id),
          s.requested_delivery nulls last,s.created_at,coalesce(l.demand_id,a.line_id))
        from original l full join current_allocation a on a.line_id=l.sales_line_id
        left join public.sales_order_lines sl on (sl.factory_id,sl.id)=(factory,coalesce(l.sales_line_id,a.line_id))
        left join public.sales_orders s on (s.factory_id,s.id)=(sl.factory_id,sl.order_id)))
    into result from private.aps_combined_order_drafts d
    join public.production_orders o on (o.factory_id,o.id)=(d.factory_id,d.parent_order_id)
    where (d.factory_id,d.parent_order_id)=(factory,item) and d.confirmed_at is not null;
    return coalesce(result,'{}'::jsonb);
  end if;
  return jsonb_build_object(
    'drafts',(select coalesce(jsonb_agg(to_jsonb(d) order by d.created_at desc),'[]')
      from (select parent_order_id,product_id,candidate_line_id,total_quantity,unit,created_at
        from private.aps_combined_order_drafts
        where factory_id=factory and confirmed_at is null order by created_at desc limit 40) d),
    'sources',(select coalesce(jsonb_agg(to_jsonb(c) order by c.code),'[]')
      from (select o.id,o.code,o.product_id,o.unit,o.target_quantity as quantity,r.request_type,
          private.material_requirement_inputs(factory,o.id)->>'recipe' as recipe
        from public.production_orders o join public.production_requests r on (r.factory_id,r.id)=(o.factory_id,o.request_id)
        where o.factory_id=factory and o.status='planned' and o.line_id is null and o.actual_start is null
          and o.produced_quantity=0 and o.quality_origin_rejection_id is null and o.planning_locked_at is null
          and r.request_type in ('SALES_PRODUCTION','STOCK_REPLENISHMENT')
          and not exists(select from private.aps_combined_demand_links l
            where l.factory_id=factory and l.source_item_id=o.id)
        order by o.code desc limit 100) c where c.recipe is not null));
end$$;

-- Use the existing posting and reservation loops. The extra ordering keys are
-- null for standalone work, preserving its previous ordering.
do $definition$
declare body text; revised text;
begin
  body:=pg_get_functiondef('public.aps_create_combined_order_draft(uuid,uuid,uuid,jsonb)'::regprocedure);
  revised:=replace(body,'select * into existing from private.aps_combined_order_drafts d',
    'if exists(select from public.fulfillment_commands c where c.factory_id=factory and c.operation=''APS_DISCARD_DRAFT''
      and c.result_id=parent) then raise exception ''aps_draft_not_found''; end if;
    select * into existing from private.aps_combined_order_drafts d');
  if revised=body then raise exception 'aps_draft_creation_contract_changed'; end if;
  execute revised;
  body:=pg_get_functiondef('public.aps_combined_order_draft(uuid,uuid)'::regprocedure);
  revised:=replace(body,'''status'',''DRAFT'',','''status'',case when d.confirmed_at is null then ''DRAFT'' else ''CONFIRMED'' end,');
  revised:=replace(revised,'''operational'',false,','''operational'',d.confirmed_at is not null,');
  if revised=body then raise exception 'aps_draft_reader_contract_changed'; end if;
  execute revised;
  body:=pg_get_functiondef('public.receive_manufactured_output(uuid,uuid,jsonb,bigint,uuid)'::regprocedure);
  revised:=replace(body,'order by so.created_at,ia.id for update of ia',
    'order by private.aps_receipt_priority(factory,ia.item_id,ia.line_id),
      case when private.aps_receipt_priority(factory,ia.item_id,ia.line_id) is not null then so.requested_delivery end nulls last,
      so.created_at,ia.id for update of ia');
  if revised=body then raise exception 'aps_manufactured_receipt_contract_changed'; end if;
  execute revised;
  body:=pg_get_functiondef('private.capture_finished_good()'::regprocedure);
  revised:=replace(body,'order by s.created_at,t_a.id for update of t_a',
    'order by private.aps_receipt_priority(new.factory_id,t_a.item_id,t_a.line_id),
      case when private.aps_receipt_priority(new.factory_id,t_a.item_id,t_a.line_id) is not null then s.requested_delivery end nulls last,
      s.created_at,t_a.id for update of t_a');
  if revised=body then raise exception 'aps_legacy_receipt_contract_changed'; end if;
  body:=revised;
  revised:=replace(body,'leftover:=greatest(delta,0);',
    'if private.aps_legacy_pending(new.factory_id,new.id) then return new; end if;
     leftover:=greatest(delta,0);');
  if revised=body then raise exception 'aps_legacy_credit_contract_changed'; end if;
  execute revised;
  body:=pg_get_functiondef('private.output_source_held(uuid,uuid)'::regprocedure);
  revised:=replace(body,'select exists(select 1 from private.manufactured_outputs',
    'select private.aps_legacy_pending(f,e) or exists(select 1 from private.manufactured_outputs');
  if revised=body then raise exception 'aps_stock_availability_contract_changed'; end if;
  execute revised;
  body:=pg_get_functiondef('private.apply_supply_command(uuid,text,jsonb,uuid)'::regprocedure);
  revised:=replace(body,
    'insert into public.production_receipt_acknowledgments values(factory,target,auth.uid(),clock_timestamp()) on conflict do nothing;result:=target;',
    'insert into public.production_receipt_acknowledgments values(factory,target,auth.uid(),clock_timestamp()) on conflict do nothing;
     if found then perform private.aps_allocate_legacy_receipt(factory,target); end if;
     result:=target;');
  if revised=body then raise exception 'aps_legacy_acknowledgment_contract_changed'; end if;
  execute revised;
end $definition$;

revoke all on function private.aps_receipt_priority(uuid,uuid,uuid),private.aps_legacy_pending(uuid,uuid),
  private.aps_allocate_legacy_receipt(uuid,uuid),private.aps_guard_confirmed_order() from public,anon,authenticated,service_role;
revoke all on function public.aps_confirm_combined_order(uuid,uuid),
  public.aps_discard_combined_draft(uuid,uuid,uuid),public.aps_combined_planning_read(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_confirm_combined_order(uuid,uuid),
  public.aps_discard_combined_draft(uuid,uuid,uuid),public.aps_combined_planning_read(uuid,uuid) to authenticated;
revoke all on function public.aps_swap_unreceived_allocations(uuid,uuid,uuid,uuid,uuid,numeric,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_swap_unreceived_allocations(uuid,uuid,uuid,uuid,uuid,numeric,text,uuid)
  to authenticated;

commit;
