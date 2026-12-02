begin;

-- A stability criterion is explicit Engineering policy, effective from
-- approval, for one verified warm-restart configuration. No defaults or seeds.
create table private.aps_restart_stability_criteria (
  factory_id uuid not null references public.factories(id),
  line_id uuid not null,
  scope_key text not null,
  revision bigint not null check (revision > 0),
  effective_at timestamptz not null,
  setup_snapshot jsonb not null,
  procedure_ref text not null check (length(trim(procedure_ref)) between 3 and 500),
  required_checks text not null check (length(trim(required_checks)) between 3 and 2000),
  sustain_seconds numeric not null check (sustain_seconds>=0.000001 and sustain_seconds<'Infinity'::numeric),
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  intent jsonb not null,
  primary key (factory_id,line_id,scope_key,revision),
  foreign key (factory_id,line_id) references public.production_lines(factory_id,id),
  unique (factory_id,request_id)
);

create table private.aps_restart_stability_reviews (
  factory_id uuid not null,
  attempt_id uuid not null,
  revision bigint not null check (revision > 0),
  attempt_revision bigint not null,
  line_id uuid not null,
  scope_key text not null,
  criterion_revision bigint not null,
  setup_snapshot jsonb not null,
  window_start timestamptz not null,
  window_end timestamptz not null check (window_end>window_start),
  observation_ref text not null check (length(trim(observation_ref)) between 3 and 500),
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  intent jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (factory_id,attempt_id,revision),
  foreign key (factory_id,attempt_id,attempt_revision)
    references private.aps_restart_attempt_revisions(factory_id,attempt_id,revision),
  foreign key (factory_id,line_id,scope_key,criterion_revision)
    references private.aps_restart_stability_criteria(factory_id,line_id,scope_key,revision),
  unique (factory_id,request_id)
);
create index aps_restart_stability_observation on private.aps_restart_stability_reviews(factory_id,lower(observation_ref));
alter table private.aps_restart_stability_criteria enable row level security;
alter table private.aps_restart_stability_reviews enable row level security;
revoke all on private.aps_restart_stability_criteria,private.aps_restart_stability_reviews from public,anon,authenticated,service_role;

create function private.aps_restart_stability_scope(f uuid,r uuid)
returns jsonb language sql stable set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('line',a.line_id,'recipe',a.recipe_id,'run',a.run_id,'item',a.item_id,
    'setupRevision',a.revision::text,'equipmentRevision',a.equipment_revision,'epoch',a.epoch,
    'scopeKey',encode(sha256(convert_to(jsonb_build_array(a.recipe_id,a.equipment_revision,a.epoch,a.fingerprint)::text,'UTF8')),'hex'))
  from private.production_execution_runs run
  cross join lateral (
    select * from private.aps_changeover_configuration_attestations a
    where (a.factory_id,a.item_id,a.run_id,a.line_id)=(run.factory_id,run.item_id,run.id,run.line_id)
    order by revision desc limit 1
  ) a
  where (run.factory_id,run.id)=(f,r) and run.state<>'ARMED'
    and a.fingerprint=private.aps_changeover_configuration_fingerprint(f,a.item_id,a.line_id,a.recipe_id)
$$;
revoke all on function private.aps_restart_stability_scope(uuid,uuid) from public,anon,authenticated,service_role;

create function public.aps_restart_approve_stability_criterion(p_factory uuid,p_run uuid,p_setup_revision bigint,
  p_expected bigint,p_request uuid,p_procedure text,p_checks text,p_sustain_seconds numeric)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  previous private.aps_restart_stability_criteria%rowtype;
  scope jsonb;
  scope_token text;
  pilot uuid;
  line uuid;
  intent jsonb;
  revision_now bigint;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  perform 1 from public.factories where id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  if p_run is null or p_setup_revision is null or p_setup_revision<=0 or p_request is null
    or p_expected is null or p_expected<0 or p_expected=9223372036854775807
    or length(trim(coalesce(p_procedure,''))) not between 3 and 500
    or length(trim(coalesce(p_checks,''))) not between 3 and 2000
    or p_sustain_seconds is null or p_sustain_seconds<0.000001 or p_sustain_seconds>='Infinity'::numeric
    or p_sustain_seconds<>trunc(p_sustain_seconds,6) then
    raise exception 'aps_restart_criterion_input' using errcode='22023';
  end if;
  intent:=jsonb_build_array(p_run,p_setup_revision,p_expected,trim(p_procedure),trim(p_checks),p_sustain_seconds);
  select * into previous from private.aps_restart_stability_criteria where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (previous.actor_id,previous.intent) is distinct from (actor,intent) then
      raise exception 'aps_restart_stability_replay' using errcode='40001';
    end if;
    return jsonb_build_object('scopeKey',previous.scope_key,'revision',previous.revision::text,'effectiveAt',previous.effective_at);
  end if;
  scope:=private.aps_restart_stability_scope(p_factory,p_run);
  line:=(scope->>'line')::uuid;
  scope_token:=scope->>'scopeKey';
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if scope is null or line is distinct from pilot or (scope->>'setupRevision')::bigint is distinct from p_setup_revision then
    raise exception 'aps_restart_stability_setup' using errcode='22023';
  end if;
  select coalesce(max(c.revision),0) into revision_now from private.aps_restart_stability_criteria c
    where (c.factory_id,c.line_id,c.scope_key)=(p_factory,line,scope_token);
  if revision_now<>p_expected then raise exception 'aps_restart_stability_stale' using errcode='40001'; end if;
  insert into private.aps_restart_stability_criteria(factory_id,line_id,scope_key,revision,effective_at,setup_snapshot,
    procedure_ref,required_checks,sustain_seconds,actor_id,request_id,intent)
  values(p_factory,line,scope_token,p_expected+1,clock_timestamp(),scope,trim(p_procedure),trim(p_checks),
    p_sustain_seconds,actor,p_request,intent) returning * into previous;
  return jsonb_build_object('scopeKey',previous.scope_key,'revision',previous.revision::text,'effectiveAt',previous.effective_at);
