begin;

-- Phase 1D evidence-only pilot. No operational triggers, accounting writers,
-- learning eligibility, settings changes, or Planning integration.
create table private.aps_restart_attempt_revisions (
  factory_id uuid not null references public.factories(id),
  attempt_id uuid not null,
  revision bigint not null check (revision > 0),
  attempt_number integer not null check (attempt_number > 0),
  line_id uuid not null,
  run_id uuid not null references private.production_execution_runs(id),
  stop_id uuid not null,
  request_id uuid not null,
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  source_snapshot jsonb not null,
  intent jsonb not null,
  site_evidence text not null check (site_evidence in ('demonstration','operational')),
  initiated_at timestamptz not null,
  first_output_at timestamptz,
  first_conforming_at timestamptz,
  aborted_at timestamptz,
  precision_seconds numeric not null check (precision_seconds>=0.000001 and precision_seconds<'Infinity'::numeric),
  reason text not null check (length(trim(reason)) between 3 and 2000),
  primary key (factory_id,attempt_id,revision),
  unique (factory_id,request_id),
  foreign key (factory_id,line_id) references public.production_lines(factory_id,id),
  foreign key (factory_id,stop_id) references public.downtime_events(factory_id,id)
);
create unique index aps_restart_attempt_identity
  on private.aps_restart_attempt_revisions(factory_id,stop_id,attempt_number) where revision=1;
create index aps_restart_attempt_stop_latest
  on private.aps_restart_attempt_revisions(factory_id,stop_id,attempt_number desc,revision desc);
create index aps_restart_attempt_line_latest
  on private.aps_restart_attempt_revisions(factory_id,line_id,initiated_at,attempt_id);
alter table private.aps_restart_attempt_revisions enable row level security;
revoke all on private.aps_restart_attempt_revisions from public,anon,authenticated,service_role;

-- This slice accepts confirmed planned idle/process stops on the already
-- selected local pilot and within one actual run. Other sources remain future
-- evidence contracts. The recorded stop end does not define restart onset.
create function private.aps_restart_pilot_source(f uuid,r uuid,d uuid)
returns jsonb language sql stable set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('line',run.line_id,'run',run.id,'item',run.item_id,
    'runStart',run.started_at,'runEnd',run.ended_at,'stop',stop.id,'ceasedAt',stop.started_at,
    'stopEndedAt',stop.ended_at,'stopReviewedAt',stop.approved_at,
    'classificationRevision',correction.id,'plannedActivity',coalesce(correction.planned_activity,stop.planned_activity))
  from private.production_execution_runs run
  join public.downtime_events stop on (stop.factory_id,stop.id,stop.line_id)=(run.factory_id,d,run.line_id)
  join public.production_lines line on (line.factory_id,line.id)=(run.factory_id,run.line_id)
  left join lateral (
    select c.id,c.stop_nature,c.planned_activity from public.downtime_classification_corrections c
    where (c.factory_id,c.event_id)=(f,d) order by c.corrected_at desc,c.id desc limit 1
  ) correction on true
  where (run.factory_id,run.id)=(f,r) and run.state in ('ACTIVE','INTERRUPTED','FINISHED') and not line.archived
    and (stop.order_id is null or stop.order_id=run.item_id)
    and not stop.retroactive and stop.blocking_at_start and stop.impact_scope_at_start='whole_line'
    and stop.buffer_minutes_at_start=0
    and stop.approved_at<=statement_timestamp() and stop.ended_at>stop.started_at and stop.ended_at<=statement_timestamp()
    and stop.started_at>=run.started_at and stop.ended_at<=coalesce(run.ended_at,'infinity')
    and coalesce(correction.stop_nature,stop.stop_nature)='planned'
    and coalesce(correction.planned_activity,stop.planned_activity) in ('planned_process','other')
