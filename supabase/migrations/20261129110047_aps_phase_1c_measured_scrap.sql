begin;

-- An analytical attribution of existing posted mass. No accounting writer is called.
create table private.aps_changeover_scrap_bindings (
  factory_id uuid not null,
  occurrence_id uuid not null,
  entry_id uuid not null,
  downtime_id uuid not null,
  measurement_ref text not null check (length(measurement_ref) between 1 and 200),
  primary key (factory_id,occurrence_id),
  unique (factory_id,entry_id),
  unique (factory_id,measurement_ref),
  foreign key (factory_id,occurrence_id) references private.aps_changeover_time_bindings(factory_id,occurrence_id),
  foreign key (factory_id,entry_id) references public.production_entries(factory_id,id),
  foreign key (factory_id,downtime_id) references private.aps_changeover_time_sources(factory_id,event_id)
);
alter table private.aps_changeover_scrap_bindings enable row level security;
revoke all on private.aps_changeover_scrap_bindings from public,anon,authenticated,service_role;
create unique index aps_changeover_scrap_request on private.aps_changeover_observation(factory_id,(evidence->>'request_id'))
  where metric='scrap' and evidence ? 'request_id';
create index aps_changeover_scrap_successor_lookup on private.aps_changeover_time_bindings(factory_id,successor_run);

