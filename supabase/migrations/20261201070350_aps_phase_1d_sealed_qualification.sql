begin;

-- Independent governance for restart metrics. No numeric policy or evidence is seeded.
create table private.aps_restart_qualification_policy (
  factory_id uuid not null,
  line_id uuid not null,
  metric text not null check(metric in ('elapsed_to_stability','line_blocked','scrap')),
  version bigint not null check(version>0),
  parameters jsonb not null,
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  approved_at timestamptz not null,
  primary key(factory_id,line_id,metric,version),
  foreign key(factory_id,line_id) references public.production_lines(factory_id,id),
  unique(factory_id,request_id)
);
create table private.aps_restart_qualification_protocol (
  factory_id uuid not null,
  id uuid not null,
  line_id uuid not null,
  scope_key text not null,
  stop_band text not null,
  metric text not null,
  policy_version bigint not null,
  run_id uuid not null,
  anchor_attempt uuid not null,
  stop_seconds numeric not null,
  baseline jsonb not null,
  training jsonb not null,
  train_through timestamptz not null,
  validate_through timestamptz not null check(validate_through>train_through),
  reason text not null,
  actor_id uuid not null references auth.users(id),
  primary key(factory_id,id),
  foreign key(factory_id,line_id,metric,policy_version)
    references private.aps_restart_qualification_policy(factory_id,line_id,metric,version)
);
create index aps_restart_qual_scope on private.aps_restart_qualification_protocol
  (factory_id,line_id,scope_key,stop_band,metric,train_through desc);
create table private.aps_restart_qualification_snapshot (
  factory_id uuid not null,
  protocol_id uuid not null,
  observations jsonb not null,
  review jsonb not null,
  request_id uuid not null,
  actor_id uuid not null references auth.users(id),
  sealed_at timestamptz not null,
  primary key(factory_id,protocol_id),
  unique(factory_id,request_id),
  foreign key(factory_id,protocol_id) references private.aps_restart_qualification_protocol(factory_id,id)
);
alter table private.aps_restart_qualification_policy enable row level security;
alter table private.aps_restart_qualification_protocol enable row level security;
alter table private.aps_restart_qualification_snapshot enable row level security;
revoke all on private.aps_restart_qualification_policy,private.aps_restart_qualification_protocol,
  private.aps_restart_qualification_snapshot from public,anon,authenticated,service_role;

create function private.aps_restart_qual_authorize(f uuid,m text,write_access boolean) returns void
language plpgsql stable set search_path='' as $$
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(f,'orders','view');
  perform private.require_permission(f,'downtime','view');
  perform private.require_permission(f,'lean','view');
  if m='scrap' then perform private.require_permission(f,'quality','view'); end if;
  if write_access then
    perform private.require_permission(f,'lean_standards','edit');
    perform private.require_permission(f,'lean','approve');
  end if;
end
$$;

