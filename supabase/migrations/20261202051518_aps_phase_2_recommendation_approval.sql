-- Durable recommendations and explicit planner review. Installation grants
-- no role permission to apply a recommendation to the operational schedule.
create table private.aps_phase2_recommendations (
  factory_id uuid not null references public.factories(id),
  id uuid not null default gen_random_uuid(),
  generated_by uuid not null references auth.users(id),
  generated_at timestamptz not null default clock_timestamp(),
  evidence jsonb not null,
  source_hash text not null,
  primary key (factory_id,id)
);

create table private.aps_phase2_recommendation_events (
  factory_id uuid not null,
  recommendation_id uuid not null,
  revision integer not null check (revision>0),
  request_id uuid not null,
  actor uuid not null references auth.users(id),
  action text not null check (action in ('approve','reject','supersede','apply')),
  state text not null check (state in ('approved','rejected','superseded','invalidated','applied')),
  reason text not null,
  outcome jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (factory_id,recommendation_id,revision),
  unique (factory_id,request_id),
  foreign key (factory_id,recommendation_id) references private.aps_phase2_recommendations(factory_id,id)
);

alter table private.aps_phase2_recommendations enable row level security;
alter table private.aps_phase2_recommendation_events enable row level security;
revoke all on private.aps_phase2_recommendations,private.aps_phase2_recommendation_events
  from public,anon,authenticated,service_role;

create function private.aps_phase2_access(f uuid, editing boolean) returns void
language plpgsql stable set search_path='' as $$
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(f,'factory','view');
  perform private.require_permission(f,'orders','view');
  perform private.require_permission(f,'maintenance','view');
  perform private.require_permission(f,'warehouse','view');
  perform private.require_permission(f,'sales_orders','view');
  if editing then perform private.require_permission(f,'orders','edit'); end if;
end;
$$;

