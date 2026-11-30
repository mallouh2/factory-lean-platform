begin;

-- Phase 1C pilot capture. Existing execution, downtime and accounting records
-- are read only. The planner and automatic publication remain disconnected.
alter table private.aps_changeover_observation drop constraint aps_changeover_observation_check1;
alter table private.aps_changeover_observation add constraint aps_changeover_observation_time_precision
  check (metric <> 'time' or (value is null or (value = trunc(value,6) and value <= 9007199254.740991)));

create table private.aps_changeover_time_bindings (
  factory_id uuid not null,
  occurrence_id uuid not null,
  context_id uuid not null,
  predecessor_run uuid not null references private.production_execution_runs(id),
  successor_run uuid not null references private.production_execution_runs(id),
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default statement_timestamp(),
  primary key (factory_id,occurrence_id),
  unique (factory_id,predecessor_run,successor_run),
  foreign key (factory_id,context_id) references private.aps_changeover_context(factory_id,id),
  check (predecessor_run <> successor_run)
);

create table private.aps_changeover_time_sources (
  factory_id uuid not null,
  occurrence_id uuid not null,
  event_id uuid not null,
  primary key (factory_id,event_id),
  foreign key (factory_id,event_id) references public.downtime_events(factory_id,id),
  foreign key (factory_id,occurrence_id) references private.aps_changeover_time_bindings(factory_id,occurrence_id)
);
create index aps_changeover_time_sources_occurrence on private.aps_changeover_time_sources(factory_id,occurrence_id);
create unique index aps_changeover_capture_request on private.aps_changeover_observation(factory_id,(evidence->>'capture_request'))
  where metric='time' and evidence ? 'capture_request';

alter table private.aps_changeover_time_bindings enable row level security;
alter table private.aps_changeover_time_sources enable row level security;
revoke all on private.aps_changeover_time_bindings,private.aps_changeover_time_sources from public,anon,authenticated,service_role;

-- The latest classification revision and exact interval are consulted on each
-- bounded occurrence read. A later correction cannot make old evidence current.
create function private.aps_changeover_time_evidence(p_factory uuid,p_occurrence uuid) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
  with sources as (
    select d.id,d.started_at,d.ended_at,d.line_id,d.approved_at,d.retroactive,
      d.blocking_at_start,d.impact_scope_at_start,c.id as correction_id,c.corrected_at,
      coalesce(c.stop_nature,d.stop_nature) as nature,coalesce(c.planned_activity,d.planned_activity) as activity
    from private.aps_changeover_time_sources s
    join public.downtime_events d on (d.factory_id,d.id)=(s.factory_id,s.event_id)
    left join lateral (
      select x.id,x.stop_nature,x.planned_activity,x.corrected_at
      from public.downtime_classification_corrections x where (x.factory_id,x.event_id)=(d.factory_id,d.id)
      order by x.corrected_at desc,x.id desc limit 1
    ) c on true
    where (s.factory_id,s.occurrence_id)=(p_factory,p_occurrence)
  ), verified as (
    select s.*, coalesce(s.line_id=ct.line_id and s.nature='planned' and s.activity='changeover'
      and s.approved_at is not null and (s.corrected_at is null or s.approved_at>=s.corrected_at)
      and not s.retroactive and s.blocking_at_start and s.impact_scope_at_start='whole_line'
      and s.ended_at>s.started_at and s.started_at>=before_run.ended_at
      and s.ended_at<=after_run.started_at,false) as valid,
      before_run.ended_at as preceding_finish,after_run.started_at as succeeding_start
    from sources s
    join private.aps_changeover_time_bindings b on (b.factory_id,b.occurrence_id)=(p_factory,p_occurrence)
    join private.aps_changeover_context ct on (ct.factory_id,ct.id)=(b.factory_id,b.context_id)
    join private.production_execution_runs before_run on before_run.id=b.predecessor_run and before_run.factory_id=b.factory_id and before_run.line_id=ct.line_id
    join private.production_execution_runs after_run on after_run.id=b.successor_run and after_run.factory_id=b.factory_id and after_run.line_id=ct.line_id
  ), summary as (
    select jsonb_agg(to_jsonb(v) order by id) as source, bool_and(valid) as complete,
      range_agg(case when valid then tstzrange(started_at,ended_at,'[)') end) as intervals,
      max(ended_at) filter(where valid) as observed_at
    from verified v
  )
  select jsonb_build_object('sources',coalesce(summary.source,'[]'::jsonb),
    'complete',coalesce(summary.complete,false),'observed_at',summary.observed_at,
    'seconds',case when summary.complete then (
      select sum(extract(epoch from upper(slot)-lower(slot))) from unnest(summary.intervals) slot
    ) end)
  from summary
$$;
revoke all on function private.aps_changeover_time_evidence(uuid,uuid) from public,anon,authenticated,service_role;

