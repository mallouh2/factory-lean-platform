begin;

alter table private.aps_changeover_estimate add column qualification_revision bigint,
  add foreign key (factory_id,context_id,metric,qualification_revision)
    references private.aps_changeover_qualification_snapshot(factory_id,context_id,metric,revision),
  add unique (factory_id,context_id,metric,qualification_revision);

create table private.aps_changeover_lifecycle_requests (
  factory_id uuid not null references public.factories(id),
  request_id uuid not null,
  actor_id uuid not null references auth.users(id),
  intent jsonb not null,
  outcome jsonb not null,
  recorded_at timestamptz not null default statement_timestamp(),
  primary key(factory_id,request_id)
);

create table private.aps_changeover_estimate_invalidations (
  factory_id uuid not null,
  adoption_key text not null,
  actor_id uuid not null references auth.users(id),
  reason text not null check (length(trim(reason)) between 3 and 2000),
  recorded_at timestamptz not null default statement_timestamp(),
  primary key(factory_id,adoption_key),
  foreign key(factory_id,adoption_key) references private.aps_changeover_estimate(factory_id,adoption_key)
);
alter table private.aps_changeover_lifecycle_requests enable row level security;
alter table private.aps_changeover_estimate_invalidations enable row level security;
revoke all on private.aps_changeover_lifecycle_requests,private.aps_changeover_estimate_invalidations
  from public,anon,authenticated,service_role;

-- All consumers use the same bounded current-evidence check, including advisory
-- reads by users who are entitled to schedule but cannot read raw evidence.
create function private.aps_changeover_estimate_evidence(p_factory uuid,p_context uuid,p_metric text,p_revision bigint)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
declare
  protocol private.aps_changeover_qualification_protocol%rowtype;
  cohort private.aps_changeover_qualification_snapshot%rowtype;
  setup private.aps_changeover_settings%rowtype;
  ctx private.aps_changeover_context%rowtype;
  refs jsonb;
  matches boolean;