-- Kept in sync with shadowQuery by the rollback test. The existing local
-- advisory continues working before this migration is installed.
create function private.aps_phase2_capture(f uuid,a timestamptz,b timestamptz,ls uuid[],os uuid[]) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $query$
with
  factories as (select f.id,f.timezone,f.working_days_mask,f.workday_start,f.workday_end,f.structure_version
    from public.factories f where f.id=$1),
  lines as (select l.id,l.code,l.archived,l.paused_at from public.production_lines l where l.factory_id=$1 and l.id=any($4)),
  centers as (select c.id,c.line_id,c.archived,c.status,c.dependency_mode,c.impact_scope
    from public.work_centers c where c.factory_id=$1 and c.line_id=any($4) and not c.archived),
  orders as (select o.id,o.code,o.request_id,o.product_id,o.line_id,o.actual_line_id,o.unit,o.status,o.start_time,o.expected_finish,
    o.actual_start,o.execution_interrupted_at,o.planning_locked_at,o.created_at,
    trim_scale(o.target_quantity)::text target, trim_scale(o.remaining_quantity)::text remaining,
    trim_scale(o.produced_quantity)::text produced, r.request_type,r.required_by,r.priority,r.sales_order_line_id,
    (select jsonb_build_object('revision',pr.revision_no,'after_line',pr.after_line_id,'after_start',pr.after_start,'after_finish',pr.after_finish)
      from public.production_plan_revisions pr where (pr.factory_id,pr.item_id)=(o.factory_id,o.id)
      order by pr.revision_no desc limit 1) revision,
    private.production_stock_eligible(o.factory_id,o.id) stock_eligible
    from public.production_orders o left join public.production_requests r on (r.factory_id,r.id)=(o.factory_id,o.request_id)
    where o.factory_id=$1 and o.id=any($5)),
  capabilities as (select c.work_center_id,c.product_id,trim_scale(c.rate)::text rate,c.rate_unit,c.setup_minutes
    from public.work_center_capabilities c join centers w on w.id=c.work_center_id where c.factory_id=$1
    and c.product_id in(select product_id from orders union select product_id from public.production_orders
      where factory_id=$1 and status='active')),
  boards as (select l.id,public.planning_operational_board($1,$2,$3,l.id,null,'all',100,null,null,null,null) board
    from lines l),
  holds as (select l.id,(select coalesce(jsonb_agg(jsonb_build_object('item',o.id,'reference',o.code,'status',o.status,
    'line',o.line_id,'start',o.start_time,'end',o.expected_finish,'plan_lock',o.planning_locked_at,
    'actual_start',o.actual_start,'actual_line',o.actual_line_id,'revision',(
       select max(revision_no) from public.production_plan_revisions p where (p.factory_id,p.item_id)=(o.factory_id,o.id)))
      order by o.id),'[]') from (select * from public.production_orders o where o.factory_id=$1
      and (o.line_id=l.id or o.actual_line_id=l.id) and (o.status='active' or
      (o.status='planned' and o.start_time is not null and o.start_time<$3)) order by id limit 101)o) approved,
    (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'item',x.item_id,'state',x.state,'started_at',x.started_at,
      'observed_end',x.ended_at) order by x.id),'[]') from (select * from private.production_execution_runs r where
      (r.factory_id,r.line_id)=($1,l.id) and r.ended_at is null and r.state in ('ACTIVE','ARMED') order by id limit 101)x) execution,
    (select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'started_at',d.started_at) order by d.id),'[]')
      from (select distinct e.id,e.started_at from public.downtime_events e join public.work_centers c
      on (c.factory_id,c.id)=(e.factory_id,e.work_center_id) where e.factory_id=$1 and c.line_id=l.id
      and e.ended_at is null and (e.blocking_at_start or (c.dependency_mode='blocking' and c.impact_scope='whole_line')) limit 101)d) open_stops
    from lines l),
  lines_evidence as (select o.id item,l.id line,private.material_requirement_inputs_for_line($1,o.id,l.id) requirements,
    public.aps_restart_plan_advisory($1,o.id,(o.revision->>'revision')::integer,l.id,$2) restart
    from orders o cross join lines l where exists(select from capabilities c join centers w on w.id=c.work_center_id
      where w.line_id=l.id and c.product_id=o.product_id)),
  protected_sources as (
    select o.id,o.code,o.product_id,coalesce(o.actual_line_id,o.line_id) line,o.unit,o.status,
      trim_scale(o.target_quantity)::text target,
      trim_scale(case when o.status='active' then private.ordinary_output_remaining($1,o.id) else o.remaining_quantity end)::text remaining,
      private.production_stock_eligible($1,o.id) stock_eligible,
      private.material_requirement_inputs_for_line($1,o.id,coalesce(o.actual_line_id,o.line_id)) requirements,
      (select coalesce(jsonb_object_agg(u.material_id,u.amount),'{}') from
       (select r.material_id,trim_scale(sum(r.reserved))::text amount from private.production_stock_reservations r
        where (r.factory_id,r.item_id)=($1,o.id) group by r.material_id)u) assigned_stock
    from public.production_orders o where o.factory_id=$1 and (o.status='active' or
      (o.status='planned' and o.line_id is not null and o.start_time<$3)) order by o.id limit 101),
  source_allocations as (select o.id item, a.line_id, trim_scale(a.quantity)::text quantity,
       trim_scale(a.received_quantity)::text received, trim_scale(a.released_quantity)::text released,
       s.id sales_order, s.status, s.requested_delivery,s.promised_delivery,s.approved_at,s.safety_buffer_days,
       trim_scale(sl.quantity)::text line_quantity, trim_scale(sl.dispatched_quantity)::text delivered, sl.release_when_ready
    from orders o join public.sales_incoming_allocations a on (a.factory_id,a.item_id)=($1,o.id)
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
    where l.factory_id=$1 and l.order_id in(select sales_order from source_allocations)
      and l.quantity>l.dispatched_quantity order by l.id limit 101),
  requirement_sources as (select requirements from lines_evidence union all select requirements from protected_sources),
  source_materials as (select distinct (u->>'id')::uuid id from requirement_sources e
    cross join lateral jsonb_array_elements(coalesce(e.requirements->'inputs','[]')) u
    where u->>'kind'='material' and u->>'id' is not null limit 101),
  stock as (select m.id,m.unit,trim_scale(private.production_stock_quantity($1,m.id))::text quantity,
    trim_scale(private.production_stock_return_pending($1,m.id))::text pending_return,
    (select trim_scale(coalesce(sum(r.reserved),0))::text from private.production_stock_reservations r
      where (r.factory_id,r.material_id)=($1,m.id)) reserved,
    private.production_stock_revision($1) revision
    from public.materials m join source_materials z on z.id=m.id where m.factory_id=$1)
  select jsonb_build_object('factory',(select to_jsonb(x) from factories x),'lines',(select coalesce(jsonb_agg(x order by id),'[]') from lines x),
    'centers',(select coalesce(jsonb_agg(x order by id),'[]') from centers x),
    'orders',(select coalesce(jsonb_agg(x order by id),'[]') from orders x),
    'capabilities',(select coalesce(jsonb_agg(x order by work_center_id,product_id),'[]') from capabilities x),
    'boards',(select coalesce(jsonb_agg(x order by id),'[]') from boards x),'holds',(select coalesce(jsonb_agg(x order by id),'[]') from holds x),
    'evidence',(select coalesce(jsonb_agg(x order by item,line),'[]') from lines_evidence x),
    'changeover',(select coalesce(jsonb_object_agg(o.id,public.aps_changeover_plan_advisory($1,o.id,
      (o.revision->>'revision')::integer)),'{}') from orders o),
    'advanced',public.aps_changeover_settings_read($1),
    'sales',(select coalesce(jsonb_agg(x order by item,line_id),'[]') from source_allocations x),
    'shipment_lines',(select coalesce(jsonb_agg(x order by id),'[]') from shipment_lines x),
    'protected_sources',(select coalesce(jsonb_agg(x order by id),'[]') from protected_sources x),
    'combined',(select coalesce(jsonb_object_agg(o.id,public.aps_combined_planning_read($1,o.id)),'{}') from orders o),
    'stock',(select coalesce(jsonb_agg(x order by id),'[]') from stock x),
    'stock_enabled',private.production_stock_enabled($1),
    'planning_policy',public.planning_warning_policy_read($1),
    'plan_protection',(select coalesce(jsonb_object_agg(o.id,private.planning_change_state($1,o.id)->>'fingerprint'),'{}') from orders o),
    'read_at',transaction_timestamp());