create function public.aps_restart_qualification_policy_save(f uuid,l uuid,m text,expected bigint,req uuid,settings jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
  prior private.aps_restart_qualification_policy%rowtype;
  head bigint;
  j record;
begin
  perform private.aps_restart_qual_authorize(f,m,true);
  perform private.require_permission(f,'factory','edit');
  perform 1 from public.factories where id=f for update;
  perform private.aps_restart_qual_authorize(f,m,true);
  perform private.require_permission(f,'factory','edit');
  if l is null or m is null or m not in ('elapsed_to_stability','line_blocked','scrap')
    or expected is null or expected<0 or expected=9223372036854775807 or req is null
    or jsonb_typeof(settings) is distinct from 'object'
    or not settings ?& array['confidence','min_training','min_holdout','absolute_error','maximum_mae','maximum_absolute_bias',
      'minimum_coverage','coverage_risk','evidence_days','validation_recency_days','review_days','reason']
    or exists(select from jsonb_each(settings) p where
      case when p.key='reason' then jsonb_typeof(p.value)<>'string'
        when p.key in ('confidence','min_training','min_holdout','absolute_error','maximum_mae','maximum_absolute_bias',
          'minimum_coverage','coverage_risk','evidence_days','validation_recency_days','review_days')
        then jsonb_typeof(p.value)<>'number' else true end)
    or length(trim(settings->>'reason')) not between 3 and 2000 then
    raise exception 'aps_restart_qualification_policy_invalid' using errcode='22023';
  end if;
  if exists(select from jsonb_each_text(settings) v where
      case when key in ('confidence','minimum_coverage','coverage_risk') then value::numeric<=0 or value::numeric>=1
        when key in ('min_training','min_holdout','evidence_days','validation_recency_days','review_days')
          then value!~'^\d+$' or value::numeric not between
            (case when key='min_training' then 2 else 1 end)
            and (case when key in ('min_training','min_holdout') then 500 else 3650 end)
        when key='absolute_error' then value::numeric<=0 or value::numeric>1e12
        when key in ('maximum_mae','maximum_absolute_bias') then value::numeric<0 or value::numeric>1e12
        else false end)
    or (settings->>'min_training')::numeric+(settings->>'min_holdout')::numeric>500
    or (settings->>'validation_recency_days')::numeric>(settings->>'evidence_days')::numeric then
    raise exception 'aps_restart_qualification_policy_invalid' using errcode='22023';
  end if;
  select * into prior from private.aps_restart_qualification_policy where (factory_id,request_id)=(f,req);
  if found then
    if (prior.line_id,prior.metric,prior.version,prior.parameters,prior.actor_id)
      is distinct from (l,m,expected+1,settings,auth.uid()) then
      raise exception 'aps_restart_policy_replay' using errcode='40001';
    end if;
    return prior.version::text;
  end if;
  if not exists(select from public.production_lines where (factory_id,id)=(f,l) and not archived)
    or l is distinct from (select line_id from private.aps_changeover_settings
      where factory_id=f order by revision desc limit 1) then raise exception 'aps_restart_pilot_required' using errcode='22023'; end if;
  select coalesce(max(version),0) into head from private.aps_restart_qualification_policy
    where (factory_id,line_id,metric)=(f,l,m);
  if head<>expected then raise exception 'aps_restart_policy_stale' using errcode='40001'; end if;
  insert into private.aps_restart_qualification_policy values(f,l,m,head+1,settings,auth.uid(),req,clock_timestamp());
  for j in select scope_key,stop_band from private.aps_restart_learning_jobs
    where (factory_id,line_id,metric)=(f,l,m) order by scope_key,stop_band
  loop
    perform private.aps_restart_learning_enqueue(f,l,j.scope_key,j.stop_band,m);
  end loop;
  return (head+1)::text;
end
$$;

create function private.aps_restart_qual_baseline(f uuid,r uuid,m text,stopped numeric,b text) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  standard jsonb:=public.aps_restart_resolve_context_rule(f,r,'warm',stopped,null,null);
  metric_value text;
begin
  if coalesce(standard->>'stopBand','') is distinct from b then return null; end if;
  if standard->>'state'='approved' then
    metric_value:=standard->>case m when 'elapsed_to_stability' then 'elapsedToStabilitySeconds'
      when 'line_blocked' then 'blockedSeconds' else 'scrapKg' end;
    if metric_value is not null then return jsonb_build_object('value',metric_value,'rule',standard->>'rule',
      'revision',standard->>'revision','effectiveAt',standard->>'effectiveAt'); end if;
  elsif standard->>'state'='warmDefaults' then
    standard:=standard->case m when 'elapsed_to_stability' then 'elapsed' when 'line_blocked' then 'blocked' else 'scrap' end;
    if standard->>'state'='approved' and standard->>'value' is not null then return jsonb_build_object(
      'value',standard->>'value','revision',standard->>'revision','effectiveAt',standard->>'effectiveAt'); end if;
  end if;
  return null;
end
$$;

-- Exact source rows are captured only inside bounded prospective windows.
create function private.aps_restart_qual_cohort(f uuid,l uuid,s text,b text,m text,after_time timestamptz,through_time timestamptz)
returns jsonb language sql stable set search_path='' as $$
  with bounded as materialized (
    select r.attempt_id from private.aps_restart_learning_reviews r
    join private.aps_restart_attempt_revisions a
      on (a.factory_id,a.attempt_id,a.revision)=(r.factory_id,r.attempt_id,r.attempt_revision)
    where (r.factory_id,a.line_id,r.scope_key,r.metric)=(f,l,s,m)
      and coalesce(r.projection->>'stopBand','')=b and r.projection->>'site_evidence'='operational'
      and r.recorded_at<=through_time and a.initiated_at>after_time and a.initiated_at<=through_time
      and not exists(select from private.aps_restart_learning_reviews newer
        where (newer.factory_id,newer.attempt_id,newer.metric)=(r.factory_id,r.attempt_id,r.metric) and newer.revision>r.revision)
    order by r.recorded_at,r.attempt_id limit 501
  ), verified as materialized (
    select public.aps_restart_learning_evidence_read(f,attempt_id,m) as sample
      from bounded where (select count(*) from bounded)<=500
  )
  select case when (select count(*) from bounded)<=500 then coalesce(jsonb_agg(
    sample||jsonb_build_object('block',sample->>'group') order by sample->>'observed_at',sample->>'id')
    filter(where sample->>'eligible'='true' and sample->>'current'='true' and sample->>'group' is not null),'[]'::jsonb) end
  from verified
$$;

create function private.aps_restart_qual_current(f uuid,m text,observations jsonb) returns boolean
language sql stable set search_path='' as $$
  select not exists(select from jsonb_array_elements(observations) original
    where original-'block' is distinct from public.aps_restart_learning_evidence_read(f,(original->>'id')::uuid,m))
$$;

create function public.aps_restart_qualification_freeze(f uuid,attempt uuid,m text,policy bigint,req uuid,
  validate_until timestamptz,note text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  prior private.aps_restart_qualification_protocol%rowtype;
  cfg private.aps_restart_qualification_policy%rowtype;
  source private.aps_restart_attempt_revisions%rowtype;
  review jsonb;
  baseline jsonb;
  samples jsonb;
  stop_seconds numeric;
  band text;
  t timestamptz:=clock_timestamp();
begin
  perform private.aps_restart_qual_authorize(f,m,true);
  perform 1 from public.factories where id=f for update;
  perform private.aps_restart_qual_authorize(f,m,true);
  if req is null or attempt is null or m is null or m not in ('elapsed_to_stability','line_blocked','scrap')
    or policy is null or policy<1 or validate_until is null or not isfinite(validate_until)
    or length(trim(coalesce(note,''))) not between 3 and 2000 then
    raise exception 'aps_restart_protocol_invalid' using errcode='22023';
  end if;
  select * into prior from private.aps_restart_qualification_protocol where (factory_id,id)=(f,req);
  if found then
    if (prior.anchor_attempt,prior.metric,prior.policy_version,prior.validate_through,prior.reason,prior.actor_id)
      is distinct from (attempt,m,policy,validate_until,trim(note),auth.uid()) then
      raise exception 'aps_restart_qualification_replay' using errcode='40001';
    end if;
    return jsonb_build_object('state','frozen','protocol',req);
  end if;
  t:=clock_timestamp();
  if validate_until<=t then raise exception 'aps_restart_validation_must_be_prospective' using errcode='22023'; end if;
  select * into source from private.aps_restart_attempt_revisions where (factory_id,attempt_id)=(f,attempt)
    order by revision desc limit 1;
  select * into cfg from private.aps_restart_qualification_policy where (factory_id,line_id,metric)=(f,source.line_id,m)
    order by version desc limit 1;
  if cfg.version is null then return jsonb_build_object('state','learning','reason','policyRequired'); end if;
  if cfg.version<>policy then raise exception 'aps_restart_policy_stale' using errcode='40001'; end if;
  if validate_until>t+make_interval(days=>(cfg.parameters->>'evidence_days')::integer) then
    raise exception 'aps_restart_validation_window' using errcode='22023'; end if;
  review:=public.aps_restart_learning_evidence_read(f,attempt,m);
  if review->>'eligible' is distinct from 'true' or review->>'site_evidence' is distinct from 'operational' then
    return jsonb_build_object('state','learning','reason','eligibleOperationalEvidenceRequired');
  end if;
  stop_seconds:=(review#>>'{recordedEvidence,stopDurationSeconds}')::numeric;
  band:=coalesce(review#>>'{recordedEvidence,stopBand}','');
  baseline:=private.aps_restart_qual_baseline(f,source.run_id,m,stop_seconds,band);
  if baseline is null then return jsonb_build_object('state','learning','reason','comparableBaselineRequired'); end if;
  if exists(select from private.aps_restart_qualification_protocol p
    where (p.factory_id,p.line_id,p.scope_key,p.stop_band,p.metric)=(f,source.line_id,review->>'scope',band,m)
      and p.validate_through>t) then raise exception 'aps_restart_holdout_already_reserved' using errcode='40001'; end if;
  samples:=private.aps_restart_qual_cohort(f,source.line_id,review->>'scope',band,m,
    validate_until-make_interval(days=>(cfg.parameters->>'evidence_days')::integer),t);
  if samples is null or jsonb_array_length(samples)<(cfg.parameters->>'min_training')::integer
    or jsonb_array_length(samples)<>(select count(distinct sample->>'block') from jsonb_array_elements(samples) sample) then
    return jsonb_build_object('state','learning','reason','inadequateIndependentTraining');
  end if;
  insert into private.aps_restart_qualification_protocol values(f,req,source.line_id,review->>'scope',band,m,
    policy,source.run_id,attempt,stop_seconds,baseline,samples,t,validate_until,trim(note),auth.uid());
  return jsonb_build_object('state','frozen','protocol',req);
end
$$;

create function public.aps_restart_qualification_seal(f uuid,p uuid,req uuid,attestation jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  protocol private.aps_restart_qualification_protocol%rowtype;
  prior private.aps_restart_qualification_snapshot%rowtype;
  cfg private.aps_restart_qualification_policy%rowtype;
  holdout jsonb;
  t timestamptz;
begin
  perform private.aps_restart_qual_authorize(f,null,true);
  perform 1 from public.factories where id=f for update;
  select * into protocol from private.aps_restart_qualification_protocol where (factory_id,id)=(f,p);
  if not found then raise exception 'aps_restart_protocol_missing' using errcode='P0002'; end if;
  perform private.aps_restart_qual_authorize(f,protocol.metric,true);
  if req is null or jsonb_typeof(attestation) is distinct from 'object'
    or not attestation @> '{"assumptions_verified":true,"precision_verified":true,"holdout_trials_independent":true,"baseline_comparable":true}'
    or jsonb_typeof(attestation->'reason') is distinct from 'string'
    or length(trim(attestation->>'reason')) not between 3 and 2000
    or exists(select from jsonb_object_keys(attestation) k where k not in
      ('assumptions_verified','precision_verified','holdout_trials_independent','baseline_comparable','reason')) then
    raise exception 'aps_restart_qualification_review_invalid' using errcode='22023';
  end if;
  select * into prior from private.aps_restart_qualification_snapshot where factory_id=f and (protocol_id=p or request_id=req)
    order by (request_id=req) desc limit 1;
  if found then
    if (prior.protocol_id,prior.request_id,prior.review,prior.actor_id) is distinct from (p,req,attestation,auth.uid()) then
      raise exception 'aps_restart_qualification_sealed' using errcode='40001';
    end if;
    return jsonb_build_object('state','sealed','protocol',p);
  end if;
  select * into cfg from private.aps_restart_qualification_policy
    where (factory_id,line_id,metric)=(f,protocol.line_id,protocol.metric) order by version desc limit 1;
  if cfg.version is distinct from protocol.policy_version then raise exception 'aps_restart_policy_stale' using errcode='40001'; end if;
  t:=clock_timestamp();
  if t<protocol.validate_through then raise exception 'aps_restart_holdout_incomplete' using errcode='22023'; end if;
  if protocol.baseline is distinct from private.aps_restart_qual_baseline(f,protocol.run_id,protocol.metric,protocol.stop_seconds,protocol.stop_band)
    or not private.aps_restart_qual_current(f,protocol.metric,protocol.training) then
    raise exception 'aps_restart_qualification_sources_changed' using errcode='40001';
  end if;
  holdout:=private.aps_restart_qual_cohort(f,protocol.line_id,protocol.scope_key,protocol.stop_band,protocol.metric,
    protocol.train_through,protocol.validate_through);
  if holdout is null or jsonb_array_length(holdout)+jsonb_array_length(protocol.training)>500
    or jsonb_array_length(holdout)<(cfg.parameters->>'min_holdout')::integer
    or jsonb_array_length(holdout)<>(select count(distinct sample->>'block') from jsonb_array_elements(holdout) sample)
    or exists(select from jsonb_array_elements(holdout) a join jsonb_array_elements(protocol.training) b
      on a->>'block'=b->>'block')
    or (select max((sample->>'observed_at')::timestamptz) from jsonb_array_elements(holdout) sample)
      <t-make_interval(days=>(cfg.parameters->>'validation_recency_days')::integer)
    or exists(select from jsonb_array_elements(protocol.training) sample where
      (sample->>'observed_at')::timestamptz<=protocol.validate_through-make_interval(days=>(cfg.parameters->>'evidence_days')::integer)) then
    return jsonb_build_object('state','learning','reason','inadequateIndependentHoldout');
  end if;
  insert into private.aps_restart_qualification_snapshot values(f,p,protocol.training||holdout,attestation,req,auth.uid(),t);
  perform private.aps_restart_learning_enqueue(f,protocol.line_id,protocol.scope_key,protocol.stop_band,protocol.metric);
  return jsonb_build_object('state','sealed','protocol',p);
end
$$;

create function public.aps_restart_qualification_read(f uuid,p uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  protocol private.aps_restart_qualification_protocol%rowtype;
  snapshot private.aps_restart_qualification_snapshot%rowtype;
  cfg private.aps_restart_qualification_policy%rowtype;
  status text;
begin
  perform private.aps_restart_qual_authorize(f,null,false);
  select * into protocol from private.aps_restart_qualification_protocol where (factory_id,id)=(f,p);
  if not found then return jsonb_build_object('state','unknown'); end if;
  perform private.aps_restart_qual_authorize(f,protocol.metric,false);
  select * into cfg from private.aps_restart_qualification_policy
    where (factory_id,line_id,metric,version)=(f,protocol.line_id,protocol.metric,protocol.policy_version);
  select * into snapshot from private.aps_restart_qualification_snapshot where (factory_id,protocol_id)=(f,p);
  status:=case when cfg.version is distinct from (select max(version) from private.aps_restart_qualification_policy
    where (factory_id,line_id,metric)=(f,protocol.line_id,protocol.metric)) then 'policySuperseded'
    when protocol.baseline is distinct from private.aps_restart_qual_baseline(f,protocol.run_id,protocol.metric,protocol.stop_seconds,protocol.stop_band)
      or not private.aps_restart_qual_current(f,protocol.metric,coalesce(snapshot.observations,protocol.training)) then 'reassessment'
    when snapshot.protocol_id is null then 'frozen'
    when snapshot.sealed_at+make_interval(days=>(cfg.parameters->>'review_days')::integer)<=statement_timestamp()
      or (select max((point->>'observed_at')::timestamptz) from jsonb_array_elements(snapshot.observations) point)
        <statement_timestamp()-make_interval(days=>(cfg.parameters->>'validation_recency_days')::integer) then 'reviewDue'
    else 'current' end;
  return jsonb_build_object('state',status,'protocol',jsonb_build_object('revision',p,'metric',protocol.metric,
    'model_version','FL-MM-APS1D-06@0.1','policy_version',protocol.policy_version::text,'baseline',protocol.baseline->>'value',
    'baseline_reference',protocol.baseline,'frozen_at',protocol.train_through,'train_through',protocol.train_through,
    'validate_through',protocol.validate_through,'review_days',(cfg.parameters->>'review_days')::integer),
    'policy',cfg.parameters||jsonb_build_object('metric',protocol.metric,'version',cfg.version::text,'epoch',protocol.scope_key,
      'maximum_baseline_deterioration','0'),
    'snapshot',case when snapshot.protocol_id is not null then jsonb_build_object('metric',protocol.metric,'revision',p,
      'observations',snapshot.observations,'review',snapshot.review,'sealed_at',snapshot.sealed_at) end);
end
$$;

create function public.aps_restart_read_qualified_learning_job(p_lease uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  job private.aps_restart_learning_jobs%rowtype;
  protocol private.aps_restart_qualification_protocol%rowtype;
  base jsonb:=public.aps_restart_read_learning_job(p_lease);
  previous text:=current_setting('request.jwt.claim.sub',true);
  qualification jsonb;
begin
  if base->>'state' is distinct from 'ready' then return base; end if;
  select * into job from private.aps_restart_learning_jobs where lease=p_lease;
  select p.* into protocol from private.aps_restart_qualification_protocol p
    where (p.factory_id,p.line_id,p.scope_key,p.stop_band,p.metric)
      =(job.factory_id,job.line_id,job.scope_key,job.stop_band,job.metric)
    order by p.train_through desc limit 1;
  if not found then return base; end if;
  perform set_config('request.jwt.claim.sub',protocol.actor_id::text,true);
  begin
    qualification:=public.aps_restart_qualification_read(protocol.factory_id,protocol.id);
  exception when insufficient_privilege then
    qualification:=jsonb_build_object('state','permissionChanged');
  end;
  perform set_config('request.jwt.claim.sub',coalesce(previous,''),true);
  return base||jsonb_build_object('qualification',qualification);
end
$$;

revoke all on function private.aps_restart_qual_authorize(uuid,text,boolean),
  private.aps_restart_qual_baseline(uuid,uuid,text,numeric,text),
  private.aps_restart_qual_cohort(uuid,uuid,text,text,text,timestamptz,timestamptz),
  private.aps_restart_qual_current(uuid,text,jsonb),
  public.aps_restart_qualification_policy_save(uuid,uuid,text,bigint,uuid,jsonb),
  public.aps_restart_qualification_freeze(uuid,uuid,text,bigint,uuid,timestamptz,text),
  public.aps_restart_qualification_seal(uuid,uuid,uuid,jsonb),
  public.aps_restart_qualification_read(uuid,uuid),public.aps_restart_read_qualified_learning_job(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_qualification_policy_save(uuid,uuid,text,bigint,uuid,jsonb),
  public.aps_restart_qualification_freeze(uuid,uuid,text,bigint,uuid,timestamptz,text),
  public.aps_restart_qualification_seal(uuid,uuid,uuid,jsonb),
  public.aps_restart_qualification_read(uuid,uuid) to authenticated;
grant execute on function public.aps_restart_read_qualified_learning_job(uuid) to service_role;

commit;
