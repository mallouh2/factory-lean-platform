begin;

-- Read-only contextual discovery. Capture continues through the existing
-- authoritative, permission-scoped transaction. No new writer or settings change.
create function public.aps_changeover_capture_context(p_factory uuid,p_event uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  anchor public.downtime_events%rowtype;
  binding private.aps_changeover_time_bindings%rowtype;
  previous_run private.production_execution_runs%rowtype;
  following_run private.production_execution_runs%rowtype;
  current_context private.aps_changeover_context%rowtype;
  record_data jsonb;
  evidence_events jsonb;
  runs jsonb;
  pilot uuid;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'downtime','approve');
  select * into anchor from public.downtime_events where (factory_id,id)=(p_factory,p_event);
  if not found then raise exception 'aps_changeover_event_missing' using errcode='P0002'; end if;
  select b.* into binding from private.aps_changeover_time_sources s
    join private.aps_changeover_time_bindings b using(factory_id,occurrence_id)
    where (s.factory_id,s.event_id)=(p_factory,p_event);
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;

  if binding.occurrence_id is not null then
    record_data:=public.aps_changeover_capture_read(p_factory,binding.occurrence_id);
    select * into current_context from private.aps_changeover_context where (factory_id,id)=(p_factory,binding.context_id);
    select * into previous_run from private.production_execution_runs where (factory_id,id)=(p_factory,binding.predecessor_run);
    select * into following_run from private.production_execution_runs where (factory_id,id)=(p_factory,binding.successor_run);
  elsif pilot is null then
    return jsonb_build_object('reason','changeoverPilotRequired');
  elsif anchor.line_id is distinct from pilot then
    return jsonb_build_object('reason','changeoverEventOtherLine');
  else
    if anchor.ended_at is null or anchor.approved_at is null then
      return jsonb_build_object('reason','changeoverEventUnreviewed');
    end if;
    select * into previous_run from private.production_execution_runs
      where factory_id=p_factory and line_id=pilot and ended_at<=anchor.started_at and state<>'ARMED'
      order by ended_at desc,id limit 1;
    select * into following_run from private.production_execution_runs
      where factory_id=p_factory and line_id=pilot and started_at>=anchor.ended_at and state<>'ARMED'
      order by started_at,id limit 1;
    if previous_run.id is null or following_run.id is null or previous_run.id=following_run.id
      or exists(select from private.production_execution_runs r where r.factory_id=p_factory and r.line_id=pilot
        and r.state<>'ARMED' and r.id not in (previous_run.id,following_run.id)
        and ((r.ended_at=previous_run.ended_at or r.started_at=following_run.started_at)
          or (r.started_at<following_run.started_at and coalesce(r.ended_at,'infinity')>previous_run.ended_at)))
      then return jsonb_build_object('reason','changeoverRunContextMissing'); end if;
  end if;

  if binding.occurrence_id is not null then
    select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'startedAt',d.started_at,'endedAt',d.ended_at,
      'equipment',w.name,'equipmentAr',w.name_ar) order by d.started_at,d.id),'[]'::jsonb) into evidence_events
    from private.aps_changeover_time_sources s
    join public.downtime_events d on (d.factory_id,d.id)=(s.factory_id,s.event_id)
    join public.work_centers w on (w.factory_id,w.id)=(d.factory_id,d.work_center_id)
    where (s.factory_id,s.occurrence_id)=(p_factory,binding.occurrence_id);
  else
    select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'startedAt',d.started_at,'endedAt',d.ended_at,
      'equipment',w.name,'equipmentAr',w.name_ar) order by d.started_at,d.id),'[]'::jsonb) into evidence_events
    from public.downtime_events d
    join public.work_centers w on (w.factory_id,w.id)=(d.factory_id,d.work_center_id)
    left join lateral (
      select c.corrected_at,c.stop_nature,c.planned_activity
      from public.downtime_classification_corrections c
      where (c.factory_id,c.event_id)=(d.factory_id,d.id)
      order by c.corrected_at desc,c.id desc limit 1
    ) latest on true
    where d.factory_id=p_factory and d.line_id=pilot and d.started_at>=previous_run.ended_at
      and d.ended_at<=following_run.started_at and d.ended_at>d.started_at
      and d.approved_at is not null and (latest.corrected_at is null or latest.corrected_at<=d.approved_at)
      and coalesce(latest.stop_nature,d.stop_nature)='planned' and coalesce(latest.planned_activity,d.planned_activity)='changeover'
      and d.blocking_at_start and d.impact_scope_at_start='whole_line' and not d.retroactive
      and not exists(select from private.aps_changeover_time_sources used where (used.factory_id,used.event_id)=(d.factory_id,d.id));
    if not exists(select from jsonb_array_elements(evidence_events) event where event->>'id'=p_event::text) then
      return jsonb_build_object('reason','changeoverEventIneligible');
    end if;
  end if;

  select jsonb_object_agg(x.side,jsonb_build_object(
    'id',x.run_id,'order',o.code,'product',p.name,'productAr',p.name_ar,'at',x.boundary,
    'recipes',coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'version',b.version) order by b.version desc,b.id)
      from public.bom_versions b where (b.factory_id,b.product_id)=(o.factory_id,o.product_id)
        and b.created_at<=x.boundary and (x.pinned_recipe is null or b.id::text=x.pinned_recipe)),'[]'::jsonb)
  )) into runs
  from (values('predecessor',previous_run.id,previous_run.item_id,previous_run.ended_at,current_context.predecessor->>'recipe_revision_id'),
    ('successor',following_run.id,following_run.item_id,following_run.started_at,current_context.successor->>'recipe_revision_id')
  )x(side,run_id,item_id,boundary)
  join public.production_orders o on (o.factory_id,o.id)=(p_factory,x.item_id)
  join public.products p on (p.factory_id,p.id)=(o.factory_id,o.product_id);

  if runs is null or not (runs ? 'predecessor' and runs ? 'successor')
    or jsonb_array_length(runs#>'{predecessor,recipes}')=0 or jsonb_array_length(runs#>'{successor,recipes}')=0 then
    return jsonb_build_object('reason','changeoverRecipeEvidenceMissing','capture',record_data);
  end if;
  return jsonb_build_object('capture',record_data,'runs',runs,'sources',evidence_events,
    'readOnly',binding.occurrence_id is not null and current_context.line_id is distinct from pilot,
    'equipmentRevision',current_context.equipment_revision,'epoch',current_context.epoch);
end
$$;

create function public.aps_changeover_learning_read(p_factory uuid,p_context uuid default null) returns jsonb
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
      o.value,o.evidence->>'site_evidence' as site_evidence,o.evidence->'projection' as projection,o.observed_at
    from private.aps_changeover_observation o where (o.factory_id,o.context_id)=(p_factory,p_context)
    order by o.occurrence_id,o.metric,o.revision desc limit 501
  ), inspected as (
    select id,metric,revision,source_kind,value::text as value,site_evidence,observed_at,eligible,
      case when metric='time' and projection is not null
        then projection=private.aps_changeover_time_evidence(p_factory,id) else null end as current
    from current_rows
  )
  select jsonb_build_object('complete',count(*)<=500,
    'observations',case when count(*)<=500 then coalesce(jsonb_agg(to_jsonb(inspected) order by observed_at,id,metric),'[]'::jsonb)
      else '[]'::jsonb end) into result from inspected;
  return result;
end
$$;

revoke all on function public.aps_changeover_capture_context(uuid,uuid),public.aps_changeover_learning_read(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_capture_context(uuid,uuid),public.aps_changeover_learning_read(uuid,uuid)
  to authenticated;

commit;
