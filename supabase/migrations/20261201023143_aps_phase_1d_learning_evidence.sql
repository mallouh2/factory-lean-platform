begin;

-- Material for the existing statistical engine. Separate metrics, immutable
-- source versions, no policies, seeds, estimates, schedules, or activation.
create table private.aps_restart_learning_reviews (
  factory_id uuid not null,
  attempt_id uuid not null,
  attempt_revision bigint not null,
  metric text not null check(metric in ('elapsed_to_stability','line_blocked','scrap')),
  revision bigint not null check(revision>0),
  scope_key text not null,
  setup_revision bigint not null,
  thermal_reference text not null check(length(thermal_reference) between 3 and 500),
  complete boolean not null,
  posting_ids uuid[] not null,
  instrument_precision numeric not null check(instrument_precision>0 and instrument_precision<'Infinity'::numeric),
  projection jsonb not null,
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  intent jsonb not null,
  reason text not null check(length(reason) between 3 and 2000),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(factory_id,attempt_id,metric,revision),
  foreign key(factory_id,attempt_id,attempt_revision)
    references private.aps_restart_attempt_revisions(factory_id,attempt_id,revision),
  unique(factory_id,request_id)
);
create index aps_restart_learning_scope on private.aps_restart_learning_reviews(factory_id,scope_key,metric,attempt_id,revision desc);
alter table private.aps_restart_learning_reviews enable row level security;
revoke all on private.aps_restart_learning_reviews from public,anon,authenticated,service_role;

create function private.aps_restart_learning_projection(f uuid,a uuid,m text,postings uuid[],coverage boolean,resolution numeric)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
declare
  attempt jsonb;
  stability jsonb;
  context_rule jsonb;
  projection jsonb;
  posting uuid;
  posting_view jsonb;
  claims jsonb;
  snapshot jsonb:='[]';
  measure numeric;
  precision numeric:=resolution;
  mass numeric;
  mass_resolution numeric;
  measured_count integer;
  onset timestamptz;
  stopped_until timestamptz;
  confirmed timestamptz;
  first_output timestamptz;
  state text:='unknown';