create function private.aps_changeover_scrap_basis(p_factory uuid,p_occurrence uuid,p_entry uuid,p_event uuid) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('entry',e.id,'downtime',d.id,'occurred_at',d.ended_at,
    'total_kg',e.effective_scrap_kg,'startup_kg',e.effective_startup_kg,
    'time_revision',timing.revision,'time_projection',timing.evidence->'projection',
    'reported_restart_kg',restart.minimum_kg,'reported_restart_sources',restart.sources)
  from private.aps_changeover_time_bindings b
  join private.aps_changeover_context c on (c.factory_id,c.id)=(b.factory_id,b.context_id)
  join private.production_execution_runs r on (r.factory_id,r.id)=(b.factory_id,b.successor_run)
  join public.production_entries e on (e.factory_id,e.id,e.line_id,e.order_id)=(b.factory_id,p_entry,c.line_id,r.item_id)
  join private.aps_changeover_time_sources link on (link.factory_id,link.occurrence_id,link.event_id)=(b.factory_id,b.occurrence_id,p_event)
  join public.downtime_events d on (d.factory_id,d.id)=(link.factory_id,link.event_id)
  join lateral (
    select o.revision,o.evidence from private.aps_changeover_observation o
    where (o.factory_id,o.occurrence_id,o.metric)=(b.factory_id,b.occurrence_id,'time')
    order by o.revision desc limit 1
  ) timing on true
  cross join lateral (
    select coalesce(sum(a.restart_scrap_quantity),0) as minimum_kg,
      coalesce(bool_and(a.scrap_unit is not distinct from 'kg' and a.restart_scrap_quantity<'Infinity'::numeric),true) as valid,
      coalesce(jsonb_agg(jsonb_build_array(a.id,a.restart_scrap_quantity,a.recorded_at) order by a.id),'[]'::jsonb) as sources
    from private.aps_changeover_time_sources ts join public.production_loss_actuals a
      on (a.factory_id,a.event_id)=(ts.factory_id,ts.event_id)
    where (ts.factory_id,ts.occurrence_id)=(b.factory_id,b.occurrence_id) and a.restart_scrap_quantity>0
  ) restart
  where (b.factory_id,b.occurrence_id)=(p_factory,p_occurrence)
    and restart.valid
    and e.effective_scrap_kg>=0 and e.effective_scrap_kg<'Infinity'::numeric
    and e.effective_startup_kg>=0 and e.effective_startup_kg<=e.effective_scrap_kg
    and (timing.evidence#>>'{projection,complete}')::boolean
    and timing.evidence->'projection'=private.aps_changeover_time_evidence(p_factory,p_occurrence)
$$;
revoke all on function private.aps_changeover_scrap_basis(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.aps_changeover_capture_scrap(p_factory uuid,p_occurrence uuid,p_request uuid,
  p_expected bigint,p_entry uuid,p_event uuid,p_measurement_ref text,p_kg numeric,p_resolution numeric,p_complete boolean,
  p_restart_kg numeric,p_regular_kg numeric,p_disjoint boolean,p_note text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  reference text:=lower(trim(p_measurement_ref));
  demo boolean;
  context_key uuid;
  bound private.aps_changeover_scrap_bindings%rowtype;
  previous private.aps_changeover_observation%rowtype;
  basis jsonb;
  payload jsonb;
  next_revision bigint;
  value_kg numeric;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','edit');
  select is_demo into demo from public.factories where id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','edit');
  if p_occurrence is null or p_entry is null or p_event is null or p_request is null or p_expected is null or p_expected<0
    or reference is null or length(reference) not between 1 and 200 or p_complete is null
    or p_disjoint is distinct from true or p_note is null or length(trim(p_note)) not between 3 and 2000
    or p_restart_kg is null or not (p_restart_kg>=0 and p_restart_kg<'Infinity'::numeric)
    or p_regular_kg is null or not (p_regular_kg>=0 and p_regular_kg<'Infinity'::numeric)
    or p_kg is null or not (p_kg>=0 and p_kg<'Infinity'::numeric)
    or p_resolution is null or not (p_resolution>0 and p_resolution<'Infinity'::numeric) then
    raise exception 'aps_changeover_scrap_invalid' using errcode='22023';
  end if;
  payload:=jsonb_build_array(p_expected,p_entry,p_event,reference,p_kg,p_resolution,p_complete,p_restart_kg,p_regular_kg,p_disjoint,trim(p_note));
  select o.* into previous from private.aps_changeover_observation o
    where o.factory_id=p_factory and o.metric='scrap' and o.evidence ? 'request_id' and o.evidence->>'request_id'=p_request::text;
  if found then
    if previous.occurrence_id<>p_occurrence or previous.recorded_by is distinct from actor
      or previous.evidence->'payload' is distinct from payload then
      raise exception 'aps_changeover_scrap_request_conflict' using errcode='40001';
    end if;
    return jsonb_build_object('revision',previous.revision,'replay',true);
  end if;
  select b.context_id into context_key from private.aps_changeover_time_bindings b
  join private.aps_changeover_context c on (c.factory_id,c.id)=(b.factory_id,b.context_id)
  where (b.factory_id,b.occurrence_id)=(p_factory,p_occurrence) and c.line_id=(
    select line_id from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1);
  if context_key is null then raise exception 'aps_changeover_scrap_context_missing' using errcode='22023'; end if;
  perform 1 from public.production_entries where (factory_id,id)=(p_factory,p_entry) for share;
  perform 1 from public.downtime_events where (factory_id,id)=(p_factory,p_event) for share;
  basis:=private.aps_changeover_scrap_basis(p_factory,p_occurrence,p_entry,p_event);
  if basis is null or p_restart_kg<(basis->>'reported_restart_kg')::numeric
    or p_kg+p_restart_kg+p_regular_kg>(basis->>'total_kg')::numeric-(basis->>'startup_kg')::numeric then
    raise exception 'aps_changeover_scrap_evidence_invalid' using errcode='22023';
  end if;
  select coalesce(max(revision),0)+1 into next_revision from private.aps_changeover_observation
    where (factory_id,occurrence_id,metric)=(p_factory,p_occurrence,'scrap');
  if next_revision-1<>p_expected then raise exception 'aps_changeover_scrap_stale' using errcode='40001'; end if;
  select b.* into bound from private.aps_changeover_scrap_bindings b where (b.factory_id,b.occurrence_id)=(p_factory,p_occurrence);
  if not found then
    insert into private.aps_changeover_scrap_bindings(factory_id,occurrence_id,entry_id,downtime_id,measurement_ref)
      values(p_factory,p_occurrence,p_entry,p_event,reference);
  elsif (bound.entry_id,bound.downtime_id,bound.measurement_ref) is distinct from (p_entry,p_event,reference) then
    raise exception 'aps_changeover_scrap_binding_immutable' using errcode='40001';
  end if;
  value_kg:=case when p_complete then p_kg end;
  insert into private.aps_changeover_observation(factory_id,context_id,occurrence_id,metric,revision,observed_at,
    source_kind,evidence,eligible,value,precision,recorded_by)
  values(p_factory,context_key,p_occurrence,'scrap',next_revision,(basis->>'occurred_at')::timestamptz,
    'measured',jsonb_build_object('request_id',p_request,'payload',payload,'basis',basis,'measurement_ref',reference,
      'weighed_kg',p_kg,'restart_kg',p_restart_kg,'regular_kg',p_regular_kg,'disjoint',p_disjoint,'review_note',trim(p_note),
      'unclassified_kg',(basis->>'total_kg')::numeric-(basis->>'startup_kg')::numeric-p_kg-p_restart_kg-p_regular_kg,
      'complete',p_complete,'site_evidence',case when demo then 'demonstration' else 'operational' end),
    not demo and p_complete,value_kg,p_resolution,actor);
  return jsonb_build_object('revision',next_revision,'kg',value_kg::text,'eligible',not demo and p_complete);
end
$$;
revoke all on function public.aps_changeover_capture_scrap(uuid,uuid,uuid,bigint,uuid,uuid,text,numeric,numeric,boolean,numeric,numeric,boolean,text)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_capture_scrap(uuid,uuid,uuid,bigint,uuid,uuid,text,numeric,numeric,boolean,numeric,numeric,boolean,text) to authenticated;

create function public.aps_changeover_scrap_read(p_factory uuid,p_occurrence uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  saved private.aps_changeover_observation%rowtype;
  bound private.aps_changeover_scrap_bindings%rowtype;
  current_basis jsonb;
  is_current boolean;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','view');
  select * into saved from private.aps_changeover_observation
    where (factory_id,occurrence_id,metric)=(p_factory,p_occurrence,'scrap') order by revision desc limit 1;
  if not found then return jsonb_build_object('state','unknown'); end if;
  select * into bound from private.aps_changeover_scrap_bindings where (factory_id,occurrence_id)=(p_factory,p_occurrence);
  current_basis:=private.aps_changeover_scrap_basis(p_factory,p_occurrence,bound.entry_id,bound.downtime_id);
  is_current:=current_basis is not null and current_basis=saved.evidence->'basis';
  return jsonb_build_object('revision',saved.revision,'kg',case when is_current then saved.value::text end,
    'historical_kg',case when not is_current then saved.value::text end,'source_kind',saved.source_kind,
    'weighed_kg',saved.evidence->>'weighed_kg','precision',saved.precision::text,'site_evidence',saved.evidence->>'site_evidence',
    'restart_kg',saved.evidence->>'restart_kg','regular_kg',saved.evidence->>'regular_kg','note',saved.evidence->>'review_note',
    'measurement_ref',bound.measurement_ref,'event_id',bound.downtime_id,'complete',saved.evidence->'complete',
    'unclassified_kg',saved.evidence->>'unclassified_kg',
    'eligible',is_current and saved.eligible,'reassessment_required',not is_current,
    'state',case when not is_current then 'reassessment' when saved.value is null then 'unknown' else 'measured' end);
end
$$;
revoke all on function public.aps_changeover_scrap_read(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_scrap_read(uuid,uuid) to authenticated;

create function public.aps_changeover_scrap_context(p_factory uuid,p_entry uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','view');
  return coalesce((
    select jsonb_agg(to_jsonb(choice) order by choice.finished_at desc,choice.occurrence)
    from (
      select b.occurrence_id as occurrence,chosen.event_id as event,
        prior_order.code as predecessor,next_order.code as successor,prior_run.ended_at as finished_at,
        e.effective_scrap_kg::text as total_kg,e.effective_startup_kg::text as startup_kg,
        basis.data->>'reported_restart_kg' as restart_floor_kg,
        public.aps_changeover_scrap_read(p_factory,b.occurrence_id) as review
      from public.production_entries e
      join private.production_execution_runs r on (r.factory_id,r.item_id,r.line_id)=(e.factory_id,e.order_id,e.line_id)
      join private.aps_changeover_time_bindings b on (b.factory_id,b.successor_run)=(r.factory_id,r.id)
      join private.production_execution_runs prior_run on (prior_run.factory_id,prior_run.id)=(b.factory_id,b.predecessor_run)
      join public.production_orders prior_order on (prior_order.factory_id,prior_order.id)=(prior_run.factory_id,prior_run.item_id)
      join public.production_orders next_order on (next_order.factory_id,next_order.id)=(r.factory_id,r.item_id)
      left join private.aps_changeover_scrap_bindings saved on (saved.factory_id,saved.occurrence_id)=(b.factory_id,b.occurrence_id)
      join lateral (
        select ts.event_id from private.aps_changeover_time_sources ts
        where (ts.factory_id,ts.occurrence_id)=(b.factory_id,b.occurrence_id)
          and (saved.downtime_id is null or ts.event_id=saved.downtime_id)
        order by ts.event_id limit 1
      ) chosen on true
      cross join lateral (select private.aps_changeover_scrap_basis(p_factory,b.occurrence_id,p_entry,chosen.event_id) as data) basis
      where (e.factory_id,e.id)=(p_factory,p_entry) and (saved.entry_id is null or saved.entry_id=p_entry)
        and (saved.entry_id=p_entry or (basis.data is not null and e.line_id=(
          select line_id from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1)
          and not exists(select 1 from private.aps_changeover_scrap_bindings assigned where (assigned.factory_id,assigned.entry_id)=(p_factory,p_entry))))
      order by prior_run.ended_at desc,b.occurrence_id limit 25
    ) choice
  ),'[]'::jsonb);
end
$$;
revoke all on function public.aps_changeover_scrap_context(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_scrap_context(uuid,uuid) to authenticated;

create or replace function public.aps_changeover_learning_read(p_factory uuid,p_context uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  pilot uuid;
  result jsonb;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'downtime','view');
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if pilot is null then return jsonb_build_object('pilotConfigured',false,'contexts','[]'::jsonb); end if;
  if p_context is null then
    with choices as (
      select c.id,c.created_at,c.equipment_revision,c.epoch,before_bom.version as before_version,after_bom.version as after_version,
        p.name as before_name,p.name_ar as before_name_ar,s.name as after_name,s.name_ar as after_name_ar
      from private.aps_changeover_context c
      left join public.products p on p.factory_id=c.factory_id and p.id::text=c.predecessor->>'product_id'
      left join public.products s on s.factory_id=c.factory_id and s.id::text=c.successor->>'product_id'
      left join public.bom_versions before_bom on before_bom.factory_id=c.factory_id and before_bom.id::text=c.predecessor->>'recipe_revision_id'
      left join public.bom_versions after_bom on after_bom.factory_id=c.factory_id and after_bom.id::text=c.successor->>'recipe_revision_id'
      where c.factory_id=p_factory and c.line_id=pilot
      order by c.created_at desc,c.id limit 51
    ), page as (select * from choices order by created_at desc,id limit 50)
    select jsonb_build_object('pilotConfigured',true,'moreContexts',(select count(*)>50 from choices),
      'contexts',coalesce(jsonb_agg(to_jsonb(page) order by created_at desc,id),'[]'::jsonb))
    into result from page;
    return result;
  end if;
  if not exists(select from private.aps_changeover_context c where (c.factory_id,c.line_id,c.id)=(p_factory,pilot,p_context)) then
    raise exception 'aps_changeover_context_missing' using errcode='P0002';
  end if;
  with current_rows as (
    select distinct on(o.occurrence_id,o.metric) o.occurrence_id as id,o.metric,o.revision,o.source_kind,o.eligible,
      o.value,o.evidence->>'site_evidence' as site_evidence,o.evidence->'projection' as projection,o.evidence->'basis' as basis,o.observed_at
    from private.aps_changeover_observation o where (o.factory_id,o.context_id)=(p_factory,p_context)
    order by o.occurrence_id,o.metric,o.revision desc limit 501
  ), inspected as (
    select id,metric,revision,source_kind,value::text as value,site_evidence,observed_at,eligible,
      case when metric='time' and projection is not null
        then projection=private.aps_changeover_time_evidence(p_factory,id)
        when metric='scrap' and basis is not null then coalesce((
          select basis=private.aps_changeover_scrap_basis(p_factory,id,b.entry_id,b.downtime_id)
          from private.aps_changeover_scrap_bindings b where (b.factory_id,b.occurrence_id)=(p_factory,id)
        ),false) else null end as current
    from current_rows
  )
  select jsonb_build_object('complete',count(*)<=500,
    'observations',case when count(*)<=500 then coalesce(jsonb_agg(to_jsonb(inspected) order by observed_at,id,metric),'[]'::jsonb)
      else '[]'::jsonb end) into result from inspected;
  return result;
end
$$;

commit;
