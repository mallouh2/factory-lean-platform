begin;

-- Engineering approval only. No estimate is published and no plan is changed.
create table private.aps_changeover_governance_requests (
  factory_id uuid not null references public.factories(id),
  request_id uuid not null,
  actor_id uuid not null references auth.users(id),
  operation text not null check (operation in ('policy','standard')),
  intent jsonb not null,
  outcome jsonb not null,
  recorded_at timestamptz not null default statement_timestamp(),
  primary key(factory_id,request_id)
);
alter table private.aps_changeover_governance_requests enable row level security;
revoke all on private.aps_changeover_governance_requests from public,anon,authenticated,service_role;

create function public.aps_changeover_governance_save(p_factory uuid,p_request uuid,
  p_operation text,p_metric text,p_expected bigint,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  approvable private.aps_changeover_policy%rowtype;
  standard private.aps_changeover_rule%rowtype;
  requested_context private.aps_changeover_context%rowtype;
  retry private.aps_changeover_governance_requests%rowtype;
  saved jsonb;
  payload jsonb;
  pilot uuid;
  version_now bigint;
  operator_note text;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  if p_operation='policy' then
    perform private.require_permission(p_factory,'factory','edit');
    perform private.require_permission(p_factory,'lean','approve');
  end if;
  perform 1 from public.factories where id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  if p_operation='policy' then
    perform private.require_permission(p_factory,'factory','edit');
    perform private.require_permission(p_factory,'lean','approve');
  end if;
  operator_note:=trim(p_input->>'reason');
  if p_request is null or p_operation is null or p_operation not in ('policy','standard')
    or p_metric is null or p_metric not in ('time','scrap') or p_expected is null or p_expected<0
    or jsonb_typeof(p_input) is distinct from 'object'
    or operator_note is null or length(operator_note) not between 3 and 2000 then
    raise exception 'aps_changeover_governance_invalid' using errcode='22023';
  end if;
  payload:=jsonb_build_array(p_metric,p_expected,p_input);
  select * into retry from private.aps_changeover_governance_requests where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (retry.actor_id,retry.operation,retry.intent) is distinct from (actor,p_operation,payload) then
      raise exception 'aps_changeover_governance_replay_conflict' using errcode='40001';
    end if;
    return retry.outcome;
  end if;
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if pilot is null then raise exception 'aps_changeover_pilot_required' using errcode='22023'; end if;

  if p_operation='policy' then
    if exists(select from jsonb_object_keys(p_input) as key where key not in
       ('reason','epoch','train_through','validate_through','confidence','min_training','min_holdout','absolute_error','relative_error',
        'relative_floor','maximum_mae','maximum_baseline_deterioration','coverage_risk','minimum_coverage')) then
      raise exception 'aps_changeover_governance_invalid' using errcode='22023';
    end if;
    approvable:=jsonb_populate_record(null::private.aps_changeover_policy,p_input);
    -- Fix the validation window before its evidence becomes observable.
    if approvable.train_through is null or approvable.validate_through is null or approvable.train_through<statement_timestamp()
      or not isfinite(approvable.train_through) or not isfinite(approvable.validate_through)
      or not exists(select from private.aps_changeover_context c where (c.factory_id,c.line_id,c.epoch)=(p_factory,pilot,approvable.epoch))
      then raise exception 'aps_changeover_policy_not_prospective' using errcode='22023'; end if;
    select coalesce(max(p.version),0) into version_now from private.aps_changeover_policy p where (p.factory_id,p.metric)=(p_factory,p_metric);
    if version_now<>p_expected then raise exception 'aps_changeover_governance_stale' using errcode='40001'; end if;
    insert into private.aps_changeover_policy(factory_id,version,metric,epoch,train_through,validate_through,confidence,
      min_training,min_holdout,absolute_error,relative_error,relative_floor,maximum_mae,maximum_baseline_deterioration,coverage_risk,minimum_coverage,approved_by)
    values(p_factory,version_now+1,p_metric,approvable.epoch,approvable.train_through,approvable.validate_through,approvable.confidence,
      approvable.min_training,approvable.min_holdout,approvable.absolute_error,approvable.relative_error,approvable.relative_floor,
      approvable.maximum_mae,approvable.maximum_baseline_deterioration,approvable.coverage_risk,approvable.minimum_coverage,actor);
    saved:=jsonb_build_object('metric',p_metric,'version',version_now+1);
  else
    if exists(select from jsonb_object_keys(p_input) as key where key not in
       ('reason','id','context_id','coverage','value','effective_at','until_at')) then
      raise exception 'aps_changeover_governance_invalid' using errcode='22023';
    end if;
    standard:=jsonb_populate_record(null::private.aps_changeover_rule,p_input);
    select * into requested_context from private.aps_changeover_context where (factory_id,line_id,id)=(p_factory,pilot,(p_input->>'context_id')::uuid);
    if not found or standard.id is null or cardinality(standard.coverage) is null or cardinality(standard.coverage)=0
      or exists(select from unnest(standard.coverage) as activity where activity is null or length(trim(activity)) not between 1 and 200)
      or cardinality(standard.coverage)<>(select count(distinct trim(activity)) from unnest(standard.coverage) as activity)
      or standard.effective_at is null or standard.effective_at<statement_timestamp() or not isfinite(standard.effective_at)
      or (standard.until_at is not null and not isfinite(standard.until_at)) then
      raise exception 'aps_changeover_standard_invalid' using errcode='22023';
    end if;
    select coalesce(max(r.revision),0) into version_now from private.aps_changeover_rule r where (r.factory_id,r.id)=(p_factory,standard.id);
    if version_now<>p_expected then raise exception 'aps_changeover_governance_stale' using errcode='40001'; end if;
    if exists(select from private.aps_changeover_rule r where (r.factory_id,r.id,r.revision)=(p_factory,standard.id,version_now)
      and (r.metric<>p_metric or r.line_id<>pilot or r.effective_at>=standard.effective_at
        or r.scope->'context.id' is distinct from jsonb_build_array(requested_context.id))) then
      raise exception 'aps_changeover_standard_identity' using errcode='22023';
    end if;
    insert into private.aps_changeover_rule(factory_id,line_id,id,revision,metric,scope,coverage,value,effective_at,until_at,approved_by)
    values(p_factory,pilot,standard.id,version_now+1,p_metric,jsonb_build_object(
      'context.id',jsonb_build_array(requested_context.id),'context.epoch',jsonb_build_array(requested_context.epoch),
      'context.equipment_revision',jsonb_build_array(requested_context.equipment_revision)),
      array(select trim(activity) from unnest(standard.coverage) as activity order by trim(activity)),
      standard.value,standard.effective_at,standard.until_at,actor);
    saved:=jsonb_build_object('id',standard.id,'metric',p_metric,'revision',version_now+1);
  end if;
  insert into private.aps_changeover_governance_requests(factory_id,request_id,actor_id,operation,intent,outcome)
    values(p_factory,p_request,actor,p_operation,payload,saved);
  return saved;
end
$$;
revoke all on function public.aps_changeover_governance_save(uuid,uuid,text,text,bigint,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_governance_save(uuid,uuid,text,text,bigint,jsonb) to authenticated;

create function public.aps_changeover_governance_read(p_factory uuid,p_context uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  c private.aps_changeover_context%rowtype;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  select * into c from private.aps_changeover_context where (factory_id,id)=(p_factory,p_context);
  if not found then raise exception 'aps_changeover_context_missing' using errcode='P0002'; end if;
  return jsonb_build_object('policies',coalesce((
    select jsonb_agg(to_jsonb(p)-'factory_id' order by p.metric,p.version desc) from (
      select * from private.aps_changeover_policy
      where factory_id=p_factory and epoch=c.epoch order by metric,version desc limit 51
    ) p),'[]'::jsonb),
    'standards',coalesce((
      select jsonb_agg(to_jsonb(r)-'factory_id' order by r.effective_at desc,r.id,r.revision desc) from (
        select * from private.aps_changeover_rule
        where (factory_id,line_id)=(p_factory,c.line_id) and scope->'context.id'=jsonb_build_array(c.id)
        order by effective_at desc,id,revision desc limit 51
      ) r),'[]'::jsonb));
end
$$;
revoke all on function public.aps_changeover_governance_read(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_governance_read(uuid,uuid) to authenticated;

commit;