$$;
revoke all on function private.aps_restart_pilot_source(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create function public.aps_restart_capture_pilot(p_factory uuid,p_attempt uuid,p_request uuid,
  p_expected bigint,p_run uuid,p_stop uuid,p_milestones jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  site_demo boolean;
  source jsonb;
  receipt private.aps_restart_attempt_revisions%rowtype;
  previous private.aps_restart_attempt_revisions%rowtype;
  next_attempt private.aps_restart_attempt_revisions%rowtype;
  line uuid;
  pilot uuid;
  start_at timestamptz;
  output_at timestamptz;
  conforming_at timestamptz;
  abort_at timestamptz;
  precision numeric;
  why text;
  payload jsonb;
  attempt_no integer;
  mark record;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'downtime','approve');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');

  if p_attempt is null or p_request is null or p_expected is null or p_expected<0 or p_run is null or p_stop is null
    or jsonb_typeof(p_milestones) is distinct from 'object'
    or (p_expected>0 and p_expected=9223372036854775807) then
    raise exception 'aps_restart_input' using errcode='22023';
  end if;
  if exists(select from jsonb_object_keys(p_milestones) k where k not in
    ('initiatedAt','firstOutputAt','firstConformingAt','abortedAt','precisionSeconds','reason'))
    or jsonb_typeof(p_milestones->'reason') is distinct from 'string'
    or jsonb_typeof(p_milestones->'precisionSeconds') is distinct from 'number' then
    raise exception 'aps_restart_input' using errcode='22023';
  end if;
  for mark in select key,value from jsonb_each(p_milestones)
    where key in ('initiatedAt','firstOutputAt','firstConformingAt','abortedAt') and value<>'null'::jsonb
  loop
    if jsonb_typeof(mark.value)<>'string' or (mark.value#>>'{}') !~
      '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' then
      raise exception 'aps_restart_timestamp' using errcode='22023';
    end if;
  end loop;
  start_at:=(p_milestones->>'initiatedAt')::timestamptz;
  output_at:=(p_milestones->>'firstOutputAt')::timestamptz;
  conforming_at:=(p_milestones->>'firstConformingAt')::timestamptz;
  abort_at:=(p_milestones->>'abortedAt')::timestamptz;
  precision:=(p_milestones->>'precisionSeconds')::numeric;
  why:=trim(p_milestones->>'reason');
  if start_at is null or precision<0.000001 or precision>='Infinity'::numeric or length(why) not between 3 and 2000
    or least(output_at,conforming_at,abort_at)<start_at
    or conforming_at<output_at or abort_at<=start_at or greatest(output_at,conforming_at)>abort_at
    or greatest(start_at,output_at,conforming_at,abort_at)>statement_timestamp() then
    raise exception 'aps_restart_chronology' using errcode='22023';
  end if;

  -- Existing factory writers use this lock. Recheck the actor after waiting.
  select f.is_demo into site_demo from public.factories f where f.id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'downtime','approve');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  payload:=jsonb_build_array(p_attempt,p_expected,p_run,p_stop,start_at,output_at,conforming_at,abort_at,precision,why);
  select * into receipt from private.aps_restart_attempt_revisions where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (receipt.actor_id,receipt.intent) is distinct from (actor,payload) then
      raise exception 'aps_restart_replay_conflict' using errcode='40001';
    end if;
    return jsonb_build_object('attempt',p_attempt,'revision',receipt.revision::text);
  end if;
  -- Lock the actual rows before taking the source snapshot.
  perform 1 from private.production_execution_runs where (factory_id,id)=(p_factory,p_run) for share;
  perform 1 from public.downtime_events where (factory_id,id)=(p_factory,p_stop) for share;
  source:=private.aps_restart_pilot_source(p_factory,p_run,p_stop);
  line:=(source->>'line')::uuid;
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if source is null or line is distinct from pilot or start_at<=(source->>'ceasedAt')::timestamptz
    or greatest(start_at,output_at,conforming_at,abort_at)>=(source->>'runEnd')::timestamptz then
    raise exception 'aps_restart_source' using errcode='22023';
  end if;
  if exists(select from private.aps_restart_attempt_revisions candidate
    where (candidate.factory_id,candidate.line_id,candidate.initiated_at)=(p_factory,line,start_at)
      and candidate.attempt_id<>p_attempt and not exists(select from private.aps_restart_attempt_revisions newer
        where (newer.factory_id,newer.attempt_id)=(candidate.factory_id,candidate.attempt_id) and newer.revision>candidate.revision)) then
    raise exception 'aps_restart_duplicate_onset' using errcode='23505';
  end if;
  -- An overlapping stop record can describe the same interruption. Until
  -- joint source review exists, a second stop cannot become a second episode.
  if exists(select from private.aps_restart_attempt_revisions origin
    where (origin.factory_id,origin.line_id)=(p_factory,line) and origin.revision=1 and origin.stop_id<>p_stop
      and (origin.source_snapshot->>'ceasedAt')::timestamptz<(source->>'stopEndedAt')::timestamptz
      and (source->>'ceasedAt')::timestamptz<(origin.source_snapshot->>'stopEndedAt')::timestamptz) then
    raise exception 'aps_restart_ambiguous_stop' using errcode='22023';
  end if;
  select * into previous from private.aps_restart_attempt_revisions
    where (factory_id,attempt_id)=(p_factory,p_attempt) order by revision desc limit 1;
  if coalesce(previous.revision,0)<>p_expected then raise exception 'aps_restart_stale' using errcode='40001'; end if;
  if previous.revision is null then
    select * into previous from private.aps_restart_attempt_revisions
      where (factory_id,stop_id)=(p_factory,p_stop) order by attempt_number desc,revision desc limit 1;
    if previous.revision is not null and (previous.aborted_at is null or start_at<previous.aborted_at) then
      raise exception 'aps_restart_attempt_open' using errcode='22023';
    end if;
    attempt_no:=coalesce(previous.attempt_number,0)+1;
  else
    if (previous.run_id,previous.stop_id,previous.line_id) is distinct from (p_run,p_stop,line) then
      raise exception 'aps_restart_identity' using errcode='22023';
    end if;
    attempt_no:=previous.attempt_number;
    if attempt_no>1 then
      select * into previous from private.aps_restart_attempt_revisions
        where (factory_id,stop_id,attempt_number)=(p_factory,p_stop,attempt_no-1) order by revision desc limit 1;
      if previous.aborted_at is null or start_at<previous.aborted_at then
        raise exception 'aps_restart_attempt_order' using errcode='22023';
      end if;
    end if;
    select * into next_attempt from private.aps_restart_attempt_revisions
      where (factory_id,stop_id,attempt_number)=(p_factory,p_stop,attempt_no+1) order by revision desc limit 1;
    if found and (abort_at is null or abort_at>next_attempt.initiated_at) then
      raise exception 'aps_restart_attempt_order' using errcode='22023';
    end if;
  end if;
  insert into private.aps_restart_attempt_revisions(factory_id,attempt_id,revision,attempt_number,line_id,run_id,stop_id,
    request_id,actor_id,source_snapshot,intent,site_evidence,initiated_at,first_output_at,first_conforming_at,aborted_at,precision_seconds,reason)
  values(p_factory,p_attempt,p_expected+1,attempt_no,line,p_run,p_stop,p_request,actor,source,payload,
    case when site_demo then 'demonstration' else 'operational' end,start_at,output_at,conforming_at,abort_at,precision,why);
  return jsonb_build_object('attempt',p_attempt,'revision',(p_expected+1)::text);
end
$$;

create function public.aps_restart_pilot_read(p_factory uuid,p_attempt uuid,p_revision bigint default null)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  evidence private.aps_restart_attempt_revisions%rowtype;
  current_source jsonb;
  sources_current boolean;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'lean','view');
  select * into evidence from private.aps_restart_attempt_revisions
    where (factory_id,attempt_id)=(p_factory,p_attempt) and (p_revision is null or revision=p_revision)
    order by revision desc limit 1;
  if not found then raise exception 'aps_restart_missing' using errcode='P0002'; end if;
  current_source:=private.aps_restart_pilot_source(p_factory,evidence.run_id,evidence.stop_id);
  sources_current:=current_source is not null
    and (current_source-'runEnd')=(evidence.source_snapshot-'runEnd')
    and greatest(evidence.initiated_at,evidence.first_output_at,evidence.first_conforming_at,evidence.aborted_at)
      <coalesce((current_source->>'runEnd')::timestamptz,'infinity');
  return jsonb_build_object('attempt',p_attempt,'revision',evidence.revision::text,
    'attemptNumber',evidence.attempt_number,'source',evidence.source_snapshot,'sourcesCurrent',sources_current,
    'siteEvidence',evidence.site_evidence,'state',case when evidence.aborted_at is null then 'open' else 'aborted' end,
    'initiatedAt',evidence.initiated_at,'firstOutputAt',evidence.first_output_at,'firstConformingAt',evidence.first_conforming_at,
    'abortedAt',evidence.aborted_at,'stableAt',null,'eligible',false,'reason',evidence.reason,
    'milestoneSource','manually_verified','ceasedSource','derived_from_reviewed_stop',
    'precisionSeconds',evidence.precision_seconds::text,'reviewedBy',evidence.actor_id,'recordedAt',evidence.recorded_at,
    'cessationToOnsetSeconds',extract(epoch from evidence.initiated_at-(evidence.source_snapshot->>'ceasedAt')::timestamptz)::text);
end
$$;

revoke all on function public.aps_restart_capture_pilot(uuid,uuid,uuid,bigint,uuid,uuid,jsonb),
  public.aps_restart_pilot_read(uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_capture_pilot(uuid,uuid,uuid,bigint,uuid,uuid,jsonb),
  public.aps_restart_pilot_read(uuid,uuid,bigint) to authenticated;

commit;
