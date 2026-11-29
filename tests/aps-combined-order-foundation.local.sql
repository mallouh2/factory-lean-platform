-- Run only after the Phase 1A migration has been approved for the canonical preview.
-- Synthetic factory, memberships and commands are scoped to this rolled-back transaction.
begin;
set local statement_timeout='30s';
set local lock_timeout='5s';

do $guard$
begin
  if inet_server_addr()<>'127.0.0.1'::inet or inet_server_port()<>29719
    or current_database()<>'factory_lean_quality_local'
    or lower(replace(current_setting('data_directory'),chr(92),'/'))<>'d:/factorylean/preview/review-20261108/data'
  then raise exception 'Unexpected local database';end if;
end $guard$;

create function pg_temp.combined_assert(result boolean, message text) returns void language plpgsql as $$
begin
  if result is distinct from true then raise exception '%',message;end if;
end $$;

create function pg_temp.combined_reject(f uuid,l uuid,demands jsonb,expected text) returns void language plpgsql as $$
begin
  perform public.aps_create_combined_order_draft(f,gen_random_uuid(),l,demands);
  raise exception 'Expected rejection %',expected;
exception when others then
  if sqlerrm<>expected then raise;end if;
end $$;

create function pg_temp.combined_sale(f uuid,p uuid, due timestamptz,customer text) returns uuid
language plpgsql as $$
declare sale uuid; source uuid;
begin
  sale:=public.create_sales_order(f,jsonb_build_object('customer_reference',customer,'requested_delivery',due,
    'lines',jsonb_build_array(jsonb_build_object('product_id',p,'quantity',30,'unit','meter'))),gen_random_uuid());
  perform public.approve_sales_order(f,sale,gen_random_uuid());
  select o.id into strict source from public.production_orders o
  join public.production_requests r on r.factory_id=f and r.id=o.request_id
  join public.sales_order_lines l on l.factory_id=f and l.id=r.sales_order_line_id
  where o.factory_id=f and o.product_id=p and l.order_id=sale;
  return source;
end $$;

create function pg_temp.combined_link(i uuid,r uuid,q text) returns jsonb
language sql immutable as $$select jsonb_build_object('source_item_id',i,'recipe_id',r,'quantity',q)$$;

do $scenario$
declare
  x jsonb; f uuid; a uuid; viewer uuid; p uuid; other_product uuid; l uuid; m uuid; standalone uuid;
  recipe uuid; stale_recipe uuid; other_recipe uuid; resin uuid; stock_request uuid; stock_item uuid;
  dated_early uuid; dated_late uuid; undated uuid; customer_for_stock uuid; different_product uuid;
  dated_early_due timestamptz:=date_trunc('minute',clock_timestamp())+interval '2 days';
  dated_late_due timestamptz:=dated_early_due+interval '1 day';
  input jsonb; draft jsonb; mixed jsonb; parent uuid:=gen_random_uuid(); stock_level numeric;
  before_evidence jsonb; after_evidence jsonb;
  post_mode text:=current_setting('test.aps_posting_mode',true);
  recording jsonb; review jsonb; recorded_entry uuid; output_id uuid; group_id uuid:=gen_random_uuid();
  record_key uuid:=gen_random_uuid(); receipt_key uuid:=gen_random_uuid(); receipt_revision bigint;
  payload jsonb; receipt_payload jsonb; warehouse uuid; late_line uuid; early_line uuid;
  supply_request uuid; supply_row uuid;
  step_id uuid; wip_id uuid:=gen_random_uuid(); wip_warehouse uuid;
  discard_key uuid:=gen_random_uuid();
  swap_key uuid:=gen_random_uuid(); mixed_line uuid; mixed_parent uuid;