$query$;

create function private.aps_phase2_source_hash(source jsonb) returns text
language sql immutable strict set search_path='' as $$
  select encode(sha256(convert_to(((source-'read_at') || jsonb_build_object('boards',(
    select coalesce(jsonb_agg(entry || jsonb_build_object('board',
      (entry->'board') - array['evaluated_at','valid_until','context_hash']) order by ord),'[]'::jsonb)
    from jsonb_array_elements(source->'boards') with ordinality as t(entry,ord)
  )))::text,'UTF8')),'hex');
$$;

create function private.aps_phase2_current(scope jsonb) returns text
language sql stable set search_path='' as $$
  select private.aps_phase2_source_hash(private.aps_phase2_capture(
    (scope->>'factory')::uuid,(scope->>'start')::timestamptz,(scope->>'end')::timestamptz,
    array(select jsonb_array_elements_text(scope->'lines')::uuid),
    array(select jsonb_array_elements_text(scope->'orders')::uuid)
  ));
$$;

create function private.aps_phase2_expired(artifact jsonb, checked_at timestamptz) returns boolean
language sql stable set search_path='' as $$
  select exists(select from jsonb_array_elements(artifact->'result'->(artifact->>'choice')->'runs') r
    where (artifact->'scope'->>'start')::timestamptz+make_interval(mins=>(r->>'staging')::integer)
      <date_trunc('minute',checked_at)+interval '1 minute');
$$;

