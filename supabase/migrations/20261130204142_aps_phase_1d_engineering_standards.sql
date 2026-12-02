begin;

-- Manual warm-restart estimates only. They are not observations, inferred
-- downtime, qualification policies, or inputs to any live scheduling writer.
create table private.aps_restart_engineering_standards (
  factory_id uuid not null references public.factories(id),
  line_id uuid not null,
  scope_key text not null check(scope_key ~ '^[0-9a-f]{64}$'),
  event_type text not null check(event_type='warm_restart'),
  metric text not null check(metric in ('elapsed_to_stability','line_blocked','scrap')),
  revision bigint not null check(revision>0),
  value numeric check(value>=0 and value<'Infinity'::numeric),
  criterion_revision bigint,
  setup_snapshot jsonb not null,
  effective_at timestamptz not null,
  basis_ref text not null check(length(basis_ref) between 3 and 500),
  reason text not null check(length(reason) between 3 and 2000),
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  intent jsonb not null,
  check((criterion_revision is not null)=(metric='elapsed_to_stability' and value is not null)),
  check(metric='scrap' or value=trunc(value,6)),
  primary key(factory_id,line_id,scope_key,event_type,metric,revision),
  foreign key(factory_id,line_id) references public.production_lines(factory_id,id),
  foreign key(factory_id,line_id,scope_key,criterion_revision)
    references private.aps_restart_stability_criteria(factory_id,line_id,scope_key,revision),
  unique(factory_id,request_id)
);
create index aps_restart_standard_history on private.aps_restart_engineering_standards(factory_id,scope_key,metric,revision desc);
alter table private.aps_restart_engineering_standards enable row level security;
revoke all on private.aps_restart_engineering_standards from public,anon,authenticated,service_role;

