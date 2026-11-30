begin;

-- Frozen protocol and observed cohort only. Neither record publishes an estimate.
create table private.aps_changeover_qualification_protocol (
  factory_id uuid not null,
  context_id uuid not null,
  metric text not null,
  revision bigint not null check (revision > 0),
  policy_version bigint not null,
  model_version text not null,
  train_through timestamptz not null,
  validate_through timestamptz not null,
  review_days integer not null,
  baseline numeric not null check (baseline >= 0 and baseline < 'Infinity'::numeric),
  baseline_reference text not null,
  groups jsonb not null,
  reason text not null,
  frozen_at timestamptz not null,
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  intent jsonb not null,
  primary key (factory_id,context_id,metric,revision),
  unique (factory_id,context_id,metric,policy_version),
  unique (factory_id,request_id),
  foreign key (factory_id,context_id) references private.aps_changeover_context(factory_id,id),
  foreign key (factory_id,metric,policy_version) references private.aps_changeover_policy(factory_id,metric,version),
  check (frozen_at < train_through and train_through < validate_through)
);

create table private.aps_changeover_qualification_snapshot (
  factory_id uuid not null,
  context_id uuid not null,
  metric text not null,
  revision bigint not null,
  observations jsonb not null check (jsonb_typeof(observations)='array'),
  review jsonb not null,
  sealed_at timestamptz not null,
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  primary key (factory_id,context_id,metric,revision),
  unique (factory_id,request_id),
  foreign key (factory_id,context_id,metric,revision)
    references private.aps_changeover_qualification_protocol(factory_id,context_id,metric,revision)
);
alter table private.aps_changeover_qualification_protocol enable row level security;
alter table private.aps_changeover_qualification_snapshot enable row level security;
revoke all on private.aps_changeover_qualification_protocol,private.aps_changeover_qualification_snapshot
  from public,anon,authenticated,service_role;

