// The canonical local adapter owns this SELECT. It is not a deployed RPC.
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/;
const literal = value => "'" + value.replaceAll("'", "''") + "'";

export function shadowScope(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).sort().join() !== 'end,factory,lines,orders,start')
    throw {code:'22023'};
  const {factory,start,end,lines,orders}=input;
  const ids=(values,max)=>Array.isArray(values)&&values.length>0&&values.length<=max&&
    values.every(id=>typeof id==='string'&&uuid.test(id))&&new Set(values.map(id=>id.toLowerCase())).size===values.length;
  if(typeof factory!=='string'||!uuid.test(factory)||!ids(lines,3)||!ids(orders,8)||
    typeof start!=='string'||typeof end!=='string'||!iso.test(start)||!iso.test(end)||
    !Number.isFinite(Date.parse(start))||!Number.isFinite(Date.parse(end))||
    Date.parse(end)<=Date.parse(start)||Date.parse(end)-Date.parse(start)>7*86400000)
    throw {code:'22023'};
  return {factory:factory.toLowerCase(),start,end,lines:lines.map(id=>id.toLowerCase()).sort(),
    orders:orders.map(id=>id.toLowerCase()).sort()};
}

function shadowArguments(scope) {
  const {factory,start,end,lines,orders}=shadowScope(scope);
  const f=literal(factory)+'::uuid', a=literal(start)+'::timestamptz', b=literal(end)+'::timestamptz';
  const ls='array['+lines.map(literal).join(',')+']::uuid[]', os='array['+orders.map(literal).join(',')+']::uuid[]';
  return {f,a,b,ls,os};
}

export function shadowSelect(scope) {
  return shadowQuery(shadowArguments(scope));
}

export function shadowCapture(scope) {
  const {f,a,b,ls,os}=shadowArguments(scope);
  return `private.aps_phase2_capture(${f},${a},${b},${ls},${os})`;
}