end
$$;

create function public.aps_restart_confirm_stability(p_factory uuid,p_attempt uuid,p_attempt_revision bigint,
  p_setup_revision bigint,p_criterion_revision bigint,p_expected bigint,p_request uuid,
  p_window_start timestamptz,p_window_end timestamptz,p_observation_ref text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  attempt private.aps_restart_attempt_revisions%rowtype;
  criterion private.aps_restart_stability_criteria%rowtype;
  previous private.aps_restart_stability_reviews%rowtype;
  attempt_view jsonb;
  scope jsonb;
  scope_token text;
  intent jsonb;
  run_end timestamptz;
  pilot uuid;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  perform 1 from public.factories where id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  if p_attempt is null or p_attempt_revision is null or p_attempt_revision<=0
    or p_setup_revision is null or p_setup_revision<=0 or p_criterion_revision is null or p_criterion_revision<=0
    or p_expected is null or p_expected<0 or p_expected=9223372036854775807 or p_request is null
    or p_window_start is null or not isfinite(p_window_start) or p_window_end is null
    or p_window_end<=p_window_start or p_window_end>statement_timestamp()
    or length(trim(coalesce(p_observation_ref,''))) not between 3 and 500 then
    raise exception 'aps_restart_stability_input' using errcode='22023';
  end if;
  intent:=jsonb_build_array(p_attempt,p_attempt_revision,p_setup_revision,p_criterion_revision,p_expected,
    p_window_start,p_window_end,trim(p_observation_ref));
  select * into previous from private.aps_restart_stability_reviews where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (previous.actor_id,previous.intent) is distinct from (actor,intent) then
      raise exception 'aps_restart_stability_replay' using errcode='40001';
    end if;
    return jsonb_build_object('attempt',p_attempt,'revision',previous.revision::text);
  end if;
  select * into attempt from private.aps_restart_attempt_revisions where (factory_id,attempt_id)=(p_factory,p_attempt)
    order by revision desc limit 1;
  if attempt.revision is distinct from p_attempt_revision then raise exception 'aps_restart_stability_stale' using errcode='40001'; end if;
  select ended_at into run_end from private.production_execution_runs where (factory_id,id)=(p_factory,attempt.run_id) for share;
  perform 1 from public.downtime_events where (factory_id,id)=(p_factory,attempt.stop_id) for share;
  attempt_view:=public.aps_restart_pilot_read(p_factory,p_attempt,p_attempt_revision);
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if attempt.line_id is distinct from pilot or attempt.aborted_at is not null or attempt.first_conforming_at is null
    or (attempt_view->>'sourcesCurrent')::boolean is not true or p_window_start<attempt.first_conforming_at
    or p_window_end>=run_end then
    raise exception 'aps_restart_stability_attempt' using errcode='22023';
  end if;
  scope:=private.aps_restart_stability_scope(p_factory,attempt.run_id);
  scope_token:=scope->>'scopeKey';
  if scope is null or (scope->>'setupRevision')::bigint is distinct from p_setup_revision then
    raise exception 'aps_restart_stability_setup' using errcode='22023';
  end if;
  select * into criterion from private.aps_restart_stability_criteria c
    where (c.factory_id,c.line_id,c.scope_key)=(p_factory,attempt.line_id,scope_token) order by revision desc limit 1;
  if criterion.revision is distinct from p_criterion_revision then
    raise exception 'aps_restart_stability_stale' using errcode='40001';
  end if;
  if criterion.effective_at>p_window_start or extract(epoch from p_window_end-p_window_start)<criterion.sustain_seconds then
    raise exception 'aps_restart_stability_window' using errcode='22023';
  end if;
  select * into previous from private.aps_restart_stability_reviews where (factory_id,attempt_id)=(p_factory,p_attempt)
    order by revision desc limit 1;
  if coalesce(previous.revision,0)<>p_expected then raise exception 'aps_restart_stability_stale' using errcode='40001'; end if;
  if exists(select from private.aps_restart_stability_reviews other
    where other.factory_id=p_factory and lower(other.observation_ref)=lower(trim(p_observation_ref)) and other.attempt_id<>p_attempt) then
    raise exception 'aps_restart_stability_observation_used' using errcode='23505';
  end if;
  insert into private.aps_restart_stability_reviews(factory_id,attempt_id,revision,attempt_revision,
    line_id,scope_key,criterion_revision,setup_snapshot,window_start,window_end,observation_ref,actor_id,request_id,intent)
  values(p_factory,p_attempt,p_expected+1,p_attempt_revision,attempt.line_id,scope_token,criterion.revision,
    scope,p_window_start,p_window_end,trim(p_observation_ref),actor,p_request,intent);
  return jsonb_build_object('attempt',p_attempt,'revision',(p_expected+1)::text);
end
$$;

create function public.aps_restart_stability_read(p_factory uuid,p_attempt uuid,p_revision bigint default null)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  baseline jsonb;
  scope jsonb;
  review private.aps_restart_stability_reviews%rowtype;
  criterion private.aps_restart_stability_criteria%rowtype;
  current_revision bigint;
  current_sources boolean;
  run_end timestamptz;
  pilot uuid;
begin
  -- The installed reader enforces actor and factory permissions.
  baseline:=public.aps_restart_pilot_read(p_factory,p_attempt);
  select * into review from private.aps_restart_stability_reviews where (factory_id,attempt_id)=(p_factory,p_attempt)
    and (p_revision is null or revision=p_revision) order by revision desc limit 1;
  if not found then
    if p_revision is not null then raise exception 'aps_restart_stability_missing' using errcode='P0002'; end if;
    return jsonb_build_object('state','unknown','stableAt',null,'eligible',false);
  end if;
  select * into criterion from private.aps_restart_stability_criteria c
    where (c.factory_id,c.line_id,c.scope_key,c.revision)=(p_factory,review.line_id,review.scope_key,review.criterion_revision);
  select max(c.revision) into current_revision from private.aps_restart_stability_criteria c
    where (c.factory_id,c.line_id,c.scope_key)=(p_factory,review.line_id,review.scope_key);
  scope:=private.aps_restart_stability_scope(p_factory,(review.setup_snapshot->>'run')::uuid);
  select ended_at into run_end from private.production_execution_runs
    where (factory_id,id)=(p_factory,(review.setup_snapshot->>'run')::uuid);
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  current_sources:=review.attempt_revision=(baseline->>'revision')::bigint
    and baseline->>'state'='open' and (baseline->>'sourcesCurrent')::boolean
    and scope is not distinct from review.setup_snapshot and current_revision=review.criterion_revision
    and review.line_id is not distinct from pilot and review.window_end<coalesce(run_end,'infinity')
    and not exists(select from private.aps_restart_stability_reviews newer
      where (newer.factory_id,newer.attempt_id)=(p_factory,p_attempt) and newer.revision>review.revision);
  return jsonb_build_object('state',case when current_sources then 'confirmed' else 'historical' end,
    'revision',review.revision::text,'attemptRevision',review.attempt_revision::text,
    'stableAt',case when current_sources then review.window_end end,'recordedStableAt',review.window_end,
    'windowStart',review.window_start,'observedSeconds',extract(epoch from review.window_end-review.window_start)::text,
    'elapsedToStableSeconds',case when current_sources then
      extract(epoch from review.window_end-(baseline->>'initiatedAt')::timestamptz)::text end,
    'siteEvidence',baseline->>'siteEvidence','eligible',false,'criterionRevision',criterion.revision::text,
    'procedureRef',criterion.procedure_ref,'requiredChecks',criterion.required_checks,'sustainSeconds',criterion.sustain_seconds::text,
    'setup',review.setup_snapshot,'observationRef',review.observation_ref,'sourceKind','manually_verified',
    'reviewedBy',review.actor_id,'recordedAt',review.recorded_at);
end
$$;

revoke all on function public.aps_restart_approve_stability_criterion(uuid,uuid,bigint,bigint,uuid,text,text,numeric),
  public.aps_restart_confirm_stability(uuid,uuid,bigint,bigint,bigint,bigint,uuid,timestamptz,timestamptz,text),
  public.aps_restart_stability_read(uuid,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_approve_stability_criterion(uuid,uuid,bigint,bigint,uuid,text,text,numeric),
  public.aps_restart_confirm_stability(uuid,uuid,bigint,bigint,bigint,bigint,uuid,timestamptz,timestamptz,text),
  public.aps_restart_stability_read(uuid,uuid,bigint) to authenticated;

commit;