begin
  select * into ctx from private.aps_changeover_context where (factory_id,id)=(p_factory,p_context);
  select * into setup from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if ctx.id is null or ctx.line_id is distinct from setup.line_id or not exists (select from public.production_lines l
      where (l.factory_id,l.id)=(p_factory,ctx.line_id) and not l.archived) then
    return jsonb_build_object('state','contextChanged');
  end if;
  select * into protocol from private.aps_changeover_qualification_protocol
    where (factory_id,context_id,metric,revision)=(p_factory,p_context,p_metric,p_revision);
  select * into cohort from private.aps_changeover_qualification_snapshot
    where (factory_id,context_id,metric,revision)=(p_factory,p_context,p_metric,p_revision);
  if cohort.revision is null or cohort.sealed_at<protocol.validate_through or protocol.model_version<>'FL-MM-APS1C-05@0.1'
      or jsonb_array_length(cohort.observations)>500 then
    return jsonb_build_object('state','snapshotUnavailable');
  end if;
  if protocol.policy_version is distinct from (select max(version) from private.aps_changeover_policy
      where (factory_id,metric)=(p_factory,p_metric)) then return jsonb_build_object('state','policyChanged'); end if;
  if not exists(select from private.aps_changeover_policy where (factory_id,metric,version,epoch,train_through,validate_through)
      =(p_factory,p_metric,protocol.policy_version,ctx.epoch,protocol.train_through,protocol.validate_through)) then
    return jsonb_build_object('state','policyChanged');
  end if;
  with required as (
    select r.* from jsonb_to_recordset(cohort.observations) r(id uuid,revision bigint,value numeric,precision numeric,
      observed_at timestamptz,recorded_at timestamptz,source_kind text,site_evidence text,eligible boolean)
    where r.eligible
  ), compared as (
    select r.id,r.revision,(o.revision is not null and o.eligible and r.site_evidence='operational'
      and o.evidence->>'site_evidence'='operational' and o.source_kind in ('derived','measured')
      and (o.context_id,o.revision,o.value,o.precision,o.observed_at,o.recorded_at,o.source_kind)
        =(p_context,r.revision,r.value,r.precision,r.observed_at,r.recorded_at,r.source_kind)
      and case p_metric when 'time' then (o.evidence#>>'{projection,complete}')::boolean is true
        and o.evidence->'projection'=private.aps_changeover_time_evidence(p_factory,r.id)
        when 'scrap' then exists(select from private.aps_changeover_scrap_bindings b
          where (b.factory_id,b.occurrence_id)=(p_factory,r.id) and o.evidence->'basis'=
            private.aps_changeover_scrap_basis(p_factory,r.id,b.entry_id,b.downtime_id)
            and not exists(select from public.production_entry_corrections correction
              where (correction.factory_id,correction.entry_id)=(b.factory_id,b.entry_id)
              and correction.created_at>o.recorded_at)) else false end) as valid
    from required r left join lateral (select * from private.aps_changeover_observation
      where (factory_id,occurrence_id,metric)=(p_factory,r.id,p_metric) order by revision desc limit 1) o on true
  )
  select jsonb_agg(jsonb_build_object('id',id,'revision',revision) order by id),
    count(*)=count(distinct id) and bool_and(valid is true) into refs,matches from compared;
  if refs is null then return jsonb_build_object('state','snapshotUnavailable'); end if;
  if matches is distinct from true then return jsonb_build_object('state','evidenceChanged'); end if;
  return jsonb_build_object('state','current','refs',refs,'policy',protocol.policy_version,'model',protocol.model_version,
    'cutoff',protocol.validate_through,'epoch',ctx.epoch,'review_at',cohort.sealed_at+make_interval(days=>protocol.review_days));
end
$$;

create function private.aps_changeover_standard_protects(p_factory uuid,p_context uuid,p_metric text,p_at timestamptz)
returns boolean language sql stable set search_path='' as $$
  select exists(select from (
    select distinct on(r.id) r.scope,r.until_at from private.aps_changeover_rule r
    join private.aps_changeover_context c on (c.factory_id,c.line_id)=(r.factory_id,r.line_id)
    where (c.factory_id,c.id,r.metric)=(p_factory,p_context,p_metric) and r.effective_at<=p_at
    order by r.id,r.revision desc
  ) s where (s.until_at is null or s.until_at>p_at)
    and (not (s.scope ? 'context.id') or s.scope->'context.id' @> jsonb_build_array(p_context)))
$$;

-- Trusted evaluator only. The authenticated browser never supplies a model verdict.
create function public.aps_changeover_estimate_publish(p_factory uuid,p_actor uuid,p_context uuid,p_metric text,
  p_revision bigint,p_request uuid,p_evaluation jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  original_claim text:=current_setting('request.jwt.claim.sub',true);
  health jsonb;
  refs jsonb;
  request_body jsonb;
  prior private.aps_changeover_lifecycle_requests%rowtype;
  estimate_row private.aps_changeover_estimate%rowtype;
  setting private.aps_changeover_settings%rowtype;
  head private.aps_changeover_adoption%rowtype;
  key text;
  value numeric;
  published boolean:=false;
  adopted boolean:=false;
  effective timestamptz;
  result jsonb;
begin
  if p_actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'downtime','view');
  -- Match the existing correction lock order, then serialize with evidence,
  -- settings and engineering writers on the owning factory row.
  perform pg_advisory_xact_lock(hashtextextended(p_factory::text,0));
  perform pg_advisory_xact_lock(hashtextextended(p_factory::text||':structure',0));
  perform 1 from public.factories where id=p_factory for update;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'downtime','view');
  if p_context is null or p_metric is null or p_metric not in ('time','scrap') or p_revision is null or p_revision<1 or p_request is null
    or jsonb_typeof(p_evaluation) is distinct from 'object' or p_evaluation->>'state' is distinct from 'qualified'
    or jsonb_typeof(p_evaluation->'evidence') is distinct from 'array'
    or jsonb_typeof(p_evaluation#>'{statistics,mean}') is distinct from 'number' then
    raise exception 'aps_changeover_unqualified' using errcode='22023';
  end if;
  request_body:=jsonb_build_array('publish',p_context,p_metric,p_revision,p_evaluation);
  select * into prior from private.aps_changeover_lifecycle_requests where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (prior.actor_id,prior.intent) is distinct from (p_actor,request_body) then
      raise exception 'aps_changeover_lifecycle_replay_conflict' using errcode='40001';
    end if;
    perform set_config('request.jwt.claim.sub',coalesce(original_claim,''),true);
    return prior.outcome;
  end if;
  health:=private.aps_changeover_estimate_evidence(p_factory,p_context,p_metric,p_revision);
  if health->>'state'<>'current' then raise exception 'aps_changeover_evidence_%',health->>'state' using errcode='40001'; end if;
  select jsonb_agg(v order by v->>'id') into refs from jsonb_array_elements(p_evaluation->'evidence') v;
  if refs is distinct from health->'refs' then raise exception 'aps_changeover_evaluation_evidence_mismatch' using errcode='22023'; end if;
  value:=(p_evaluation#>>'{statistics,mean}')::numeric;
  if value<0 or value>='Infinity'::numeric then raise exception 'aps_changeover_estimate_invalid' using errcode='22023';end if;
  key:=encode(sha256(convert_to(jsonb_build_array(p_factory,p_context,p_metric,health->'model',health->'policy',
    refs,health->'epoch',health->'cutoff')::text,'UTF8')),'hex');
  effective:=clock_timestamp();
  select * into estimate_row from private.aps_changeover_estimate where (factory_id,adoption_key)=(p_factory,key);
  if not found then
    insert into private.aps_changeover_estimate(factory_id,context_id,metric,adoption_key,policy_version,model_version,
      evidence,estimate,evaluation,review_at,qualification_revision,recorded_at)
    values(p_factory,p_context,p_metric,key,(health->>'policy')::bigint,health->>'model',refs,value,p_evaluation,
      (health->>'review_at')::timestamptz,p_revision,effective) returning * into estimate_row;
    published:=true;
  elsif (estimate_row.evaluation,estimate_row.qualification_revision) is distinct from (p_evaluation,p_revision) then
    raise exception 'aps_changeover_publication_conflict' using errcode='40001';
  end if;
  select * into setting from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  select * into head from private.aps_changeover_adoption where (factory_id,context_id,metric)=(p_factory,p_context,p_metric)
    order by revision desc limit 1;
  if setting.planning_enabled and setting.adoption_mode='automatic' and setting.automatic_opt_in
    and estimate_row.policy_version=(case p_metric when 'time' then setting.time_policy_version else setting.scrap_policy_version end)
    and not private.aps_changeover_standard_protects(p_factory,p_context,p_metric,effective)
    and not exists(select from private.aps_changeover_estimate_invalidations where (factory_id,adoption_key)=(p_factory,key))
    and not exists(select from private.aps_changeover_adoption where (factory_id,adoption_key)=(p_factory,key))
    and (head.revision is null or coalesce(head.effective_at<estimate_row.recorded_at, false) and head.action='adopt') then
    insert into private.aps_changeover_adoption(factory_id,context_id,metric,revision,adoption_key,settings_revision,action,reason,actor_id,effective_at)
    values(p_factory,p_context,p_metric,coalesce(head.revision,0)+1,key,setting.revision,'adopt','Approved automatic policy',p_actor,effective);
    adopted:=true;
  end if;
  result:=jsonb_build_object('id',key,'value',estimate_row.estimate::text,'published',published,'adopted',adopted);
  insert into private.aps_changeover_lifecycle_requests(factory_id,request_id,actor_id,intent,outcome)
    values(p_factory,p_request,p_actor,request_body,result);
  perform set_config('request.jwt.claim.sub',coalesce(original_claim,''),true);
  return result;
end
$$;

create function public.aps_changeover_estimate_decide(p_factory uuid,p_context uuid,p_metric text,
  p_expected bigint,p_request uuid,p_action text,p_key text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  setting private.aps_changeover_settings%rowtype;
  head private.aps_changeover_adoption%rowtype;
  estimate_row private.aps_changeover_estimate%rowtype;
  prior private.aps_changeover_lifecycle_requests%rowtype;
  note text:=trim(p_reason);
  request_body jsonb;
  result jsonb;
  new_revision bigint;
  effective timestamptz;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  perform pg_advisory_xact_lock(hashtextextended(p_factory::text,0));
  perform pg_advisory_xact_lock(hashtextextended(p_factory::text||':structure',0));
  perform 1 from public.factories where id=p_factory for update;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform private.require_permission(p_factory,'lean','approve');
  if p_context is null or p_metric is null or p_metric not in ('time','scrap') or p_expected is null or p_expected<0
    or p_request is null or p_action is null or p_action not in ('adopt','reassess','invalidate','rollback')
    or (p_action in ('adopt','invalidate') and p_key is null) or (p_action='reassess' and p_key is not null)
    or note is null or length(note) not between 3 and 2000 then
    raise exception 'aps_changeover_decision_invalid' using errcode='22023';
  end if;
  request_body:=jsonb_build_array(p_action,p_context,p_metric,p_expected,p_key,note);
  select * into prior from private.aps_changeover_lifecycle_requests where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (prior.actor_id,prior.intent) is distinct from (actor,request_body) then
      raise exception 'aps_changeover_lifecycle_replay_conflict' using errcode='40001';
    end if;
    return prior.outcome;
  end if;
  select * into setting from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if setting.revision is null or not exists(select from private.aps_changeover_context
      where (factory_id,id,line_id)=(p_factory,p_context,setting.line_id)) then
    raise exception 'aps_changeover_context_missing' using errcode='P0002';
  end if;
  select * into head from private.aps_changeover_adoption where (factory_id,context_id,metric)=(p_factory,p_context,p_metric)
    order by revision desc limit 1;
  if p_expected<>coalesce(head.revision,0) then raise exception 'aps_changeover_adoption_stale' using errcode='40001'; end if;
  effective:=clock_timestamp();
  if p_key is not null then
    select * into estimate_row from private.aps_changeover_estimate where (factory_id,context_id,metric,adoption_key)=(p_factory,p_context,p_metric,p_key);
    if not found then raise exception 'aps_changeover_estimate_missing' using errcode='P0002'; end if;
  end if;
  if p_action in ('adopt','rollback') and p_key is not null then
    if not setting.planning_enabled or setting.adoption_mode='manual'
      or (setting.adoption_mode='automatic' and not setting.automatic_opt_in)
      or private.aps_changeover_standard_protects(p_factory,p_context,p_metric,effective) then
      raise exception 'aps_changeover_adoption_protected' using errcode='22023';
    end if;
    if (setting.adoption_mode='automatic' and estimate_row.policy_version is distinct from
        (case p_metric when 'time' then setting.time_policy_version else setting.scrap_policy_version end))
      or exists(select from private.aps_changeover_estimate_invalidations where (factory_id,adoption_key)=(p_factory,p_key))
      or private.aps_changeover_estimate_evidence(p_factory,p_context,p_metric,estimate_row.qualification_revision)->>'state'<>'current' then
      raise exception 'aps_changeover_adoption_stale_evidence' using errcode='40001';
    end if;
    if (p_action='rollback') is distinct from exists(select from private.aps_changeover_adoption a
        where (a.factory_id,a.context_id,a.metric,a.adoption_key)=(p_factory,p_context,p_metric,p_key) and a.action in ('adopt','rollback')) then
      raise exception 'aps_changeover_adoption_history_conflict' using errcode='40001';
    end if;
  end if;
  if p_action='reassess' and (head.adoption_key is null or head.action='suspend') then
    raise exception 'aps_changeover_no_active_adoption' using errcode='22023';
  end if;
  if p_action='invalidate' then
    insert into private.aps_changeover_estimate_invalidations(factory_id,adoption_key,actor_id,reason)
      values(p_factory,p_key,actor,note) on conflict do nothing;
  end if;
  new_revision:=coalesce(head.revision,0);
  if p_action<>'invalidate' or (head.adoption_key=p_key and head.action<>'suspend') then
    new_revision:=new_revision+1;
    insert into private.aps_changeover_adoption(factory_id,context_id,metric,revision,adoption_key,settings_revision,action,reason,actor_id,effective_at)
    values(p_factory,p_context,p_metric,new_revision,case when p_action='reassess' then head.adoption_key else p_key end,
      setting.revision,case when p_action in ('invalidate','reassess') then 'suspend' else p_action end,note,actor,effective);
  end if;
  result:=jsonb_build_object('action',p_action,'id',coalesce(p_key,case when p_action='reassess' then head.adoption_key end),
    'revision',new_revision::text);
  insert into private.aps_changeover_lifecycle_requests(factory_id,request_id,actor_id,intent,outcome)
    values(p_factory,p_request,actor,request_body,result);
  return result;
end
$$;

create function public.aps_changeover_estimate_advisory(p_factory uuid,p_context uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  setting private.aps_changeover_settings%rowtype;
  head private.aps_changeover_adoption%rowtype;
  e private.aps_changeover_estimate%rowtype;
  metric_name text;
  reason text;
  outcome jsonb:='{}'::jsonb;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'orders','view');
  if not exists(select from private.aps_changeover_context where (factory_id,id)=(p_factory,p_context)) then
    raise exception 'aps_changeover_context_missing' using errcode='P0002';
  end if;
  select * into setting from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  foreach metric_name in array array['time','scrap'] loop
    select * into head from private.aps_changeover_adoption
      where (factory_id,context_id,metric)=(p_factory,p_context,metric_name) and effective_at<=statement_timestamp()
      order by revision desc limit 1;
    select * into e from private.aps_changeover_estimate where (factory_id,adoption_key)=(p_factory,head.adoption_key);
    reason:=case
      when setting.planning_enabled is distinct from true or setting.adoption_mode='manual' then 'disabled'
      when private.aps_changeover_standard_protects(p_factory,p_context,metric_name,statement_timestamp()) then 'engineeringStandard'
      when exists(select from private.aps_changeover_estimate_invalidations i where (i.factory_id,i.adoption_key)=(p_factory,e.adoption_key)) then 'invalidated'
      when head.action='suspend' then 'reassessment'
      when e.adoption_key is null then 'baseline'
      when setting.adoption_mode='automatic' and (not setting.automatic_opt_in or e.policy_version is distinct from
        case metric_name when 'time' then setting.time_policy_version else setting.scrap_policy_version end) then 'policyChanged'
      else private.aps_changeover_estimate_evidence(p_factory,p_context,metric_name,e.qualification_revision)->>'state' end;
    outcome:=outcome||jsonb_build_object(metric_name,case when reason='current' then jsonb_build_object(
      'state','active','evidenceStatus','current','id',e.adoption_key,'value',e.estimate::text,'from',head.effective_at,
      'review_due',e.review_at<=statement_timestamp(),'unit',case metric_name when 'time' then 's' else 'kg' end)
      else jsonb_build_object('state','withheld','reason',reason) end);
  end loop;
  return outcome;
end
$$;

create function public.aps_changeover_estimate_history(p_factory uuid,p_context uuid,p_metric text)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  if p_metric is null or p_metric not in ('time','scrap') then
    raise exception 'aps_changeover_metric_invalid' using errcode='22023';
  end if;
  if not exists(select from private.aps_changeover_context where (factory_id,id)=(p_factory,p_context)) then
    raise exception 'aps_changeover_context_missing' using errcode='P0002';
  end if;
  return jsonb_build_object('unit',case p_metric when 'time' then 's' else 'kg' end,'estimates',coalesce((
    select jsonb_agg((to_jsonb(e)-'factory_id')||jsonb_build_object('estimate',e.estimate::text,
      'invalidation',to_jsonb(i)-array['factory_id','adoption_key']) order by e.recorded_at desc,e.adoption_key) from (
        select * from private.aps_changeover_estimate where (factory_id,context_id,metric)=(p_factory,p_context,p_metric)
        order by recorded_at desc,adoption_key limit 50
      ) e left join private.aps_changeover_estimate_invalidations i using(factory_id,adoption_key)
  ),'[]'::jsonb),'decisions',coalesce((
    select jsonb_agg(to_jsonb(a)-'factory_id' order by a.revision desc) from (
      select * from private.aps_changeover_adoption where (factory_id,context_id,metric)=(p_factory,p_context,p_metric)
      order by revision desc limit 50
    ) a),'[]'::jsonb));
end
$$;

revoke all on function private.aps_changeover_estimate_evidence(uuid,uuid,text,bigint),
  private.aps_changeover_standard_protects(uuid,uuid,text,timestamptz),
  public.aps_changeover_estimate_publish(uuid,uuid,uuid,text,bigint,uuid,jsonb),
  public.aps_changeover_estimate_decide(uuid,uuid,text,bigint,uuid,text,text,text),
  public.aps_changeover_estimate_advisory(uuid,uuid),
  public.aps_changeover_estimate_history(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_estimate_publish(uuid,uuid,uuid,text,bigint,uuid,jsonb) to service_role;
grant execute on function public.aps_changeover_estimate_decide(uuid,uuid,text,bigint,uuid,text,text,text),
  public.aps_changeover_estimate_advisory(uuid,uuid),public.aps_changeover_estimate_history(uuid,uuid,text) to authenticated;

commit;