-- Trust boundary. Only the canonical server uses this entry point after
-- running the solver and independent checker. The browser supplies a scope.
create function private.aps_phase2_register(f uuid, artifact jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s jsonb:=artifact->'scope'; answer jsonb:=artifact->'result'; choice text:=artifact->>'choice';
  batch jsonb:=answer->choice; class text:=artifact->>'classification'; digest text; result_id uuid;
begin
  perform private.aps_phase2_access(f,true);
  if (s->>'factory')::uuid is distinct from f or class is null or class not in ('verified','limited','conditional')
    or artifact->>'identity' is null or artifact->>'identity'!~'^[a-f0-9]{64}$'
    or artifact->>'origin' is distinct from 'aps2-shadow-v1'
    or exists(select from unnest(array['model','checker','runner','contract','dispatcher','scope','projection']) v
      where coalesce(artifact->'versions'->>v,'')!~'^[a-f0-9]{64}$')
    or choice is null or choice not in ('baseline','optimized')
    or answer->>'recommendation' is distinct from (case when choice='baseline' then 'checked_dispatch' else choice end)
    or answer->>'sourceRevision' is distinct from artifact->>'identity'
    or artifact->'input'->>'revision' is distinct from artifact->>'identity'
    or not coalesce((answer->'verification') ? choice,false)
    or coalesce(jsonb_array_length(batch->'runs'),0) not between 1 and 8
    or pg_column_size(artifact)>1500000 then
    raise exception 'aps_phase2_invalid' using errcode='22023';
  end if;
  digest:=private.aps_phase2_source_hash(artifact->'source');
  if digest is null or private.aps_phase2_current(s) is distinct from digest then
    raise exception 'aps_phase2_stale' using errcode='40001';
  end if;
  insert into private.aps_phase2_recommendations(factory_id,generated_by,evidence,source_hash)
    values(f,auth.uid(),artifact,digest) returning id into result_id;
  return jsonb_build_object('id',result_id,'classification',class,'state','presented','revision',1);
end;
$$;

create function public.aps_phase2_recommendation_read(factory uuid, recommendation uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare item private.aps_phase2_recommendations; events jsonb; state text; version integer;
begin
  perform private.aps_phase2_access(factory,false);
  select * into item from private.aps_phase2_recommendations where (factory_id,id)=(factory,recommendation);
  if not found then raise exception 'aps_phase2_missing' using errcode='P0002'; end if;
  select coalesce(jsonb_agg(to_jsonb(e) order by e.revision),'[]'::jsonb)
    into events from private.aps_phase2_recommendation_events e where (e.factory_id,e.recommendation_id)=(factory,recommendation);
  state:=coalesce(events->-1->>'state','presented');
  version:=coalesce((events->-1->>'revision')::integer,1);
  if state in ('presented','approved') and (private.aps_phase2_expired(item.evidence,statement_timestamp()) or
    private.aps_phase2_current(item.evidence->'scope') is distinct from item.source_hash) then state:='stale'; end if;
  return jsonb_build_object('id',recommendation,'state',state,'revision',version,
    'classification',item.evidence->>'classification','generatedAt',item.generated_at,
    'check',item.evidence->'result'->'verification','identity',item.evidence->>'identity',
    'versions',item.evidence->'versions','solverStatus',item.evidence->'result'->>'status','events',events);
end;
$$;

create function private.aps_phase2_decide(f uuid, recommendation uuid, operation text,
  expected integer, request uuid, explanation text, executor_versions jsonb default null) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare item private.aps_phase2_recommendations; previous private.aps_phase2_recommendation_events;
  prior_request private.aps_phase2_recommendation_events; actual integer; status text; invalidation text;
  result jsonb; batch jsonb; run jsonb; slot_begin timestamptz; slot_end timestamptz;
  job public.production_orders; created_plan public.production_orders; applied jsonb:='[]'; plan_state jsonb;
begin
  perform private.aps_phase2_access(f,true);
  if operation is null or operation not in ('approve','reject','supersede','apply')
    or expected is null or request is null or char_length(coalesce(btrim(explanation),'')) not between 3 and 240 then
    raise exception 'aps_phase2_invalid' using errcode='22023';
  end if;
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'aps_phase2_stale' using errcode='40001';
  end if;
  -- Same acquisition order as Start, transfers and the APS governance writers.
  perform pg_advisory_xact_lock(hashtextextended(f::text,0));
  perform private.maintenance_planning_lock(f);
  perform private.aps_phase2_access(f,true);
  select * into item from private.aps_phase2_recommendations where (factory_id,id)=(f,recommendation);
  if not found then raise exception 'aps_phase2_missing' using errcode='P0002'; end if;
  select * into prior_request from private.aps_phase2_recommendation_events where (factory_id,request_id)=(f,request);
  if found then
    if (prior_request.recommendation_id,prior_request.actor,prior_request.action,prior_request.revision-1,prior_request.reason)
      is distinct from (recommendation,auth.uid(),operation,expected,btrim(explanation)) then
      raise exception 'aps_phase2_replay_conflict' using errcode='40001';
    end if;
    return prior_request.outcome;
  end if;
  select * into previous from private.aps_phase2_recommendation_events
    where (factory_id,recommendation_id)=(f,recommendation) order by revision desc limit 1;
  actual:=coalesce(previous.revision,1);
  if actual<>expected then raise exception 'aps_phase2_stale' using errcode='40001'; end if;
  if (operation in ('approve','reject') and previous.state is not null)
    or (operation='apply' and previous.state is distinct from 'approved')
    or (operation='supersede' and coalesce(previous.state,'presented') not in ('presented','approved')) then
    raise exception 'aps_phase2_transition' using errcode='22023';
  end if;
  if operation in ('approve','apply') then
    if item.evidence->>'classification' not in ('verified','limited') then
      raise exception 'aps_phase2_conditional' using errcode='22023';
    end if;
    -- Sales documents and pooled reservations also have writers outside the
    -- scheduling advisory locks. Fail fast rather than reading through them.
    lock table public.finished_goods_reservations,public.sales_incoming_allocations,
      public.sales_order_lines,public.sales_orders in share mode nowait;
    if operation='apply' and executor_versions is distinct from item.evidence->'versions' then
      invalidation:='model_changed';
    elsif private.aps_phase2_expired(item.evidence,clock_timestamp()) then
      invalidation:='slot_passed';
    elsif private.aps_phase2_current(item.evidence->'scope') is distinct from item.source_hash then
      invalidation:='source_changed';
    end if;
    batch:=(item.evidence->'result')->(item.evidence->>'choice');
    if invalidation is not null then status:='invalidated'; end if;
  end if;
  if status is null and operation='apply' then
    for run in select r from jsonb_array_elements(batch->'runs') r order by (r->>'staging')::integer,r->>'lot' loop
      select * into job from public.production_orders o where (o.factory_id,o.id)=(f,(run->>'lot')::uuid) for update;
      if not found or job.status<>'planned' or job.line_id is not null or job.start_time is not null
        or job.expected_finish is not null or job.planning_locked_at is not null or job.actual_start is not null
        or job.produced_quantity<>0 or not (item.evidence->'scope'->'orders') ? job.id::text
        or not (item.evidence->'scope'->'lines') ? (run->>'line')
        or not exists(select from jsonb_array_elements(item.evidence->'source'->'evidence') e
          where (e->>'item',e->>'line')=(run->>'lot',run->>'line') and e->'restart'->>'continuityVerified'='true')
        or not exists(select from jsonb_array_elements(batch->'occupancy') e
          where (e->>'order',e->>'lot',e->>'line')=(run->>'lot',run->>'lot',run->>'line')
          and e->>'physical_context'='continuous')
        or exists(select from jsonb_array_elements(item.evidence->'source'->'holds') h
          where h->>'id'=run->>'line' and (jsonb_array_length(h->'execution')>0 or
            jsonb_array_length(h->'open_stops')>0 or exists(select from jsonb_array_elements(h->'approved') o
              where o->>'status'='active'))) then
        raise exception 'aps_phase2_unrepresentable' using errcode='22023';
      end if;
      slot_begin:=(item.evidence->'scope'->>'start')::timestamptz+make_interval(mins=>(run->>'staging')::integer);
      slot_end:=(item.evidence->'scope'->>'start')::timestamptz+make_interval(mins=>(run->>'end')::integer);
      plan_state:=private.planning_change_state(f,job.id);
      perform public.revise_product_plan_confirmed(f,job.id,(run->>'line')::uuid,slot_begin,
        'other',btrim(explanation),plan_state->>'fingerprint',false,gen_random_uuid());
      select * into strict created_plan from public.production_orders where (factory_id,id)=(f,job.id);
      if (created_plan.line_id,created_plan.start_time,created_plan.expected_finish)
        is distinct from ((run->>'line')::uuid,slot_begin,slot_end) then
        raise exception 'aps_phase2_operational_duration_changed' using errcode='40001';
      end if;
      applied:=applied||jsonb_build_array(jsonb_build_object('order',job.id,'line',created_plan.line_id,
        'start',slot_begin,'finish',slot_end,'planRevision',(
          select max(revision_no) from public.production_plan_revisions where (factory_id,item_id)=(f,job.id))));
    end loop;
  end if;
  status:=coalesce(status,case operation when 'approve' then 'approved' when 'reject' then 'rejected'
    when 'supersede' then 'superseded' else 'applied' end);
  result:=jsonb_build_object('id',recommendation,'revision',actual+1,'state',status,
    'classification',item.evidence->>'classification','applied',applied,'invalidatedBy',invalidation);
  insert into private.aps_phase2_recommendation_events(factory_id,recommendation_id,revision,request_id,actor,action,state,reason,outcome)
    values(f,recommendation,actual+1,request,auth.uid(),operation,status,btrim(explanation),result);
  return result;
end;
$$;

create function public.aps_phase2_recommendation_review(factory uuid,recommendation uuid,operation text,
  expected integer,request uuid,explanation text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if operation is null or operation not in ('approve','reject','supersede') then
    raise exception 'permission_denied' using errcode='42501';
  end if;
  return private.aps_phase2_decide(factory,recommendation,operation,expected,request,explanation);
end;
$$;

revoke all on function private.aps_phase2_access(uuid,boolean),
 private.aps_phase2_capture(uuid,timestamptz,timestamptz,uuid[],uuid[]),private.aps_phase2_current(jsonb),
 private.aps_phase2_source_hash(jsonb),private.aps_phase2_expired(jsonb,timestamptz),private.aps_phase2_register(uuid,jsonb),
 private.aps_phase2_decide(uuid,uuid,text,integer,uuid,text,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.aps_phase2_recommendation_read(uuid,uuid),
 public.aps_phase2_recommendation_review(uuid,uuid,text,integer,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.aps_phase2_recommendation_read(uuid,uuid),
 public.aps_phase2_recommendation_review(uuid,uuid,text,integer,uuid,text) to authenticated;