create or replace function public.aps_changeover_governance_read(p_factory uuid,p_context uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  c private.aps_changeover_context%rowtype;
  policy_heads jsonb;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  select * into c from private.aps_changeover_context where (factory_id,id)=(p_factory,p_context);
  if not found then raise exception 'aps_changeover_context_missing' using errcode='P0002'; end if;
  if private.has_permission(p_factory,'factory','edit') and private.has_permission(p_factory,'lean','approve') then
    select jsonb_build_object('time',coalesce(max(version) filter(where metric='time'),0)::text,
      'scrap',coalesce(max(version) filter(where metric='scrap'),0)::text)
      into policy_heads from private.aps_changeover_policy where factory_id=p_factory;
  end if;
  return jsonb_build_object('policy_heads',policy_heads,'policies',coalesce((
    select jsonb_agg((to_jsonb(p)-'factory_id')||jsonb_build_object('absolute_error',p.absolute_error::text,
      'relative_floor',p.relative_floor::text,'maximum_mae',p.maximum_mae::text,
      'maximum_baseline_deterioration',p.maximum_baseline_deterioration::text) order by p.metric,p.version desc) from (
      select * from private.aps_changeover_policy
      where factory_id=p_factory and epoch=c.epoch order by metric,version desc limit 51
    ) p),'[]'::jsonb),
    'standards',coalesce((
      select jsonb_agg((to_jsonb(r)-'factory_id')||jsonb_build_object('value',r.value::text,
        'unit',case r.metric when 'time' then 's' else 'kg' end) order by r.effective_at desc,r.id,r.revision desc) from (
        select * from private.aps_changeover_rule
        where (factory_id,line_id)=(p_factory,c.line_id) and scope->'context.id'=jsonb_build_array(c.id)
        order by effective_at desc,id,revision desc limit 51
      ) r),'[]'::jsonb));
end
$$;

create function public.aps_changeover_qualification_freeze(p_factory uuid,p_context uuid,p_metric text,
  p_request uuid,p_expected bigint,p_policy bigint,p_protocol jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  prior private.aps_changeover_qualification_protocol%rowtype;
  policy private.aps_changeover_policy%rowtype;
  settings private.aps_changeover_settings%rowtype;
  context private.aps_changeover_context%rowtype;
  draft jsonb;
  groups jsonb;
  baseline text:=p_protocol->>'baseline';
  baseline_ref text:=trim(p_protocol->>'baseline_reference');
  note text:=trim(p_protocol->>'reason');
  latest bigint;
  frozen timestamptz;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  perform 1 from public.factories where id=p_factory for update;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  if p_context is null or p_metric is null or p_metric not in ('time','scrap') or p_request is null
     or p_expected is null or p_expected<0 or p_policy is null or p_policy<1
     or jsonb_typeof(p_protocol) is distinct from 'object'
     or exists(select from jsonb_object_keys(p_protocol) k where k not in ('baseline','baseline_reference','groups','reason'))
     or jsonb_typeof(p_protocol->'baseline') is distinct from 'string'
     or baseline!~'^[0-9]{1,30}(\.[0-9]{1,24})?$'
     or jsonb_typeof(p_protocol->'baseline_reference') is distinct from 'string'
     or jsonb_typeof(p_protocol->'reason') is distinct from 'string'
     or nullif(baseline_ref,'') is null or length(baseline_ref)>500
     or note is null or length(note) not between 3 and 2000 then
    raise exception 'aps_changeover_protocol_invalid' using errcode='22023';
  end if;
  if p_metric='time' and (baseline!~'^[0-9]{1,10}(\.[0-9]{1,6})?$' or baseline::numeric>9007199254.740991) then
    raise exception 'aps_changeover_protocol_time_precision' using errcode='22023';
  end if;
  draft:=jsonb_build_array(p_context,p_metric,p_expected,p_policy,p_protocol);
  select * into prior from private.aps_changeover_qualification_protocol where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (prior.actor_id,prior.intent) is distinct from (actor,draft) then
      raise exception 'aps_changeover_protocol_replay_conflict' using errcode='40001';
    end if;
    return jsonb_build_object('revision',prior.revision::text,'frozen_at',prior.frozen_at);
  end if;

  select * into settings from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  select * into context from private.aps_changeover_context where (factory_id,id,line_id)=(p_factory,p_context,settings.line_id);
  if not found then raise exception 'aps_changeover_context_missing' using errcode='P0002'; end if;
  select * into policy from private.aps_changeover_policy where (factory_id,metric)=(p_factory,p_metric) order by version desc limit 1;
  if policy.version is distinct from p_policy or policy.epoch is distinct from context.epoch then
    raise exception 'aps_changeover_protocol_policy_stale' using errcode='40001';
  end if;
  select coalesce(max(revision),0) into latest from private.aps_changeover_qualification_protocol
    where (factory_id,context_id,metric)=(p_factory,p_context,p_metric);
  if latest<>p_expected or exists(select from private.aps_changeover_qualification_protocol
      where (factory_id,context_id,metric,policy_version)=(p_factory,p_context,p_metric,p_policy)) then
    raise exception 'aps_changeover_protocol_stale' using errcode='40001';
  end if;
  if exists(select from private.aps_changeover_qualification_protocol
      where (factory_id,context_id,metric)=(p_factory,p_context,p_metric) and validate_through>policy.train_through) then
    raise exception 'aps_changeover_holdout_reuse' using errcode='22023';
  end if;
  if jsonb_typeof(p_protocol->'groups') is distinct from 'array' then
    raise exception 'aps_changeover_protocol_groups_invalid' using errcode='22023';
  end if;
  -- The evidence reader already caps qualification input at 500 records.
  if jsonb_array_length(p_protocol->'groups') not between 1 and 500 or exists(
    select from jsonb_array_elements(p_protocol->'groups') g where jsonb_typeof(g) is distinct from 'object'
      or jsonb_typeof(g->'id') is distinct from 'string' or length(trim(g->>'id')) not between 1 and 200
      or jsonb_typeof(g->'from') is distinct from 'string' or jsonb_typeof(g->'until') is distinct from 'string'
      or (g->>'from')!~'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$'
      or (g->>'until')!~'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$'
  ) then raise exception 'aps_changeover_protocol_groups_invalid' using errcode='22023'; end if;
  with entries as (
    select trim(g->>'id') as id,(g->>'from')::timestamptz as starts,(g->>'until')::timestamptz as ends
    from jsonb_array_elements(p_protocol->'groups') g
  ), windows as (
    select *,lag(ends) over(order by starts,ends,id) as previous_end from entries
  )
  select case when bool_and(isfinite(starts) and isfinite(ends) and starts<ends
      and coalesce(previous_end<=starts,true))
    then jsonb_agg(jsonb_build_object('id',id,'from',starts,'until',ends) order by starts,ends,id) end into groups from windows;
  frozen:=clock_timestamp();
  if groups is null or frozen>=policy.train_through then
    raise exception 'aps_changeover_protocol_not_prospective' using errcode='22023';
  end if;
  insert into private.aps_changeover_qualification_protocol(factory_id,context_id,metric,revision,policy_version,model_version,
    train_through,validate_through,review_days,baseline,baseline_reference,groups,reason,frozen_at,actor_id,request_id,intent)
  values(p_factory,p_context,p_metric,latest+1,p_policy,'FL-MM-APS1C-05@0.1',policy.train_through,policy.validate_through,
    settings.review_days,baseline::numeric,baseline_ref,groups,note,frozen,actor,p_request,draft);
  return jsonb_build_object('revision',(latest+1)::text,'frozen_at',frozen);
end
$$;

create function public.aps_changeover_qualification_seal(p_factory uuid,p_context uuid,p_metric text,
  p_request uuid,p_revision bigint,p_review jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  protocol private.aps_changeover_qualification_protocol%rowtype;
  prior private.aps_changeover_qualification_snapshot%rowtype;
  evidence jsonb;
  frozen_rows jsonb;
  sealed timestamptz;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  perform 1 from public.factories where id=p_factory for update;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  if p_context is null or p_metric is null or p_metric not in ('time','scrap') or p_request is null
     or p_revision is null or p_revision<1 or jsonb_typeof(p_review) is distinct from 'object'
     or exists(select from jsonb_object_keys(p_review) k where k not in ('assumptions_verified','precision_verified','holdout_trials_independent','reason'))
     or jsonb_typeof(p_review->'assumptions_verified') is distinct from 'boolean'
     or jsonb_typeof(p_review->'precision_verified') is distinct from 'boolean'
     or jsonb_typeof(p_review->'holdout_trials_independent') is distinct from 'boolean'
     or jsonb_typeof(p_review->'reason') is distinct from 'string' or length(trim(p_review->>'reason')) not between 3 and 2000 then
    raise exception 'aps_changeover_qualification_review_invalid' using errcode='22023';
  end if;
  select * into prior from private.aps_changeover_qualification_snapshot where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (prior.actor_id,prior.context_id,prior.metric,prior.revision,prior.review) is distinct from
       (actor,p_context,p_metric,p_revision,p_review) then
      raise exception 'aps_changeover_snapshot_replay_conflict' using errcode='40001';
    end if;
    return jsonb_build_object('revision',prior.revision::text,'sealed_at',prior.sealed_at);
  end if;
  select * into protocol from private.aps_changeover_qualification_protocol
    where (factory_id,context_id,metric,revision)=(p_factory,p_context,p_metric,p_revision);
  if not found then raise exception 'aps_changeover_protocol_missing' using errcode='P0002'; end if;
  if exists(select from private.aps_changeover_qualification_snapshot s
      where (s.factory_id,s.context_id,s.metric,s.revision)=(p_factory,p_context,p_metric,p_revision)) then
    raise exception 'aps_changeover_snapshot_already_sealed' using errcode='40001';
  end if;
  sealed:=clock_timestamp();
  if sealed<protocol.validate_through then raise exception 'aps_changeover_holdout_open' using errcode='22023'; end if;
  evidence:=public.aps_changeover_learning_read(p_factory,p_context);
  if evidence->'complete' is distinct from 'true'::jsonb then
    raise exception 'aps_changeover_qualification_incomplete' using errcode='22023';
  end if;
  with candidate as (
    select o.occurrence_id,o.revision,o.observed_at,o.recorded_at,o.source_kind,o.value::text as value,
      o.precision::text as precision,r.site_evidence,r.current,o.eligible,g.id as block,
      case when o.observed_at<=protocol.train_through then 'training' else 'validation' end as sample,
      case when r.site_evidence is distinct from 'operational' then 'nonoperational'
        when r.current is distinct from true then 'stale'
        when not o.eligible or o.value is null or o.precision is null then 'ineligible'
        when o.observed_at>protocol.validate_through or o.recorded_at>protocol.validate_through then 'afterValidation'
        when o.observed_at<=protocol.train_through and o.recorded_at>protocol.train_through then 'lateTrainingEvidence'
        when g.id is null then 'missingGroup' end as exclusion
    from jsonb_to_recordset(evidence->'observations') r(id uuid,metric text,revision bigint,site_evidence text,current boolean)
    join private.aps_changeover_observation o on (o.factory_id,o.occurrence_id,o.metric,o.revision)=(p_factory,r.id,r.metric,r.revision)
    left join lateral (select b.id from jsonb_to_recordset(protocol.groups) b(id text,"from" timestamptz,"until" timestamptz)
      where b."from"<=o.observed_at and o.observed_at<b."until") g on true
    where (o.context_id,o.metric)=(p_context,p_metric)
  ), leaking as (
    select block from candidate where exclusion is null group by block having count(distinct sample)>1
  ), decisions as (
    select c.occurrence_id as id,c.revision,c.observed_at,c.recorded_at,c.source_kind,c.value,c.precision,
      c.site_evidence,c.current,c.eligible as source_eligible,c.block,c.sample,
      coalesce(c.exclusion,case when l.block is not null then 'groupOverlap' end) as exclusion
    from candidate c left join leaking l on l.block=c.block
  )
  select coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('eligible',d.exclusion is null)
    order by d.observed_at,d.id),'[]'::jsonb) into frozen_rows from decisions d;
  insert into private.aps_changeover_qualification_snapshot(factory_id,context_id,metric,revision,
    observations,review,sealed_at,actor_id,request_id)
  values(p_factory,p_context,p_metric,p_revision,frozen_rows,p_review,sealed,actor,p_request);
  return jsonb_build_object('revision',p_revision::text,'sealed_at',sealed);
end
$$;

create function public.aps_changeover_qualification_read(p_factory uuid,p_context uuid,p_metric text,p_revision bigint)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  protocol private.aps_changeover_qualification_protocol%rowtype;
  snapshot private.aps_changeover_qualification_snapshot%rowtype;
  policy private.aps_changeover_policy%rowtype;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'downtime','view');
  select * into protocol from private.aps_changeover_qualification_protocol
    where (factory_id,context_id,metric)=(p_factory,p_context,p_metric)
      and (p_revision is null or revision=p_revision) order by revision desc limit 1;
  if not found then raise exception 'aps_changeover_protocol_missing' using errcode='P0002'; end if;
  select * into snapshot from private.aps_changeover_qualification_snapshot
    where (factory_id,context_id,metric,revision)=(p_factory,p_context,p_metric,protocol.revision);
  select * into policy from private.aps_changeover_policy
    where (factory_id,metric,version)=(p_factory,p_metric,protocol.policy_version);
  return jsonb_build_object('protocol',(to_jsonb(protocol)-'intent'-'request_id'-'factory_id')||jsonb_build_object(
      'baseline',protocol.baseline::text,'unit',case p_metric when 'time' then 's' else 'kg' end),
    'policy',(to_jsonb(policy)-'factory_id')||jsonb_build_object('confidence',policy.confidence::text,
      'absolute_error',policy.absolute_error::text,'relative_error',policy.relative_error::text,
      'relative_floor',policy.relative_floor::text,'maximum_mae',policy.maximum_mae::text,
      'maximum_baseline_deterioration',policy.maximum_baseline_deterioration::text,
      'coverage_risk',policy.coverage_risk::text,'minimum_coverage',policy.minimum_coverage::text),
    'snapshot',case when snapshot.sealed_at is not null then to_jsonb(snapshot)-'factory_id'-'request_id' end);
end
$$;

revoke all on function public.aps_changeover_qualification_freeze(uuid,uuid,text,uuid,bigint,bigint,jsonb),
  public.aps_changeover_qualification_seal(uuid,uuid,text,uuid,bigint,jsonb),
  public.aps_changeover_qualification_read(uuid,uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_qualification_freeze(uuid,uuid,text,uuid,bigint,bigint,jsonb),
  public.aps_changeover_qualification_seal(uuid,uuid,text,uuid,bigint,jsonb),
  public.aps_changeover_qualification_read(uuid,uuid,text,bigint) to authenticated;

commit;