create function public.aps_changeover_capture_time(p_factory uuid,p_occurrence uuid,p_request uuid,
  p_expected bigint,p_before_run uuid,p_after_run uuid,p_before_recipe uuid,p_after_recipe uuid,
  p_events uuid[],p_equipment_revision text,p_epoch text,p_precision_seconds numeric,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  selected_line uuid;
  site_demo boolean;
  prior_product uuid;
  next_product uuid;
  prior_finish timestamptz;
  next_start timestamptz;
  context_id uuid;
  before_config jsonb;
  after_config jsonb;
  binding private.aps_changeover_time_bindings%rowtype;
  prior private.aps_changeover_observation%rowtype;
  events uuid[];
  request_record jsonb;
  projection jsonb;
  next_revision bigint;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'downtime','approve');
  select f.is_demo into site_demo from public.factories f where f.id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'downtime','approve');

  if p_request is null or p_occurrence is null or p_expected is null or p_expected<0
    or p_before_run is null or p_after_run is null or p_before_run=p_after_run
    or p_before_recipe is null or p_after_recipe is null
    or p_events is null or cardinality(p_events)<1 or array_position(p_events,null) is not null
    or p_equipment_revision is null or length(trim(p_equipment_revision)) not between 1 and 200
    or p_epoch is null or length(trim(p_epoch)) not between 1 and 200
    or p_precision_seconds is null or p_precision_seconds<=0 or p_precision_seconds>9007199254.740991
    or p_precision_seconds<>trunc(p_precision_seconds,6)
    or p_reason is null or length(trim(p_reason)) not between 3 and 2000 then
    raise exception 'aps_changeover_capture_invalid' using errcode='22023';
  end if;
  select array_agg(distinct event order by event) into events from unnest(p_events) event;
  if cardinality(events)<>cardinality(p_events) then raise exception 'aps_changeover_duplicate_source' using errcode='22023'; end if;
  request_record:=jsonb_build_array(p_expected,p_before_run,p_after_run,p_before_recipe,p_after_recipe,events,
    trim(p_equipment_revision),trim(p_epoch),p_precision_seconds,trim(p_reason));
  select o.* into prior from private.aps_changeover_observation o where o.factory_id=p_factory
    and o.metric='time' and o.evidence->>'capture_request'=p_request::text and o.evidence ? 'capture_request';
  if found then
    if prior.occurrence_id<>p_occurrence or prior.recorded_by is distinct from actor or prior.evidence->'request'<>request_record then
      raise exception 'aps_changeover_request_conflict' using errcode='40001';
    end if;
    return jsonb_build_object('occurrence',p_occurrence,'revision',prior.revision,'value',prior.value::text,'eligible',prior.eligible);
  end if;

  select s.line_id into selected_line from private.aps_changeover_settings s
  where s.factory_id=p_factory order by s.revision desc limit 1;
  if selected_line is null then raise exception 'aps_changeover_pilot_required' using errcode='22023'; end if;
  select o.product_id,r.ended_at into prior_product,prior_finish
  from private.production_execution_runs r join public.production_orders o on (o.factory_id,o.id)=(r.factory_id,r.item_id)
  where r.factory_id=p_factory and r.id=p_before_run and r.line_id=selected_line and r.state<>'ARMED';
  select o.product_id,r.started_at into next_product,next_start
  from private.production_execution_runs r join public.production_orders o on (o.factory_id,o.id)=(r.factory_id,r.item_id)
  where r.factory_id=p_factory and r.id=p_after_run and r.line_id=selected_line and r.state<>'ARMED';
  if prior_finish is null or next_start is null or prior_finish>next_start or next_start>clock_timestamp()
    or not exists(select from public.bom_versions v where (v.factory_id,v.id,v.product_id)=(p_factory,p_before_recipe,prior_product) and v.created_at<=prior_finish)
    or not exists(select from public.bom_versions v where (v.factory_id,v.id,v.product_id)=(p_factory,p_after_recipe,next_product) and v.created_at<=next_start)
    or exists(select from private.production_execution_runs r where r.factory_id=p_factory and r.line_id=selected_line and r.state<>'ARMED'
      and r.id not in (p_before_run,p_after_run) and r.started_at<next_start and coalesce(r.ended_at,'infinity')>prior_finish)
    then raise exception 'aps_changeover_context_unverified' using errcode='22023';
  end if;
  before_config:=jsonb_build_object('product_id',prior_product,'recipe_revision_id',p_before_recipe);
  after_config:=jsonb_build_object('product_id',next_product,'recipe_revision_id',p_after_recipe);
  select b.* into binding from private.aps_changeover_time_bindings b
    where (b.factory_id,b.occurrence_id)=(p_factory,p_occurrence);
  if found then
    if binding.predecessor_run<>p_before_run or binding.successor_run<>p_after_run
      or not exists(select from private.aps_changeover_context c where (c.factory_id,c.id,c.line_id)=(p_factory,binding.context_id,selected_line)
        and c.predecessor=before_config and c.successor=after_config and c.equipment_revision=trim(p_equipment_revision) and c.epoch=trim(p_epoch))
      or events is distinct from (select array_agg(s.event_id order by s.event_id) from private.aps_changeover_time_sources s
        where (s.factory_id,s.occurrence_id)=(p_factory,p_occurrence))
      then raise exception 'aps_changeover_capture_identity_immutable' using errcode='40001';
    end if;
    context_id:=binding.context_id;
  elsif p_expected=0 then
    if exists(select from private.aps_changeover_time_sources s where s.factory_id=p_factory and s.event_id=any(events)) then
      raise exception 'aps_changeover_source_already_linked' using errcode='23505';
    end if;
    select c.id into context_id from private.aps_changeover_context c
      where (c.factory_id,c.line_id,c.equipment_revision,c.epoch)=(p_factory,selected_line,trim(p_equipment_revision),trim(p_epoch))
        and c.predecessor=before_config and c.successor=after_config order by c.id limit 1;
    if context_id is null then
      insert into private.aps_changeover_context(factory_id,line_id,predecessor,successor,equipment_revision,epoch)
        values(p_factory,selected_line,before_config,after_config,trim(p_equipment_revision),trim(p_epoch)) returning id into context_id;
    end if;
    insert into private.aps_changeover_time_bindings(factory_id,occurrence_id,context_id,predecessor_run,successor_run,recorded_by)
      values(p_factory,p_occurrence,context_id,p_before_run,p_after_run,actor);
    insert into private.aps_changeover_time_sources(factory_id,occurrence_id,event_id)
      select p_factory,p_occurrence,event from unnest(events) event;
  else
    raise exception 'aps_changeover_capture_stale' using errcode='40001';
  end if;

  select coalesce(max(o.revision),0)+1 into next_revision from private.aps_changeover_observation o
    where (o.factory_id,o.occurrence_id,o.metric)=(p_factory,p_occurrence,'time');
  if next_revision<>p_expected+1 then raise exception 'aps_changeover_capture_stale' using errcode='40001'; end if;
  projection:=private.aps_changeover_time_evidence(p_factory,p_occurrence);
  if p_expected=0 and not (projection->>'complete')::boolean then
    raise exception 'aps_changeover_time_evidence_incomplete' using errcode='22023';
  end if;
  insert into private.aps_changeover_observation(factory_id,context_id,occurrence_id,metric,revision,observed_at,source_kind,
    evidence,eligible,value,precision,recorded_by)
  values(p_factory,context_id,p_occurrence,'time',next_revision,coalesce((projection->>'observed_at')::timestamptz,next_start),'derived',
    jsonb_build_object('capture_request',p_request,'request',request_record,'projection',projection,
      'site_evidence',case when site_demo then 'demonstration' else 'operational' end),
    not site_demo and (projection->>'complete')::boolean,(projection->>'seconds')::numeric,p_precision_seconds,actor);
  return jsonb_build_object('occurrence',p_occurrence,'revision',next_revision,'value',projection->>'seconds',
    'eligible',not site_demo and (projection->>'complete')::boolean);
