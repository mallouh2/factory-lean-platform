-- Prospective Engineering assumptions. These rows are never execution or
-- learning evidence. Normal Planning still owns the applied schedule.
create table private.aps_phase2_occupancy_assumptions (
  factory_id uuid not null,
  item_id uuid not null,
  line_id uuid not null,
  slot_start timestamptz not null,
  slot_finish timestamptz not null,
  predecessor_id uuid,
  continuous_through timestamptz,
  basic_minutes integer not null check (basic_minutes>=0),
  revision integer not null check (revision>0),
  context jsonb not null,
  withdrawn boolean not null,
  actor uuid not null references auth.users(id),
  request_id uuid not null,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (factory_id,item_id,line_id,slot_start,revision),
  unique (factory_id,request_id),
  foreign key (factory_id,item_id) references public.production_orders(factory_id,id),
  foreign key (factory_id,predecessor_id) references public.production_orders(factory_id,id),
  foreign key (factory_id,line_id) references public.production_lines(factory_id,id),
  check (isfinite(slot_start) and isfinite(slot_finish) and slot_finish>slot_start),
  check (continuous_through is null or (predecessor_id is null and isfinite(continuous_through)
    and continuous_through>slot_finish and continuous_through<=slot_start+interval '7 days')),
  check (predecessor_id is distinct from item_id)
);
alter table private.aps_phase2_occupancy_assumptions enable row level security;
revoke all on private.aps_phase2_occupancy_assumptions from public,anon,authenticated,service_role;

-- Re-read authoritative configuration rather than accepting a client-supplied
-- product, recipe, equipment fingerprint or allowance.
create function private.aps_phase2_occupancy_context(f uuid,i uuid,l uuid,pred uuid) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('product',o.product_id,'unit',o.unit,'quantity',o.target_quantity,
    'structure',fct.structure_version,'recipe',req.x->>'recipe','recipeRevision',req.x->>'recipe_version',
    'basicMinutes',cap.setup,'rate',cap.rate,'capability',cap.equipment)
  from public.production_orders o
  join public.factories fct on fct.id=o.factory_id
  join public.production_lines ln on (ln.factory_id,ln.id)=(o.factory_id,l) and not ln.archived
  cross join lateral (select private.material_requirement_inputs_for_line(f,i,l) x) req
  cross join lateral (
    select min(c.setup_minutes) setup,min(c.rate) rate,
      jsonb_agg(jsonb_build_array(w.id,c.rate,c.rate_unit,c.setup_minutes) order by w.id) equipment
    from public.work_centers w join public.work_center_capabilities c
      on (c.factory_id,c.work_center_id,c.product_id)=(w.factory_id,w.id,o.product_id)
    where (w.factory_id,w.line_id)=(f,l) and not w.archived
    having count(*)>0 and count(*)=count(c.setup_minutes)
      and min(c.setup_minutes)=max(c.setup_minutes) and min(c.setup_minutes)>=0
      and count(*) filter (where c.rate_unit=o.unit and c.rate>0)=count(*)
      and min(c.rate)=max(c.rate)
  ) cap
  where (o.factory_id,o.id)=(f,i) and o.status='planned' and o.line_id is null
    and o.start_time is null and o.expected_finish is null and o.actual_start is null
    and o.execution_interrupted_at is null and o.planning_locked_at is null and o.produced_quantity=0
    and req.x->>'mode'='DIRECT_RAW' and req.x->>'recipe' is not null and req.x->>'recipe_version' is not null
    and (pred is null or exists (
      select from public.production_orders p
      cross join lateral (select private.material_requirement_inputs_for_line(f,pred,l) x) prev
      where (p.factory_id,p.id)=(f,pred) and p.id<>i and p.product_id=o.product_id and p.unit=o.unit
        and p.status='planned' and p.line_id is null and p.start_time is null and p.actual_start is null
        and p.expected_finish is null and p.execution_interrupted_at is null and p.planning_locked_at is null
        and p.produced_quantity=0 and prev.x->>'recipe'=req.x->>'recipe'
        and prev.x->>'recipe_version'=req.x->>'recipe_version'
    ));