export function shadowQuery({f,a,b,ls,os}) {
  // Authenticated identity and the permissions below are checked by the local
  // transport before this SQL executes in a repeatable-read, read-only transaction.
  return `with
  factories as (select f.id,f.timezone,f.working_days_mask,f.workday_start,f.workday_end,f.structure_version
    from public.factories f where f.id=${f}),
  lines as (select l.id,l.code,l.archived,l.paused_at from public.production_lines l where l.factory_id=${f} and l.id=any(${ls})),
  centers as (select c.id,c.line_id,c.archived,c.status,c.dependency_mode,c.impact_scope
    from public.work_centers c where c.factory_id=${f} and c.line_id=any(${ls}) and not c.archived),
  orders as (select o.id,o.code,o.request_id,o.product_id,o.line_id,o.actual_line_id,o.unit,o.status,o.start_time,o.expected_finish,
    o.actual_start,o.execution_interrupted_at,o.planning_locked_at,o.created_at,
    trim_scale(o.target_quantity)::text target, trim_scale(o.remaining_quantity)::text remaining,
    trim_scale(o.produced_quantity)::text produced, r.request_type,r.required_by,r.priority,r.sales_order_line_id,
    (select jsonb_build_object('revision',pr.revision_no,'after_line',pr.after_line_id,'after_start',pr.after_start,'after_finish',pr.after_finish)
      from public.production_plan_revisions pr where (pr.factory_id,pr.item_id)=(o.factory_id,o.id)
      order by pr.revision_no desc limit 1) revision,
    private.production_stock_eligible(o.factory_id,o.id) stock_eligible
    from public.production_orders o left join public.production_requests r on (r.factory_id,r.id)=(o.factory_id,o.request_id)
    where o.factory_id=${f} and o.id=any(${os})),
  capabilities as (select c.work_center_id,c.product_id,trim_scale(c.rate)::text rate,c.rate_unit,c.setup_minutes
    from public.work_center_capabilities c join centers w on w.id=c.work_center_id where c.factory_id=${f}
    and c.product_id in(select product_id from orders union select product_id from public.production_orders
      where factory_id=${f} and status='active')),
  boards as (select l.id,public.planning_operational_board(${f},${a},${b},l.id,null,'all',100,null,null,null,null) board
    from lines l),
  holds as (select l.id,(select coalesce(jsonb_agg(jsonb_build_object('item',o.id,'reference',o.code,'status',o.status,
    'line',o.line_id,'start',o.start_time,'end',o.expected_finish,'plan_lock',o.planning_locked_at,
    'actual_start',o.actual_start,'actual_line',o.actual_line_id,'revision',(
       select max(revision_no) from public.production_plan_revisions p where (p.factory_id,p.item_id)=(o.factory_id,o.id)))
      order by o.id),'[]') from (select * from public.production_orders o where o.factory_id=${f}
      and (o.line_id=l.id or o.actual_line_id=l.id) and (o.status='active' or
      (o.status='planned' and o.start_time is not null and o.start_time<${b})) order by id limit 101)o) approved,
    (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'item',x.item_id,'state',x.state,'started_at',x.started_at,
      'observed_end',x.ended_at) order by x.id),'[]') from (select * from private.production_execution_runs r where
      (r.factory_id,r.line_id)=(${f},l.id) and r.ended_at is null and r.state in ('ACTIVE','ARMED') order by id limit 101)x) execution,
    (select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'started_at',d.started_at) order by d.id),'[]')
      from (select distinct e.id,e.started_at from public.downtime_events e join public.work_centers c
      on (c.factory_id,c.id)=(e.factory_id,e.work_center_id) where e.factory_id=${f} and c.line_id=l.id
      and e.ended_at is null and (e.blocking_at_start or (c.dependency_mode='blocking' and c.impact_scope='whole_line')) limit 101)d) open_stops
    from lines l),
  lines_evidence as (select o.id item,l.id line,private.material_requirement_inputs_for_line(${f},o.id,l.id) requirements,
    public.aps_restart_plan_advisory(${f},o.id,(o.revision->>'revision')::integer,l.id,${a}) restart
    from orders o cross join lines l where exists(select from capabilities c join centers w on w.id=c.work_center_id
      where w.line_id=l.id and c.product_id=o.product_id)),
  protected_sources as (
    select o.id,o.code,o.product_id,coalesce(o.actual_line_id,o.line_id) line,o.unit,o.status,
      trim_scale(o.target_quantity)::text target,
      trim_scale(case when o.status='active' then private.ordinary_output_remaining(${f},o.id) else o.remaining_quantity end)::text remaining,
      private.production_stock_eligible(${f},o.id) stock_eligible,
      private.material_requirement_inputs_for_line(${f},o.id,coalesce(o.actual_line_id,o.line_id)) requirements,
      (select coalesce(jsonb_object_agg(u.material_id,u.amount),'{}') from
       (select r.material_id,trim_scale(sum(r.reserved))::text amount from private.production_stock_reservations r
        where (r.factory_id,r.item_id)=(${f},o.id) group by r.material_id)u) assigned_stock
    from public.production_orders o where o.factory_id=${f} and (o.status='active' or
      (o.status='planned' and o.line_id is not null and o.start_time<${b})) order by o.id limit 101),
  source_allocations as (select o.id item, a.line_id, trim_scale(a.quantity)::text quantity,
       trim_scale(a.received_quantity)::text received, trim_scale(a.released_quantity)::text released,
       s.id sales_order, s.status, s.requested_delivery,s.promised_delivery,s.approved_at,s.safety_buffer_days,
       trim_scale(sl.quantity)::text line_quantity, trim_scale(sl.dispatched_quantity)::text delivered, sl.release_when_ready
    from orders o join public.sales_incoming_allocations a on (a.factory_id,a.item_id)=(${f},o.id)
    join public.sales_order_lines sl on (sl.factory_id,sl.id)=(a.factory_id,a.line_id)
    join public.sales_orders s on (s.factory_id,s.id)=(sl.factory_id,sl.order_id)
    order by o.id,a.id limit 101),
  shipment_lines as (
    select l.id,l.order_id,l.product_id,l.unit,l.release_when_ready,
      trim_scale(greatest(l.quantity-l.dispatched_quantity,0))::text outstanding,
      trim_scale(coalesce(r.quantity,0))::text warehouse_reserved,
      case when r.quantity>=l.quantity-l.dispatched_quantity then true else false end physically_ready
    from public.sales_order_lines l left join public.finished_goods_reservations r
      on (r.factory_id,r.line_id)=(l.factory_id,l.id)
    where l.factory_id=${f} and l.order_id in(select sales_order from source_allocations)
      and l.quantity>l.dispatched_quantity order by l.id limit 101),
  requirement_sources as (select requirements from lines_evidence union all select requirements from protected_sources),
  source_materials as (select distinct (u->>'id')::uuid id from requirement_sources e
    cross join lateral jsonb_array_elements(coalesce(e.requirements->'inputs','[]')) u
    where u->>'kind'='material' and u->>'id' is not null limit 101),
  stock as (select m.id,m.unit,trim_scale(private.production_stock_quantity(${f},m.id))::text quantity,
    trim_scale(private.production_stock_return_pending(${f},m.id))::text pending_return,
    (select trim_scale(coalesce(sum(r.reserved),0))::text from private.production_stock_reservations r
      where (r.factory_id,r.material_id)=(${f},m.id)) reserved,
    private.production_stock_revision(${f}) revision
    from public.materials m join source_materials z on z.id=m.id where m.factory_id=${f})
  select jsonb_build_object('factory',(select to_jsonb(x) from factories x),'lines',(select coalesce(jsonb_agg(x order by id),'[]') from lines x),
    'centers',(select coalesce(jsonb_agg(x order by id),'[]') from centers x),
    'orders',(select coalesce(jsonb_agg(x order by id),'[]') from orders x),
    'capabilities',(select coalesce(jsonb_agg(x order by work_center_id,product_id),'[]') from capabilities x),
    'boards',(select coalesce(jsonb_agg(x order by id),'[]') from boards x),'holds',(select coalesce(jsonb_agg(x order by id),'[]') from holds x),
    'evidence',(select coalesce(jsonb_agg(x order by item,line),'[]') from lines_evidence x),
    'changeover',(select coalesce(jsonb_object_agg(o.id,public.aps_changeover_plan_advisory(${f},o.id,
      (o.revision->>'revision')::integer)),'{}') from orders o),
    'advanced',public.aps_changeover_settings_read(${f}),
    'sales',(select coalesce(jsonb_agg(x order by item,line_id),'[]') from source_allocations x),
    'shipment_lines',(select coalesce(jsonb_agg(x order by id),'[]') from shipment_lines x),
    'protected_sources',(select coalesce(jsonb_agg(x order by id),'[]') from protected_sources x),
    'combined',(select coalesce(jsonb_object_agg(o.id,public.aps_combined_planning_read(${f},o.id)),'{}') from orders o),
    'stock',(select coalesce(jsonb_agg(x order by id),'[]') from stock x),
    'stock_enabled',private.production_stock_enabled(${f}),
    'planning_policy',public.planning_warning_policy_read(${f}),
    'plan_protection',(select coalesce(jsonb_object_agg(o.id,private.planning_change_state(${f},o.id)->>'fingerprint'),'{}') from orders o),
    'read_at',transaction_timestamp());`;
}