begin
  x:=mp_test.fixture('aps-1a-'||gen_random_uuid());
  f:=(x->>'factory')::uuid; a:=(x->>'owner')::uuid; viewer:=(x->>'viewer')::uuid;
  p:=(x->>'product')::uuid; l:=(x->>'line')::uuid; m:=(x->>'machine')::uuid; standalone:=(x->>'item')::uuid;
  perform public.update_settings(f,'Phase 1A rollback fixture','UTC',null);
  perform public.configure_working_calendar(f,127,'00:00','23:59');
  insert into public.materials(factory_id,name,code,unit,inventory_kind)
    values(f,'Synthetic pipe resin','APS-R','kg','RAW_MATERIAL') returning id into resin;
  insert into public.products(factory_id,name,code,unit,stock_unit,unit_weight_kg)
    values(f,'Pipe with a different cut specification','APS-OTHER','meter','meter',.5) returning id into other_product;
  insert into public.work_center_capabilities(factory_id,work_center_id,product_id,rate,rate_unit,setup_minutes)
    values(f,m,other_product,100,'meter',5);
  insert into public.bom_versions(factory_id,product_id,version,batch_quantity,output_unit,created_by)
    values(f,p,1,1,'kg',a) returning id into stale_recipe;
  insert into public.bom_versions(factory_id,product_id,version,batch_quantity,output_unit,created_by)
    values(f,p,2,1,'kg',a) returning id into recipe;
  insert into public.bom_versions(factory_id,product_id,version,batch_quantity,output_unit,created_by)
    values(f,other_product,1,1,'kg',a) returning id into other_recipe;
  insert into public.bom_items(factory_id,bom_id,material_id,quantity,unit)
    values(f,recipe,resin,1,'kg'),(f,stale_recipe,resin,.95,'kg'),(f,other_recipe,resin,1,'kg');
  insert into private.production_input_routes(factory_id,product_id,mode,scope,updated_by)
    values(f,p,'DIRECT_RAW','00000000-0000-0000-0000-000000000000',a),
          (f,other_product,'DIRECT_RAW','00000000-0000-0000-0000-000000000000',a);

  dated_late:=pg_temp.combined_sale(f,p,dated_late_due,'Later customer');
  undated:=pg_temp.combined_sale(f,p,null,'Undated customer');
  dated_early:=pg_temp.combined_sale(f,p,dated_early_due,'Earlier customer');
  customer_for_stock:=pg_temp.combined_sale(f,p,dated_late_due,'Customer paired with replenishment');
  different_product:=pg_temp.combined_sale(f,other_product,dated_early_due,'Different pipe');
  perform public.configure_product_stock(f,p,'MAKE_TO_STOCK','meter',1000,2000);
  stock_level:=private.projected_finished(f,p,'meter')+private.purchase_incoming(f,p,'meter');
  stock_request:=public.confirm_warehouse_replenishment(f,p,'produce','meter',stock_level,2000-stock_level,gen_random_uuid());
  select o.id into strict stock_item from public.production_orders o where o.factory_id=f and o.request_id=stock_request;

  select jsonb_build_array(
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.production_orders t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.production_requests t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.sales_orders t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.sales_order_lines t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.sales_incoming_allocations t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.finished_goods_movements t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.production_plan_revisions t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from private.production_execution_runs t where factory_id=f)
  ) into before_evidence;
  perform pg_temp.combined_reject(f,l,jsonb_build_array(
    pg_temp.combined_link(dated_early,recipe,'10'),pg_temp.combined_link(different_product,other_recipe,'5')),
    'aps_product_or_unit_mismatch');
  perform pg_temp.combined_reject(f,l,jsonb_build_array(
    pg_temp.combined_link(dated_early,recipe,'10'),pg_temp.combined_link(dated_late,stale_recipe,'5')),
    'aps_recipe_unverified_or_mismatched');
  perform pg_temp.combined_reject(f,l,jsonb_build_array(
    pg_temp.combined_link(dated_early,recipe,'10'),pg_temp.combined_link(dated_early,recipe,'5')),
    'aps_duplicate_demand');
  perform pg_temp.combined_reject(f,l,jsonb_build_array(
    pg_temp.combined_link(dated_early,recipe,'31'),pg_temp.combined_link(dated_late,recipe,'5')),
    'aps_quantity_exceeds_demand');
  perform pg_temp.combined_reject(f,l,jsonb_build_array(
    pg_temp.combined_link(dated_early,recipe,'0'),pg_temp.combined_link(dated_late,recipe,'5')),
    'aps_quantity_invalid');

  input:=jsonb_build_array(pg_temp.combined_link(undated,recipe,'3'),
    pg_temp.combined_link(dated_late,recipe,'8'),pg_temp.combined_link(dated_early,recipe,'10.5'));
  draft:=public.aps_create_combined_order_draft(f,parent,l,input);
  perform pg_temp.combined_assert(draft=public.aps_create_combined_order_draft(f,parent,l,input),'Exact retry did not recover the draft');
  perform pg_temp.combined_assert(draft->>'parent_order_id'=parent::text and (draft->>'total_quantity')::numeric=21.5
    and draft->>'operational'='false' and draft->>'recipe_id'=recipe::text,'Parent identity, recipe or total incorrect');
  perform pg_temp.combined_assert(draft#>>'{demands,0,source_item_id}'=dated_early::text
    and (draft#>>'{demands,0,requested_by_date}')::timestamptz=dated_early_due
    and draft#>>'{demands,1,source_item_id}'=dated_late::text
    and (draft#>>'{demands,1,requested_by_date}')::timestamptz=dated_late_due
    and draft#>>'{demands,2,source_item_id}'=undated::text and draft#>>'{demands,2,sales_follow_up}'='true',
    'Individual deadlines or dated and undated precedence lost');
  perform pg_temp.combined_assert((draft#>>'{demands,0,demand_quantity_at_creation}')::numeric=30
    and (draft#>>'{demands,0,eligible_quantity_at_creation}')::numeric=30
    and (draft#>>'{demands,0,proposed_quantity}')::numeric=10.5,
    'Partial coverage was treated as full or changed original demand');
  perform pg_temp.combined_reject(f,l,jsonb_build_array(
    pg_temp.combined_link(dated_early,recipe,'10'),pg_temp.combined_link(stock_item,recipe,'5')),
    'aps_duplicate_demand');

  mixed:=public.aps_create_combined_order_draft(f,gen_random_uuid(),l,jsonb_build_array(
    pg_temp.combined_link(stock_item,recipe,'10'),pg_temp.combined_link(customer_for_stock,recipe,'5')));
  perform pg_temp.combined_assert((mixed->>'total_quantity')::numeric=15
    and mixed#>>'{demands,0,purpose}'='SALES_PRODUCTION' and mixed#>>'{demands,1,purpose}'='STOCK_REPLENISHMENT',
    'Customer and confirmed replenishment lineage or priority incorrect');

  perform set_config('request.jwt.claim.sub',viewer::text,true);
  begin
    perform public.aps_combined_order_draft(f,parent);
    raise exception 'Unauthorized reader permitted';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.aps_create_combined_order_draft(f,gen_random_uuid(),l,input);
    raise exception 'Unauthorized writer permitted';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',a::text,true);
  select jsonb_build_array(
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.production_orders t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.production_requests t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.sales_orders t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.sales_order_lines t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.sales_incoming_allocations t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.finished_goods_movements t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from public.production_plan_revisions t where factory_id=f),
    (select jsonb_agg(to_jsonb(t) order by t.id) from private.production_execution_runs t where factory_id=f)
  ) into after_evidence;
  perform pg_temp.combined_assert(before_evidence=after_evidence,'Draft wrote to an operational table');
  perform pg_temp.combined_assert(not exists(select from public.production_entries where factory_id=f)
    and not exists(select from public.inventory_transactions where factory_id=f)
    and not exists(select from private.production_stock_consumption where factory_id=f),
    'Draft generated production or stock entries');
  begin
    perform public.plan_product_item(f,parent,l,clock_timestamp()+interval '10 minutes');
    raise exception 'Draft could be scheduled as an operational order';
  exception when others then
    if sqlerrm<>'not_found' then raise;end if;
  end;
  begin
    perform public.start_product_item(f,parent);
    raise exception 'Draft could start as an operational order';
  exception when others then
    if sqlerrm<>'not_found' then raise;end if;
  end;
  perform public.plan_product_item(f,standalone,(x->>'other_line')::uuid,clock_timestamp()+interval '10 minutes');
  perform pg_temp.combined_assert(exists(select from public.production_plan_revisions where factory_id=f and item_id=standalone),
    'Existing standalone planning stopped working');
  raise notice 'PASS combined lineage, ranking, partial coverage, eligibility, retries, permissions, unchanged ledger and standalone Planning';

  if current_setting('test.aps_execution',true)='on' then
    perform set_config('request.jwt.claim.sub',viewer::text,true);
    begin
      perform public.aps_confirm_combined_order(f,parent);
      raise exception 'Unauthorized confirmation permitted';
    exception when insufficient_privilege then null;
    end;
    perform set_config('request.jwt.claim.sub',a::text,true);
    perform pg_temp.combined_assert((public.aps_combined_planning_read(f)->'drafts') @>
      jsonb_build_array(jsonb_build_object('parent_order_id',parent)), 'Planning draft list omitted a draft');
    begin
      perform pg_temp.combined_assert(public.aps_discard_combined_draft(f,parent,discard_key)=parent,
        'Discard did not return original draft ID');
      perform pg_temp.combined_assert(public.aps_discard_combined_draft(f,parent,discard_key)=parent
        and not exists(select from private.aps_combined_demand_links where parent_order_id=parent),
        'Discard did not release draft claims idempotently');
      begin
        perform public.aps_create_combined_order_draft(f,parent,l,input);
        raise exception 'Discarded draft resurrected on replay';
      exception when others then
        if sqlerrm<>'aps_draft_not_found' then raise; end if;
      end;
      raise sqlstate 'P1BT1';
    exception when sqlstate 'P1BT1' then null;
    end;
    begin
      update public.bom_items set quantity=quantity+.1 where bom_id=recipe;
      perform public.aps_confirm_combined_order(f,parent);
      raise exception 'Changed recipe contents were accepted';
    exception when others then
      if sqlerrm<>'aps_manufacturing_mismatch' then raise; end if;
    end;
    draft:=public.aps_confirm_combined_order(f,parent);
    perform pg_temp.combined_assert(draft=public.aps_confirm_combined_order(f,parent),
      'Same actor confirmation retry was not idempotent');
    perform pg_temp.combined_assert(exists(
      select from public.production_orders o join public.production_requests r on (r.factory_id,r.id)=(o.factory_id,o.request_id)
      where o.id=parent and o.status='planned' and o.line_id is null and o.target_quantity=21.5
        and r.request_type='APS_COMBINED' and r.required_by=dated_early_due
    ), 'Confirmation did not create exactly one unscheduled parent with the preserved deadline');
    perform pg_temp.combined_assert((select sum(quantity)=21.5 and count(*)=3
      from public.sales_incoming_allocations where factory_id=f and item_id=parent),
      'Customer allocations were not transferred to the parent');
    perform pg_temp.combined_assert((select target_quantity=19.5
      from public.production_orders where factory_id=f and id=dated_early),
      'Uncombined source demand was lost');
    mixed_parent:=(mixed->>'parent_order_id')::uuid;
    perform public.aps_confirm_combined_order(f,mixed_parent);
    perform pg_temp.combined_assert((select sum(quantity)=5 and count(*)=1
      from public.sales_incoming_allocations where factory_id=f and item_id=(mixed->>'parent_order_id')::uuid),
      'Warehouse replenishment was incorrectly reserved for a customer');
    perform public.plan_product_item(f,parent,l,clock_timestamp()+interval '2 minutes');
    begin
      select d.sales_line_id into strict early_line from private.aps_combined_demand_links d where d.source_item_id=dated_early;
      select d.sales_line_id into strict mixed_line from private.aps_combined_demand_links d where d.source_item_id=customer_for_stock;
      perform public.plan_product_item(f,mixed_parent,(x->>'other_line')::uuid,clock_timestamp()+interval '3 hours');
      perform pg_temp.combined_assert(public.aps_swap_unreceived_allocations(f,parent,early_line,
        mixed_parent,mixed_line,2,'Rollback capacity reassignment',swap_key)=parent,'Allocation swap did not commit');
      perform pg_temp.combined_assert(public.aps_swap_unreceived_allocations(f,parent,early_line,
        mixed_parent,mixed_line,2,'Rollback capacity reassignment',swap_key)=parent,'Allocation swap replay failed');
      perform pg_temp.combined_assert((select a.quantity=2 from public.sales_incoming_allocations a
        where a.item_id=mixed_parent and a.line_id=early_line)
        and (select a.quantity=2 from public.sales_incoming_allocations a
        where a.item_id=parent and a.line_id=mixed_line)
        and (select sum(a.quantity)=30 from public.sales_incoming_allocations a where a.line_id=early_line)
        and (select sum(a.quantity)=30 from public.sales_incoming_allocations a where a.line_id=mixed_line),
        'Swap changed a customer commitment or repeated the transfer');
      perform pg_temp.combined_assert((public.aps_combined_planning_read(f,parent)->'demands')
        @>jsonb_build_array(jsonb_build_object('id',mixed_line,'quantity',0,'incoming',2)),
        'Planning omitted the audited incoming reassignment');
      raise sqlstate 'P1BT2';
    exception when sqlstate 'P1BT2' then null;
    end;
    perform pg_temp.combined_assert(exists(select from public.production_plan_revisions where factory_id=f and item_id=parent),
      'Confirmed parent did not go through ordinary Planning');
    perform pg_temp.combined_assert(not exists(select from public.production_entries where factory_id=f)
      and not exists(select from public.finished_goods_movements where factory_id=f)
      and not exists(select from public.inventory_transactions where factory_id=f),
      'Confirmation or Planning posted physical records');
    raise notice 'PASS Phase 1B confirmation, authorization, remaining demand, mixed purpose, existing Planning and retry';

    if post_mode in ('legacy','manufactured') then
      perform public.configure_production_shift(f,'APS fixture shift','Shift fixture',
        ((clock_timestamp()+interval '1 second') at time zone 'UTC')::time,
        ((clock_timestamp()+interval '2 hours') at time zone 'UTC')::time);
      perform pg_sleep(1.15);
      update private.production_recording_v3_activation set enabled=true,schema_contract_version=3 where factory_id=f;
      perform public.production_stock_action(f,'ENABLE','{}',gen_random_uuid());
      perform public.receive_warehouse_stock(f,resin,'material','kg',100,'opening_balance');
      supply_request:=(public.production_stock_action(f,'REQUEST',jsonb_build_object('rows',
        jsonb_build_array(jsonb_build_object('material',resin,'quantity','100'))),gen_random_uuid())->>'id')::uuid;
      select s.id into strict supply_row from private.production_supply_rows s where s.request_id=supply_request;
      perform public.production_stock_action(f,'DELIVER',jsonb_build_object('id',supply_request,'revision',1,
        'physical_confirmation',true,'rows',jsonb_build_array(jsonb_build_object('id',supply_row,'quantity','100'))),gen_random_uuid());
      if post_mode='manufactured' then
        insert into public.production_routing_steps(factory_id,product_id,position,kind,work_center_id)
        values(f,p,1,'work_center',m) returning id into step_id;
        perform public.factory_warehouse_command(f,'DEFAULTS',null,'{}',null,gen_random_uuid());
        select id into strict warehouse from public.factory_warehouses where factory_id=f and storage_class='FINISHED';
        select id into strict wip_warehouse from public.factory_warehouses where factory_id=f and storage_class='SEMI_FINISHED';
        perform private.set_manufactured_output_activation(f,true,0,'Rollback-only APS Phase 1B acceptance');
      end if;
      perform public.start_product_item(f,parent);
      payload:=late_test.payload(x||jsonb_build_object('item',parent),8)||jsonb_build_object(
        'startup_id',gen_random_uuid(),
        'startup_at',(select actual_start from public.production_orders where id=parent),
        'startup_kg',.25,'scrap_kg',.75);
      select l.sales_line_id into early_line from private.aps_combined_demand_links l where l.source_item_id=dated_early;
      select l.sales_line_id into late_line from private.aps_combined_demand_links l where l.source_item_id=dated_late;
      if post_mode='manufactured' then
        payload:=payload||jsonb_build_object('unfinished',2,'remaining_work','Fixture finishing operation',
          'output_groups',jsonb_build_array(jsonb_build_object('id',group_id,'quantity','8','missing_operations','[]'::jsonb),
          jsonb_build_object('id',wip_id,'quantity','2','missing_operations',jsonb_build_array(step_id))));
        recording:=public.record_manufactured_output(f,payload,record_key);
        recorded_entry:=(recording->>'entry_id')::uuid;
        perform pg_temp.combined_assert(
          (recording-'replayed')=(public.record_manufactured_output(f,payload,record_key)-'replayed'),
          'Manufactured record was not idempotent');
        output_id:=(public.manufactured_output_read(f,'entry',recorded_entry,0)#>>'{rows,0,id}')::uuid;
        perform pg_temp.combined_assert(not exists(select from public.finished_goods_movements where factory_id=f and kind='production_receipt'),
          'Manufactured recording credited finished stock early');
        review:=public.manufactured_output_command(f,'QUALITY',output_id,jsonb_build_object(
          'total','10','rejected','0','reason','Initial inspection in rollback fixture',
          'groups',jsonb_build_array(jsonb_build_object('id',group_id,'quantity','8','released','8','missing_operations','[]'::jsonb),
          jsonb_build_object('id',wip_id,'quantity','2','released','2','missing_operations',jsonb_build_array(step_id)))),
          1,gen_random_uuid());
        review:=public.manufactured_output_command(f,'QUALITY',output_id,jsonb_build_object(
          'total','10','rejected','2','actual_rejected_kg','1','reason','Two units rejected in rollback fixture',
          'groups',jsonb_build_array(jsonb_build_object('id',group_id,'quantity','6','released','6','missing_operations','[]'::jsonb),
          jsonb_build_object('id',wip_id,'quantity','2','released','2','missing_operations',jsonb_build_array(step_id)))),
          (review->>'revision')::bigint,gen_random_uuid());
        perform pg_temp.combined_assert(not exists(select from public.finished_goods_movements where factory_id=f and kind='production_receipt'),
          'Manufactured Quality release credited finished stock early');
        receipt_payload:=jsonb_build_object('group_id',group_id,'quantity','6',
          'warehouse_id',warehouse,'physical_confirmation',true);
        receipt_revision:=(review->>'revision')::bigint;
        review:=public.receive_manufactured_output(f,output_id,receipt_payload,receipt_revision,receipt_key);
        perform pg_temp.combined_assert(review=public.receive_manufactured_output(f,output_id,receipt_payload,receipt_revision,receipt_key),
          'Manufactured receipt was not idempotent');
        perform public.receive_manufactured_output(f,output_id,jsonb_build_object('group_id',wip_id,'quantity','2',
          'warehouse_id',wip_warehouse,'physical_confirmation',true),(review->>'revision')::bigint,gen_random_uuid());
        perform pg_temp.combined_assert((select sum(warehouse_quantity)=2 from public.unfinished_lots
          where factory_id=f and source_entry_id=recorded_entry),'Recoverable output was not preserved in WIP');
        perform pg_temp.combined_assert(coalesce((select sum(stock_delta) from public.finished_goods_movements
          where factory_id=f and kind='production_receipt' and finished_goods_movements.entry_id=recorded_entry),0)=6,
          'Warehouse did not credit exactly six accepted units');
        begin
          review:=public.manufactured_output_command(f,'QUALITY',output_id,jsonb_build_object(
            'total','10','rejected','3','actual_rejected_kg','1.5','reason','Rollback probe of allocated finished stock',
            'groups',jsonb_build_array(jsonb_build_object('id',group_id,'quantity','5','released','5','missing_operations','[]'::jsonb),
            jsonb_build_object('id',wip_id,'quantity','2','released','2','missing_operations',jsonb_build_array(step_id)))),
            (select max(e.revision) from private.manufactured_output_events e
              where e.output_id=(select h.id from private.manufactured_outputs h where h.entry_id=recorded_entry)),gen_random_uuid());
          perform pg_temp.combined_assert(review->>'reconciliation_pending'='true'
            and review->>'accounting_applied'='false' and review->'blockers' @> '["output_stock_unavailable"]'::jsonb
            and exists(select from private.output_hold_rows(f) h
              where h.output_id=(select o.id from private.manufactured_outputs o where o.entry_id=recorded_entry) and h.finished),
            'Reducing allocated received output did not hold the source and preserve applied accounting');
          perform pg_temp.combined_assert((select on_hand=6 and reserved=6 from public.finished_goods_balances
            where factory_id=f and product_id=p and unit='meter') and private.output_stock_free(f,p,'meter')=0,
            'Pending post-receipt correction changed the reservation or made the source available');
          raise sqlstate 'P1BQH';
        exception when sqlstate 'P1BQH' then null;
        end;
      else
        recording:=public.record_lean_production(f,payload,record_key);
        recorded_entry:=(recording->>'id')::uuid;
        perform pg_temp.combined_assert((select count(*)=1 and sum(stock_delta)=8 from public.finished_goods_movements
          where factory_id=f and kind='production_receipt'),'Legacy recording did not credit finished stock once');
        perform pg_temp.combined_assert(private.output_stock_free(f,p,'meter')=0,
          'Unacknowledged legacy APS goods were available for another promise');
        perform pg_temp.combined_assert((select sum(received_quantity)=0 from public.sales_incoming_allocations where item_id=parent),
          'Legacy APS goods were allocated before acknowledgment');
        receipt_payload:=jsonb_build_object('entry',recorded_entry);
        perform public.supply_command(f,'acknowledge_good',receipt_payload,receipt_key);
        perform public.supply_command(f,'acknowledge_good',receipt_payload,receipt_key);
        perform pg_temp.combined_assert((select count(*)=1 and sum(stock_delta)=8 from public.finished_goods_movements
          where factory_id=f and kind='production_receipt'),'Warehouse acknowledgment changed physical inventory');
      end if;
      if post_mode='manufactured' then
        perform pg_temp.combined_assert((select sum(received_quantity)=6 from public.sales_incoming_allocations
          where item_id=parent and line_id=early_line),'Manufactured early deadline was not allocated first');
      else
        perform pg_temp.combined_assert((select sum(received_quantity)=8 from public.sales_incoming_allocations
          where item_id=parent and line_id=early_line),'Legacy early deadline was not allocated first');
      end if;
      perform pg_temp.combined_assert((select sum(received_quantity)=0 from public.sales_incoming_allocations
        where item_id=parent and line_id=late_line),'Later deadline consumed priority inventory');
      perform pg_temp.combined_assert((select count(*)=1 and sum(original_scrap_kg)=.75
        from public.production_entries where factory_id=f and order_id=parent),'Scrap or physical entry was duplicated');
      perform pg_temp.combined_assert(not exists(select from public.sales_order_lines where factory_id=f and dispatched_quantity<>0),
        'Receipt incorrectly dispatched customer quantities');
      perform pg_temp.combined_assert((select count(*)=1 and sum(quantity)=case when post_mode='manufactured' then 5.75 else 4.75 end
        from private.production_stock_consumption where factory_id=f and entry_id=recorded_entry),
        'Actual material consumption did not include total scrap exactly once');
      if post_mode='legacy' then
        recording:=public.record_lean_production(f,late_test.payload(x||jsonb_build_object('item',parent),13.5),gen_random_uuid());
        perform public.supply_command(f,'acknowledge_good',jsonb_build_object('entry',recording->>'id'),gen_random_uuid());
        perform public.finish_product_item(f,parent);
        perform pg_temp.combined_assert((select count(*)=2 and sum(stock_delta)=21.5 from public.finished_goods_movements
          where factory_id=f and kind='production_receipt')
          and (select sum(received_quantity)=21.5 and sum(quantity)=0
            from public.sales_incoming_allocations where item_id=parent)
          and (select status='completed' from public.production_orders where id=parent)
          and not exists(select from public.sales_order_lines where factory_id=f and dispatched_quantity<>0),
          'Finished combined run did not conserve production, stock, allocations and dispatch');
        perform public.plan_product_item(f,mixed_parent,l,clock_timestamp()+interval '45 minutes');
        perform public.start_product_item(f,mixed_parent);
        recording:=public.record_lean_production(f,late_test.payload(x||jsonb_build_object('item',mixed_parent),15),gen_random_uuid());
        perform public.supply_command(f,'acknowledge_good',jsonb_build_object('entry',recording->>'id'),gen_random_uuid());
        perform public.finish_product_item(f,mixed_parent);
        if to_regprocedure('private.sales_receipt_priority(uuid,uuid)') is not null then
          perform pg_temp.combined_assert((select sum(received_quantity)=15 and sum(quantity)=0
            from public.sales_incoming_allocations where item_id=mixed_parent)
            and (select received_quantity=10 from public.sales_incoming_allocations where item_id=mixed_parent and line_id=early_line)
            and (select target_quantity=9.5 from public.production_orders where id=dated_early)
            and (select on_hand=36.5 and reserved=36.5 from public.finished_goods_balances where factory_id=f and product_id=p and unit='meter'),
            'Legacy mixed receipt did not prefer eligible demand outside the combined order');
        else
          perform pg_temp.combined_assert((select sum(received_quantity)=5 and sum(quantity)=0
            from public.sales_incoming_allocations where item_id=mixed_parent)
            and (select on_hand=36.5 and on_hand-reserved=10 from public.finished_goods_balances where factory_id=f and product_id=p and unit='meter'),
            'Baseline mixed run did not retain ten replenishment units after customer allocation');
        end if;
        perform public.start_product_item(f,standalone);
        recording:=public.record_lean_production(f,late_test.payload(x||jsonb_build_object('line',x->>'other_line'),1),gen_random_uuid());
        perform public.supply_command(f,'acknowledge_good',jsonb_build_object('entry',recording->>'id'),gen_random_uuid());
        perform pg_temp.combined_assert(not exists(select from private.aps_combined_order_drafts where parent_order_id=standalone)
          and (select count(*)=1 and sum(stock_delta)=1 from public.finished_goods_movements
            where entry_id=(recording->>'id')::uuid and kind='production_receipt'),
          'Standalone manufacturing no longer uses its original accounting or was enrolled in APS');
      elsif to_regprocedure('private.sales_receipt_priority(uuid,uuid)') is not null then
        perform public.finish_product_item(f,parent);
        perform public.plan_product_item(f,mixed_parent,l,clock_timestamp()+interval '45 minutes');
        perform public.start_product_item(f,mixed_parent);
        group_id:=gen_random_uuid();
        payload:=late_test.payload(x||jsonb_build_object('item',mixed_parent),15)||jsonb_build_object(
          'output_groups',jsonb_build_array(jsonb_build_object('id',group_id,'quantity','15','missing_operations','[]'::jsonb)));
        recording:=public.record_manufactured_output(f,payload,gen_random_uuid());
        recorded_entry:=(recording->>'entry_id')::uuid;
        output_id:=(public.manufactured_output_read(f,'entry',recorded_entry,0)#>>'{rows,0,id}')::uuid;
        review:=public.manufactured_output_command(f,'QUALITY',output_id,jsonb_build_object(
          'total','15','rejected','0','reason','Mixed receipt priority verification',
          'groups',jsonb_build_array(jsonb_build_object('id',group_id,'quantity','15','released','15','missing_operations','[]'::jsonb))),
          1,gen_random_uuid());
        perform pg_temp.combined_assert((select on_hand=6 from public.finished_goods_balances
          where (factory_id,product_id,unit)=(f,p,'meter')), 'Mixed recording or Quality credited stock early');
        receipt_key:=gen_random_uuid();
        receipt_payload:=jsonb_build_object('group_id',group_id,'quantity','15','warehouse_id',warehouse,'physical_confirmation',true);
        receipt_revision:=(review->>'revision')::bigint;
        review:=public.receive_manufactured_output(f,output_id,receipt_payload,receipt_revision,receipt_key);
        perform pg_temp.combined_assert(review=public.receive_manufactured_output(f,output_id,receipt_payload,receipt_revision,receipt_key)
          and (select on_hand=21 and reserved=21 from public.finished_goods_balances where (factory_id,product_id,unit)=(f,p,'meter'))
          and (select received_quantity=10 from public.sales_incoming_allocations where item_id=mixed_parent and line_id=early_line)
          and (select target_quantity=9.5 from public.production_orders where id=dated_early)
          and (select count(*)=1 and sum(stock_delta)=15 from public.finished_goods_movements where entry_id=recorded_entry and kind='production_receipt'),
          'Manufactured mixed receipt did not atomically reserve and reconcile outside the combined order');
        raise notice 'PASS Manufactured Output mixed receipt: 5 linked and 10 cross-order, credited once at physical receipt';
      end if;
      raise notice 'PASS Phase 1B % posting, priority, one physical record, scrap and no dispatch',post_mode;
    end if;
  end if;
end $scenario$;

rollback;