$$;

create function public.aps_phase2_occupancy_save(factory uuid,item uuid,line uuid,
  starts timestamptz,finishes timestamptz,predecessor uuid,minutes integer,
  expected integer,request uuid,explanation text,withdraw boolean default false,
  through_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' set lock_timeout='2s' as $$
declare prior private.aps_phase2_occupancy_assumptions; current_row private.aps_phase2_occupancy_assumptions;
  current_context jsonb; next_revision integer;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(factory,'factory','view');
  perform private.require_permission(factory,'orders','view');
  perform private.require_permission(factory,'lean_standards','edit');
  if factory is null or item is null or line is null or starts is null or finishes is null or
    starts<>date_trunc('minute',starts) or finishes<>date_trunc('minute',finishes) or
    not isfinite(starts) or not isfinite(finishes) or finishes<=starts or
    finishes-starts>interval '7 days' or expected is null or expected<0 or expected>=2147483646 or
    request is null or withdraw is null or minutes is null or minutes<0 or
    (through_at is not null and (predecessor is not null or not isfinite(through_at) or
      through_at<>date_trunc('minute',through_at) or through_at<=finishes or through_at>starts+interval '7 days')) or
    char_length(coalesce(btrim(explanation),'')) not between 3 and 500 or
    current_setting('transaction_isolation')<>'read committed' then
    raise exception 'aps_phase2_occupancy_invalid' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(factory::text,0));
  perform private.maintenance_planning_lock(factory);
  perform private.require_permission(factory,'orders','view');
  perform private.require_permission(factory,'lean_standards','edit');
  select * into prior from private.aps_phase2_occupancy_assumptions where (factory_id,request_id)=(factory,request);
  if found then
    if (prior.item_id,prior.line_id,prior.slot_start,prior.slot_finish,prior.predecessor_id,prior.basic_minutes,prior.continuous_through,
      prior.revision,prior.reason,prior.withdrawn,prior.actor)
      is distinct from (item,line,starts,finishes,predecessor,minutes,through_at,expected+1,btrim(explanation),withdraw,auth.uid()) then
      raise exception 'aps_phase2_occupancy_replay_conflict' using errcode='40001';
    end if;
    return jsonb_build_object('revision',prior.revision,'request',prior.request_id,'withdrawn',prior.withdrawn);
  end if;
  select * into current_row from private.aps_phase2_occupancy_assumptions
    where (factory_id,item_id,line_id,slot_start)=(factory,item,line,starts) order by revision desc limit 1;
  if coalesce(current_row.revision,0)<>expected then
    raise exception 'aps_phase2_occupancy_stale' using errcode='40001';
  end if;
  if withdraw then
    if current_row.revision is null or current_row.withdrawn or
      (current_row.slot_finish,current_row.predecessor_id,current_row.basic_minutes,current_row.continuous_through)
      is distinct from (finishes,predecessor,minutes,through_at) then
      raise exception 'aps_phase2_occupancy_invalid' using errcode='22023';
    end if;
    current_context:=current_row.context;
  else
    current_context:=private.aps_phase2_occupancy_context(factory,item,line,predecessor);
    if starts<=clock_timestamp() or current_context is null or
      (current_context->>'basicMinutes')::integer is distinct from minutes or
      (predecessor is not null and minutes<>0) or
      finishes-starts is distinct from make_interval(mins=>minutes+
        ceil((current_context->>'quantity')::numeric*60/(current_context->>'rate')::numeric)::integer) then
      raise exception 'aps_phase2_occupancy_incompatible' using errcode='22023';
    end if;
  end if;
  insert into private.aps_phase2_occupancy_assumptions(factory_id,item_id,line_id,slot_start,slot_finish,predecessor_id,
    basic_minutes,continuous_through,revision,context,withdrawn,actor,request_id,reason)
    values(factory,item,line,starts,finishes,predecessor,minutes,through_at,expected+1,current_context,withdraw,auth.uid(),request,btrim(explanation))
    returning revision into next_revision;
  return jsonb_build_object('revision',next_revision,'request',request,'withdrawn',withdraw);