begin
  attempt:=public.aps_restart_pilot_read(f,a);
  onset:=(attempt->>'initiatedAt')::timestamptz;
  projection:=jsonb_build_object('attemptRevision',attempt->>'revision','site_evidence',attempt->>'siteEvidence',
    'group',attempt#>>'{source,stop}','observed_at',attempt->>'initiatedAt','attempt',a,
    'unit',case when m='scrap' then 'kg' else 's' end,
    'stopDurationSeconds',extract(epoch from onset-(attempt#>>'{source,ceasedAt}')::timestamptz)::text);
  if attempt->>'state'='aborted' then return projection||jsonb_build_object('state','aborted'); end if;
  if (attempt->>'sourcesCurrent')::boolean is not true then return projection||jsonb_build_object('state','sourceChanged'); end if;
  if not coverage then return projection||jsonb_build_object('state','incomplete'); end if;
  context_rule:=public.aps_restart_resolve_context_rule(f,(attempt#>>'{source,run}')::uuid,'warm',
    (projection->>'stopDurationSeconds')::numeric,null,null);
  if context_rule->>'state'='unknown' or context_rule->>'reason' in ('ruleConflict','contradictoryLegacyPair') then
    return projection||jsonb_build_object('state','contextUnavailable');
  end if;
  projection:=projection||jsonb_build_object('stopBand',context_rule->>'stopBand','contextRule',context_rule->>'rule');
  stability:=public.aps_restart_stability_read(f,a);
  confirmed:=(stability->>'stableAt')::timestamptz;
  projection:=projection||jsonb_build_object('observationWindowStart',stability->>'windowStart',
    'stabilityConfirmedAt',confirmed);
  if m='elapsed_to_stability' or m='line_blocked' then
    if confirmed is null then return projection||jsonb_build_object('state','stabilityUnavailable'); end if;
    precision:=greatest(resolution,(attempt->>'precisionSeconds')::numeric);
    if m='elapsed_to_stability' then
      measure:=extract(epoch from confirmed-onset);
    else
      -- Initial pilot supports a single reviewed, unbuffered stop spanning
      -- restart onset. The reviewer attests that it accounts for all blocking.
      -- A first output during alleged total blockage contradicts this claim.
      first_output:=(attempt->>'firstOutputAt')::timestamptz;
      stopped_until:=(attempt#>>'{source,stopEndedAt}')::timestamptz;
      if first_output is null then return projection||jsonb_build_object('state','firstOutputUnavailable'); end if;
      if stopped_until>first_output or stopped_until>confirmed then
        return projection||jsonb_build_object('state','contradictoryBlockingEvidence');
      end if;
      measure:=extract(epoch from greatest(stopped_until,onset)-onset);
    end if;
    snapshot:=jsonb_build_array(attempt->'source',stability->'setup',stability->>'revision',stability->>'criterionRevision',
      stability->>'stableAt',attempt->>'firstOutputAt');
    state:='measured';
  elsif cardinality(postings)>0 then
    measure:=0;
    mass_resolution:=0;
    foreach posting in array postings loop
      posting_view:=public.aps_scrap_posting_read(f,posting);
      if posting_view->>'state' is distinct from 'reviewed' then return projection||jsonb_build_object('state','postingRequiresReview'); end if;
      select jsonb_agg(jsonb_build_array(p.measurement_ref,p.revision,p.kg::text,p.resolution::text,p.entry_basis)
          order by p.measurement_ref),coalesce(sum(p.kg),0),count(p.kg),
          sum(p.resolution) filter(where p.kg is not null)
        into claims,mass,measured_count,precision
        from private.aps_scrap_current_portions(f,posting) p
        where (p.restart_attempt,p.restart_revision)=(a,(attempt->>'revision')::bigint) and p.category='restart';
      if measured_count=0 or exists(select from private.aps_scrap_current_portions(f,posting) p
        where (p.restart_attempt,p.restart_revision)=(a,(attempt->>'revision')::bigint) and p.kg is null) then
        return projection||jsonb_build_object('state','portionUnknown');
      end if;
      measure:=measure+mass;
      mass_resolution:=mass_resolution+precision;
      snapshot:=snapshot||jsonb_build_array(jsonb_build_array(posting,claims));
    end loop;
    precision:=greatest(resolution,mass_resolution);
    state:='measured';
    snapshot:=snapshot||jsonb_build_array(jsonb_build_object('completionRevision',stability->>'revision','stableAt',confirmed));
  end if;
  return projection||jsonb_build_object('state',state,'value',measure::text,'precision',precision::text,'sources',snapshot,
    'source_kind',case when m='scrap' then 'measured' else 'derived' end,
    'descriptiveEligible',state='measured' and confirmed is not null and attempt->>'siteEvidence'='operational');
end
$$;
revoke all on function private.aps_restart_learning_projection(uuid,uuid,text,uuid[],boolean,numeric)
  from public,anon,authenticated,service_role;

create function public.aps_restart_review_learning_evidence(p_factory uuid,p_attempt uuid,p_attempt_revision bigint,
  p_setup_revision bigint,p_metric text,p_expected bigint,p_request uuid,p_warm_reference text,p_complete boolean,
  p_postings uuid[],p_precision numeric,p_reason text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  previous private.aps_restart_learning_reviews%rowtype;
  attempt private.aps_restart_attempt_revisions%rowtype;
  scope jsonb;
  projection jsonb;
  request_intent jsonb;
  postings uuid[];
  entry_id uuid;
  pilot uuid;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  if p_metric='scrap' then perform private.require_permission(p_factory,'quality','view'); end if;
  if p_metric='line_blocked' then perform private.require_permission(p_factory,'downtime','approve'); end if;
  perform 1 from public.factories where id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','approve');
  perform private.require_permission(p_factory,'lean_standards','edit');
  if p_metric='line_blocked' then perform private.require_permission(p_factory,'downtime','approve'); end if;
  if p_attempt is null or p_attempt_revision is null or p_attempt_revision<=0 or p_setup_revision is null or p_setup_revision<=0
    or p_metric is null or p_metric not in ('elapsed_to_stability','line_blocked','scrap')
    or p_expected is null or p_expected<0 or p_expected=9223372036854775807 or p_request is null or p_complete is null
    or p_postings is null or cardinality(p_postings)>50 or array_position(p_postings,null) is not null
    or (p_metric<>'scrap' and cardinality(p_postings)>0) or p_precision is null or p_precision<=0 or p_precision>='Infinity'::numeric
    or length(trim(coalesce(p_warm_reference,''))) not between 3 and 500
    or length(trim(coalesce(p_reason,''))) not between 3 and 2000 then
    raise exception 'aps_restart_learning_input' using errcode='22023';
  end if;
  select coalesce(array_agg(distinct x.id order by x.id),'{}'::uuid[]) into postings from unnest(p_postings) x(id);
  if cardinality(postings)<>cardinality(p_postings) then raise exception 'aps_restart_learning_duplicate_posting' using errcode='22023'; end if;
  request_intent:=jsonb_build_array(p_attempt,p_attempt_revision,p_setup_revision,p_metric,p_expected,trim(p_warm_reference),
    p_complete,postings,p_precision,trim(p_reason));
  select * into previous from private.aps_restart_learning_reviews where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (previous.actor_id,previous.intent) is distinct from (actor,request_intent) then
      raise exception 'aps_restart_learning_replay' using errcode='40001';
    end if;
    return jsonb_build_object('revision',previous.revision::text,'state',previous.projection->>'state');
  end if;
  select * into attempt from private.aps_restart_attempt_revisions where (factory_id,attempt_id)=(p_factory,p_attempt)
    order by revision desc limit 1;
  if attempt.revision is distinct from p_attempt_revision then raise exception 'aps_restart_learning_stale' using errcode='40001'; end if;
  scope:=private.aps_restart_stability_scope(p_factory,attempt.run_id);
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if scope is null or attempt.line_id is distinct from pilot or (scope->>'setupRevision')::bigint is distinct from p_setup_revision then
    raise exception 'aps_restart_learning_setup' using errcode='22023';
  end if;
  select * into previous from private.aps_restart_learning_reviews where (factory_id,attempt_id,metric)=(p_factory,p_attempt,p_metric)
    order by revision desc limit 1;
  if coalesce(previous.revision,0)<>p_expected then raise exception 'aps_restart_learning_stale' using errcode='40001'; end if;
  foreach entry_id in array postings loop
    perform 1 from public.production_entries e where (e.factory_id,e.id)=(p_factory,entry_id) for share;
    if not found then raise exception 'aps_restart_learning_posting' using errcode='22023'; end if;
  end loop;
  projection:=private.aps_restart_learning_projection(p_factory,p_attempt,p_metric,postings,p_complete,p_precision);
  insert into private.aps_restart_learning_reviews(factory_id,attempt_id,attempt_revision,metric,revision,scope_key,
    setup_revision,thermal_reference,complete,posting_ids,instrument_precision,projection,actor_id,request_id,intent,reason)
  values(p_factory,p_attempt,p_attempt_revision,p_metric,p_expected+1,scope->>'scopeKey',p_setup_revision,trim(p_warm_reference),
    p_complete,postings,p_precision,projection,actor,p_request,request_intent,trim(p_reason));
  return jsonb_build_object('revision',(p_expected+1)::text,'state',projection->>'state');
end
$$;

create function public.aps_restart_learning_evidence_read(p_factory uuid,p_attempt uuid,p_metric text,p_revision bigint default null)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  saved private.aps_restart_learning_reviews%rowtype;
  scope jsonb;
  live jsonb;
  is_current boolean;
  pilot uuid;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'downtime','view');
  perform private.require_permission(p_factory,'lean','view');
  if p_metric='scrap' then perform private.require_permission(p_factory,'quality','view'); end if;
  if p_metric is null or p_metric not in ('elapsed_to_stability','line_blocked','scrap') then
    raise exception 'aps_restart_learning_input' using errcode='22023';
  end if;
  select * into saved from private.aps_restart_learning_reviews
    where (factory_id,attempt_id,metric)=(p_factory,p_attempt,p_metric) and (p_revision is null or revision=p_revision)
    order by revision desc limit 1;
  if not found then return jsonb_build_object('state','unknown','value',null,'eligible',false); end if;
  select private.aps_restart_stability_scope(p_factory,r.run_id) into scope from private.aps_restart_attempt_revisions r
    where (r.factory_id,r.attempt_id,r.revision)=(p_factory,p_attempt,saved.attempt_revision);
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  live:=private.aps_restart_learning_projection(p_factory,p_attempt,p_metric,saved.posting_ids,saved.complete,saved.instrument_precision);
  is_current:=coalesce((scope->>'scopeKey',scope->>'setupRevision')=(saved.scope_key,saved.setup_revision::text),false)
    and (scope->>'line')::uuid is not distinct from pilot and live=saved.projection
    and not exists(select from private.aps_restart_learning_reviews newer
      where (newer.factory_id,newer.attempt_id,newer.metric)=(p_factory,p_attempt,p_metric) and newer.revision>saved.revision);
  return jsonb_build_object('id',p_attempt,'metric',p_metric,'revision',saved.revision::text,'scope',saved.scope_key,'thermal','warm',
    'thermalReference',saved.thermal_reference,'value',case when is_current then saved.projection->>'value' end,
    'precision',saved.projection->>'precision','state',case when is_current then live->>'state' else 'reassessment' end,
    'eligible',is_current and coalesce((live->>'descriptiveEligible')::boolean,false),'current',is_current,
    'group',saved.projection->>'group','observed_at',saved.projection->>'observed_at','recorded_at',saved.recorded_at,
    'site_evidence',saved.projection->>'site_evidence','source_kind',saved.projection->>'source_kind',
    'recordedEvidence',saved.projection);
end
$$;

-- Only a trusted advisory reader may supply these normalized manual and
-- adopted learned values. Keep Basic Planning separate from the comparison.
create function private.aps_restart_advice_pair(p_enabled boolean,p_context jsonb,p_manual jsonb,p_learned jsonb,p_basic numeric)
returns jsonb language plpgsql immutable set search_path='' as $$
declare
  metric text;
  input jsonb;
  selected jsonb:='{}';
  problem jsonb;
begin
  if p_enabled is true and p_context->>'scope' is not null and p_context->>'thermal' in ('warm','cold')
    and p_context ? 'stopBand' then
    foreach metric in array array['elapsed_to_stability','line_blocked','scrap'] loop
      if metric='elapsed_to_stability' and p_context->>'thermal'='cold' then continue; end if;
      input:=p_manual->metric;
      if input->'context' is distinct from p_context or input->>'state' is distinct from 'approved' or input->>'value' is null then
        input:=p_learned->metric;
        if input->'context' is distinct from p_context or input->>'state' is distinct from 'active'
          or input->>'evidence' is distinct from 'current' then input:=null; end if;
      end if;
      if input->>'value' ~ '^\d+(\.\d+)?$' then
        selected:=selected||jsonb_build_object(metric,input);
      end if;
    end loop;
    if (selected#>>'{line_blocked,value}')::numeric>(selected#>>'{elapsed_to_stability,value}')::numeric then
      problem:=jsonb_build_object('reason','blockedExceedsElapsed','elapsed',selected->'elapsed_to_stability','blocked',selected->'line_blocked');
      selected:=selected-'elapsed_to_stability'-'line_blocked';
    end if;
  end if;
  return jsonb_build_object('metrics',selected,'conflict',problem,'basicSeconds',
    case when p_basic>=0 and p_basic<'Infinity'::numeric then p_basic::text end,
    'timeSource',case when selected ? 'line_blocked' then 'advisory' else 'basic' end);
end
$$;
revoke all on function private.aps_restart_advice_pair(boolean,jsonb,jsonb,jsonb,numeric) from public,anon,authenticated,service_role;

revoke all on function public.aps_restart_review_learning_evidence(uuid,uuid,bigint,bigint,text,bigint,uuid,text,boolean,uuid[],numeric,text),
  public.aps_restart_learning_evidence_read(uuid,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_review_learning_evidence(uuid,uuid,bigint,bigint,text,bigint,uuid,text,boolean,uuid[],numeric,text),
  public.aps_restart_learning_evidence_read(uuid,uuid,text,bigint) to authenticated;

commit;