end
$$;
revoke all on function public.aps_changeover_capture_time(uuid,uuid,uuid,bigint,uuid,uuid,uuid,uuid,uuid[],text,text,numeric,text)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_capture_time(uuid,uuid,uuid,bigint,uuid,uuid,uuid,uuid,uuid[],text,text,numeric,text) to authenticated;

create function public.aps_changeover_capture_read(p_factory uuid,p_occurrence uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare observation private.aps_changeover_observation%rowtype;
current_projection jsonb;
matches boolean;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'downtime','view');
  select o.* into observation from private.aps_changeover_observation o
    where (o.factory_id,o.occurrence_id,o.metric)=(p_factory,p_occurrence,'time') order by o.revision desc limit 1;
  if not found then raise exception 'aps_changeover_capture_missing' using errcode='P0002'; end if;
  current_projection:=private.aps_changeover_time_evidence(p_factory,p_occurrence);
  matches:=observation.evidence->'projection'=current_projection;
  return jsonb_build_object('occurrence',p_occurrence,'revision',observation.revision,'seconds',observation.value::text,
    'eligible',observation.eligible and matches,'reassessment_required',not matches,
    'observed_at',observation.observed_at,'site_evidence',observation.evidence->>'site_evidence',
    'sources',observation.evidence->'projection'->'sources');
end
$$;
revoke all on function public.aps_changeover_capture_read(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_capture_read(uuid,uuid) to authenticated;

commit;