end;
$$;

-- Retain the existing schedule projection and include only applicable current
-- assumptions. Omitting an empty property preserves existing snapshot hashes.
alter function private.aps_phase2_capture(uuid,timestamptz,timestamptz,uuid[],uuid[]) rename to aps_phase2_capture_base;
create function private.aps_phase2_capture(f uuid,a timestamptz,b timestamptz,ls uuid[],os uuid[]) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
  select private.aps_phase2_capture_base(f,a,b,ls,os) ||
    case when q.assumptions is null then '{}'::jsonb else jsonb_build_object('prospectiveOccupancy',q.assumptions) end
  from (
    select jsonb_agg(to_jsonb(x) order by x.item_id,x.line_id,x.slot_start) assumptions
    from (select distinct on (item_id,line_id,slot_start)
      z.item_id,z.line_id,z.slot_start,z.slot_finish,z.predecessor_id,z.basic_minutes,z.continuous_through,
      z.revision,z.request_id,z.context,z.withdrawn
      from private.aps_phase2_occupancy_assumptions z
      where z.factory_id=f and z.item_id=any(os) and z.line_id=any(ls) and z.slot_start>=a and z.slot_start<b
      order by item_id,line_id,slot_start,revision desc limit 65) x
    where x.slot_finish<=b and (x.withdrawn or
      x.context=private.aps_phase2_occupancy_context(f,x.item_id,x.line_id,x.predecessor_id))
  ) q;
$$;

create or replace function private.aps_phase2_current(scope jsonb) returns text
language sql stable set search_path='' as $$
  select private.aps_phase2_source_hash(private.aps_phase2_capture(
    (scope->>'factory')::uuid,(scope->>'start')::timestamptz,(scope->>'end')::timestamptz,
    array(select jsonb_array_elements_text(scope->'lines')::uuid),
    array(select jsonb_array_elements_text(scope->'orders')::uuid)
  ));
$$;