create function public.aps_restart_approve_engineering_standard(p_factory uuid,p_run uuid,p_setup_revision bigint,
  p_metric text,p_criterion_revision bigint,p_expected bigint,p_request uuid,p_value numeric,p_basis text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  rule private.aps_restart_engineering_standards%rowtype;
  criterion private.aps_restart_stability_criteria%rowtype;
  scope jsonb;
  context_key text;
  pilot uuid;
  line uuid;
  request_intent jsonb;
  latest bigint;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform 1 from public.factories where id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  if p_run is null or p_setup_revision is null or p_setup_revision<=0
    or p_metric is null or p_metric not in ('elapsed_to_stability','line_blocked','scrap')
    or p_expected is null or p_expected<0 or p_expected=9223372036854775807 or p_request is null
    or p_value<0 or p_value>='Infinity'::numeric or (p_metric<>'scrap' and p_value<>trunc(p_value,6))
    or ((p_criterion_revision is not null) is distinct from (p_metric='elapsed_to_stability' and p_value is not null))
    or length(trim(coalesce(p_basis,''))) not between 3 and 500
    or length(trim(coalesce(p_reason,''))) not between 3 and 2000 then
    raise exception 'aps_restart_standard_input' using errcode='22023';
  end if;
  request_intent:=jsonb_build_array(p_run,p_setup_revision,p_metric,p_criterion_revision,p_expected,p_value,trim(p_basis),trim(p_reason));
  select * into rule from private.aps_restart_engineering_standards where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (rule.actor_id,rule.intent) is distinct from (actor,request_intent) then
      raise exception 'aps_restart_standard_replay' using errcode='40001';
    end if;
    return jsonb_build_object('eventType',rule.event_type,'scopeKey',rule.scope_key,'metric',rule.metric,
      'revision',rule.revision::text,'effectiveAt',rule.effective_at,'value',rule.value::text);
  end if;
  scope:=private.aps_restart_stability_scope(p_factory,p_run);
  context_key:=scope->>'scopeKey';
  line:=(scope->>'line')::uuid;
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if scope is null or line is distinct from pilot or (scope->>'setupRevision')::bigint is distinct from p_setup_revision then
    raise exception 'aps_restart_standard_setup' using errcode='22023';
  end if;
  if p_criterion_revision is not null then
    select * into criterion from private.aps_restart_stability_criteria c
      where (c.factory_id,c.line_id,c.scope_key)=(p_factory,line,context_key) order by revision desc limit 1;
    if criterion.revision is distinct from p_criterion_revision then
      raise exception 'aps_restart_standard_criterion_stale' using errcode='40001';
    end if;
    -- A confirmed-end duration must include its entire approved observation
    -- window. This bound comes from the applicable procedure, not a default.
    if p_value<criterion.sustain_seconds then raise exception 'aps_restart_standard_window' using errcode='22023'; end if;
  end if;
  select coalesce(max(s.revision),0) into latest from private.aps_restart_engineering_standards s
    where (s.factory_id,s.line_id,s.scope_key,s.event_type,s.metric)=(p_factory,line,context_key,'warm_restart',p_metric);
  if latest<>p_expected then raise exception 'aps_restart_standard_stale' using errcode='40001'; end if;
  begin
    insert into private.aps_restart_engineering_standards(factory_id,line_id,scope_key,event_type,metric,revision,value,
      criterion_revision,setup_snapshot,effective_at,basis_ref,reason,actor_id,request_id,intent)
    values(p_factory,line,context_key,'warm_restart',p_metric,latest+1,p_value,p_criterion_revision,scope,
      clock_timestamp(),trim(p_basis),trim(p_reason),actor,p_request,request_intent) returning * into rule;
  exception when unique_violation then
    -- A competing commit can be outside a repeatable-read snapshot.
    raise exception 'aps_restart_standard_stale' using errcode='40001';
  end;
  return jsonb_build_object('eventType',rule.event_type,'scopeKey',rule.scope_key,'metric',rule.metric,
    'revision',rule.revision::text,'effectiveAt',rule.effective_at,'value',rule.value::text);
end
$$;

create function public.aps_restart_engineering_standard_read(p_factory uuid,p_run uuid,p_metric text,
  p_history_scope text default null,p_history_revision bigint default null)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  scope jsonb;
  context_key text;
  line uuid;
  pilot uuid;
  saved private.aps_restart_engineering_standards%rowtype;
  current_criterion bigint;
  history boolean:=p_history_revision is not null;
  units text:=case when p_metric='scrap' then 'kg' else 's' end;
  result_state text;
  state_reason text;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean','view');
  if p_metric is null or p_metric not in ('elapsed_to_stability','line_blocked','scrap')
    or (p_history_scope is null)<>(p_history_revision is null) or p_history_revision<=0
    or (history and (p_run is not null or p_history_scope !~ '^[0-9a-f]{64}$'))
    or (not history and p_run is null) then
    raise exception 'aps_restart_standard_read_input' using errcode='22023';
  end if;
  if history then
    select * into saved from private.aps_restart_engineering_standards s
      where (s.factory_id,s.scope_key,s.event_type,s.metric,s.revision)
        =(p_factory,p_history_scope,'warm_restart',p_metric,p_history_revision);
    if not found then raise exception 'aps_restart_standard_missing' using errcode='P0002'; end if;
    result_state:='historical';
  else
    scope:=private.aps_restart_stability_scope(p_factory,p_run);
    context_key:=scope->>'scopeKey';
    line:=(scope->>'line')::uuid;
    select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
    if scope is null or line is distinct from pilot then
      return jsonb_build_object('state','unknown','reason','configurationUnavailable','metric',p_metric,'unit',units,'value',null);
    end if;
    select * into saved from private.aps_restart_engineering_standards s
      where (s.factory_id,s.line_id,s.scope_key,s.event_type,s.metric)=(p_factory,line,context_key,'warm_restart',p_metric)
        and s.effective_at<=statement_timestamp()
      order by revision desc limit 1;
    if not found then
      return jsonb_build_object('state','unknown','reason','unconfigured','metric',p_metric,'unit',units,'value',null);
    end if;
    result_state:='approved';
    if saved.value is null then
      result_state:='unknown';
      state_reason:='withdrawn';
    elsif saved.criterion_revision is not null then
      select max(c.revision) into current_criterion from private.aps_restart_stability_criteria c
        where (c.factory_id,c.line_id,c.scope_key)=(p_factory,line,context_key) and c.effective_at<=statement_timestamp();
      if current_criterion is distinct from saved.criterion_revision then
        result_state:='reassessment';
        state_reason:='criterionChanged';
      end if;
    end if;
  end if;
  return jsonb_build_object('state',result_state,'reason',state_reason,'eventType',saved.event_type,'metric',saved.metric,
    'unit',units,'value',case when result_state in ('approved','historical') then saved.value::text end,
    'revision',saved.revision::text,'scopeKey',saved.scope_key,'basis',saved.basis_ref,'approvalReason',saved.reason,
    'effectiveAt',saved.effective_at,'criterionRevision',saved.criterion_revision::text,
    'setup',saved.setup_snapshot,'approvedBy',saved.actor_id,'source','manualEngineering');
end
$$;

revoke all on function public.aps_restart_approve_engineering_standard(uuid,uuid,bigint,text,bigint,bigint,uuid,numeric,text,text),
  public.aps_restart_engineering_standard_read(uuid,uuid,text,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_approve_engineering_standard(uuid,uuid,bigint,text,bigint,bigint,uuid,numeric,text,text),
  public.aps_restart_engineering_standard_read(uuid,uuid,text,text,bigint) to authenticated;

commit;