-- Reconcile the checked placement and its predecessor with the exact current
-- source rows that are part of the sealed hash. A stored class alone is insufficient.
create function private.aps_phase2_occupancy_ready(artifact jsonb) returns boolean
language sql stable set search_path='' as $$
  with chosen as (
    select artifact->'result'->(artifact->>'choice') as batch,(artifact->'scope'->>'start')::timestamptz as start_at
  ), runs as (
    select r.*,lag(r.lot) over w predecessor,lag(r."end") over w predecessor_end,
      first_value(r.lot) over w initial_item,first_value(r.staging) over w initial_start,
      first_value(r."end") over w initial_end,first_value(r.production) over w initial_production,
      start_at+make_interval(mins=>r.staging) slot_start,start_at+make_interval(mins=>r."end") slot_finish
    from chosen cross join lateral jsonb_to_recordset(batch->'runs') r(lot text,line text,staging integer,production integer,"end" integer)
    window w as (partition by r.line order by r.staging,r.lot)
  ), inputs as (
    select x->>'item' lot,x->>'line' line,x->'requirements'->>'recipe' recipe,
      x->'requirements'->>'recipe_version' recipe_revision,o->>'product_id' product,o->>'unit' unit,
      x->'restart'->>'basicSeconds' basic_seconds
    from jsonb_array_elements(artifact->'source'->'evidence') x
    join jsonb_array_elements(artifact->'source'->'orders') o on o->>'id'=x->>'item'
  )
  select exists(select from runs) and not exists (
    select from runs r cross join chosen
    where exists (
      select from jsonb_array_elements(artifact->'source'->'holds') h where h->>'id'=r.line
        and (jsonb_array_length(h->'execution')>0 or jsonb_array_length(h->'open_stops')>0
          or exists(select from jsonb_array_elements(h->'approved') o where o->>'status'='active'))
    ) or not exists (
      select from jsonb_array_elements(batch->'occupancy') e
      where (e->>'lot',e->>'line',e->>'order')=(r.lot,r.line,r.lot)
        and ((e->>'physical_context'='continuous' and exists (
          select from jsonb_array_elements(artifact->'source'->'evidence') x
          where (x->>'item',x->>'line')=(r.lot,r.line) and x->'restart'->>'continuityVerified'='true'
        )) or (e->>'physical_context'='basic_nominal' and exists (
          select from jsonb_array_elements(artifact->'source'->'prospectiveOccupancy') a
          where a->>'line_id'=r.line and a->>'withdrawn'='false'
            and (artifact->'occupancyBindings') @> jsonb_build_array(jsonb_build_object(
              'item_id',r.lot,'line_id',r.line,'predecessor_id',r.predecessor,'request_id',a->>'request_id',
              'revision',a->'revision'))
            and (
              (a->>'item_id'=r.lot and a->>'predecessor_id' is not distinct from r.predecessor
                and (r.predecessor is null or r.predecessor_end=r.staging)
                and (a->>'slot_start')::timestamptz=r.slot_start and (a->>'slot_finish')::timestamptz=r.slot_finish
                and (a->>'basic_minutes')::integer=r.production-r.staging)
              or (a->>'item_id'=r.initial_item and a->>'predecessor_id' is null and r.predecessor is not null
                and (a->>'slot_start')::timestamptz=start_at+make_interval(mins=>r.initial_start)
                and (a->>'slot_finish')::timestamptz=start_at+make_interval(mins=>r.initial_end)
                and (a->>'basic_minutes')::integer=r.initial_production-r.initial_start
                and (a->>'continuous_through')::timestamptz>=r.slot_finish
                and not exists (
                  select from jsonb_array_elements(artifact->'source'->'prospectiveOccupancy') specific
                  where (specific->>'item_id',specific->>'line_id')=(r.lot,r.line)
                    and (specific->>'slot_start')::timestamptz=r.slot_start
                )
                and not exists (
                  select from runs p left join inputs i on (i.lot,i.line)=(p.lot,p.line)
                  where p.line=r.line and p.predecessor is not null and p.staging<=r.staging
                    and ((p.predecessor_end,p.production) is distinct from (p.staging,p.staging)
                      or (i.product,i.unit,i.recipe,i.recipe_revision,i.basic_seconds) is distinct from
                         (a->'context'->>'product',a->'context'->>'unit',a->'context'->>'recipe',
                          a->'context'->>'recipeRevision','0'))
                ))
            )
        )))
    )
  );
$$;

revoke all on function private.aps_phase2_occupancy_context(uuid,uuid,uuid,uuid),
 private.aps_phase2_capture(uuid,timestamptz,timestamptz,uuid[],uuid[]),
 private.aps_phase2_occupancy_ready(jsonb),
 public.aps_phase2_occupancy_save(uuid,uuid,uuid,timestamptz,timestamptz,uuid,integer,integer,uuid,text,boolean,timestamptz)
 from public,anon,authenticated,service_role;
grant execute on function public.aps_phase2_occupancy_save(uuid,uuid,uuid,timestamptz,timestamptz,uuid,integer,integer,uuid,text,boolean,timestamptz)
 to authenticated;


create or replace function private.aps_phase2_register(f uuid, artifact jsonb) returns jsonb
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
  if class in ('verified','limited') and not private.aps_phase2_occupancy_ready(artifact) then
    raise exception 'aps_phase2_unrepresentable' using errcode='22023';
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

create or replace function public.aps_phase2_recommendation_read(factory uuid, recommendation uuid) returns jsonb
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
    'occupancyBindings',coalesce(item.evidence->'occupancyBindings','[]'::jsonb),
    'versions',item.evidence->'versions','solverStatus',item.evidence->'result'->>'status','events',events);
end;
$$;

create or replace function private.aps_phase2_decide(f uuid, recommendation uuid, operation text,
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
    if invalidation is null and not private.aps_phase2_occupancy_ready(item.evidence) then
      raise exception 'aps_phase2_unrepresentable' using errcode='22023';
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
