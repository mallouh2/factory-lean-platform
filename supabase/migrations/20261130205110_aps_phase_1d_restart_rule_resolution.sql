begin;

-- Make competing approvals conflict even under repeatable read without
-- rewriting a factory, production entry, or historical standard.
create table private.aps_restart_rule_generation (
  factory_id uuid not null references public.factories(id),
  scope_key text not null,
  generation bigint not null check(generation>0),
  primary key(factory_id,scope_key)
);
create table private.aps_restart_context_rules (
  factory_id uuid not null references public.factories(id),
  line_id uuid not null,
  scope_key text not null,
  rule_id uuid not null,
  revision bigint not null check(revision>0),
  thermal_class text not null check(thermal_class in ('warm','cold')),
  stop_band numrange,
  elapsed_seconds numeric check(elapsed_seconds>=0 and elapsed_seconds<'Infinity'::numeric and elapsed_seconds=trunc(elapsed_seconds,6)),
  blocked_seconds numeric check(blocked_seconds>=0 and blocked_seconds<'Infinity'::numeric and blocked_seconds=trunc(blocked_seconds,6)),
  scrap_kg numeric check(scrap_kg>=0 and scrap_kg<'Infinity'::numeric),
  criterion_revision bigint,
  withdrawn boolean not null,
  setup_snapshot jsonb not null,
  basis text not null check(length(basis) between 3 and 500),
  reason text not null check(length(reason) between 3 and 2000),
  effective_at timestamptz not null,
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  intent jsonb not null,
  check(blocked_seconds<=elapsed_seconds),
  check((criterion_revision is not null)=(elapsed_seconds is not null)),
  check(thermal_class='warm' or elapsed_seconds is null),
  check(withdrawn=(num_nonnulls(elapsed_seconds,blocked_seconds,scrap_kg)=0)),
  primary key(factory_id,rule_id,revision),
  foreign key(factory_id,line_id) references public.production_lines(factory_id,id),
  foreign key(factory_id,line_id,scope_key,criterion_revision)
    references private.aps_restart_stability_criteria(factory_id,line_id,scope_key,revision),
  unique(factory_id,request_id)
);
create index aps_restart_context_scope on private.aps_restart_context_rules(factory_id,line_id,scope_key,thermal_class,rule_id,revision desc);
alter table private.aps_restart_rule_generation enable row level security;
alter table private.aps_restart_context_rules enable row level security;
revoke all on private.aps_restart_rule_generation,private.aps_restart_context_rules from public,anon,authenticated,service_role;

create function private.aps_restart_bump_rule_generation(f uuid,s text) returns void
language sql volatile set search_path='' as $$
  insert into private.aps_restart_rule_generation(factory_id,scope_key,generation) values(f,s,1)
  on conflict(factory_id,scope_key) do update set generation=aps_restart_rule_generation.generation+1
$$;

-- Existing warm-standard clients keep their contract. Independent missing
-- values remain legal. A known counterpart must form a physical pair.
create function private.aps_restart_guard_engineering_pair() returns trigger
language plpgsql set search_path='' as $$
declare
  counterpart numeric;
begin
  perform private.aps_restart_bump_rule_generation(new.factory_id,new.scope_key);
  if new.value is null or new.metric='scrap' then return new; end if;
  select value into counterpart from private.aps_restart_engineering_standards s
    where (s.factory_id,s.line_id,s.scope_key,s.event_type)=(new.factory_id,new.line_id,new.scope_key,new.event_type)
    and s.metric=case when new.metric='line_blocked' then 'elapsed_to_stability' else 'line_blocked' end
    order by revision desc limit 1;
  if (new.metric='line_blocked' and new.value>counterpart)
    or (new.metric='elapsed_to_stability' and counterpart>new.value) then
    raise exception 'aps_restart_blocked_exceeds_elapsed' using errcode='22023';
  end if;
  return new;
end
$$;
create trigger aps_restart_guard_engineering_pair before insert on private.aps_restart_engineering_standards
  for each row execute function private.aps_restart_guard_engineering_pair();

create function private.aps_restart_context_heads(f uuid,l uuid,s text,t text)
returns setof private.aps_restart_context_rules
language sql stable set search_path='' as $$
  select head.* from (
    select distinct on (x.rule_id) x.* from private.aps_restart_context_rules x
    where (x.factory_id,x.line_id,x.scope_key,x.thermal_class)=(f,l,s,t)
    order by x.rule_id,x.revision desc
  ) head where not head.withdrawn
$$;
revoke all on function private.aps_restart_bump_rule_generation(uuid,text),private.aps_restart_guard_engineering_pair(),
  private.aps_restart_context_heads(uuid,uuid,text,text) from public,anon,authenticated,service_role;

create function public.aps_restart_review_context_rule(p_factory uuid,p_run uuid,p_setup_revision bigint,p_rule uuid,
  p_expected bigint,p_request uuid,p_thermal text,p_stop_min numeric,p_stop_max numeric,p_elapsed numeric,p_blocked numeric,
  p_scrap_kg numeric,p_criterion bigint,p_basis text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  prior private.aps_restart_context_rules%rowtype;
  criterion private.aps_restart_stability_criteria%rowtype;
  scope jsonb;
  context_key text;
  line uuid;
  pilot uuid;
  band numrange;
  withdrawal boolean:=num_nonnulls(p_elapsed,p_blocked,p_scrap_kg)=0;
  request_intent jsonb;
  number_value numeric;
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
  if p_run is null or p_setup_revision is null or p_setup_revision<=0 or p_rule is null or p_request is null
    or p_expected is null or p_expected<0 or p_expected=9223372036854775807 or (withdrawal and p_expected=0)
    or p_thermal is null or p_thermal not in ('warm','cold') or (p_stop_min is null and p_stop_max is not null)
    or p_stop_max<=p_stop_min or p_scrap_kg<0 or p_scrap_kg>='Infinity'::numeric
    or length(trim(coalesce(p_basis,''))) not between 3 and 500 or length(trim(coalesce(p_reason,''))) not between 3 and 2000 then
    raise exception 'aps_restart_context_rule_input' using errcode='22023';
  end if;
  foreach number_value in array array[p_stop_min,p_stop_max,p_elapsed,p_blocked] loop
    if number_value<0 or number_value>='Infinity'::numeric or number_value<>trunc(number_value,6) then
      raise exception 'aps_restart_context_rule_input' using errcode='22023';
    end if;
  end loop;
  if p_blocked>p_elapsed then raise exception 'aps_restart_blocked_exceeds_elapsed' using errcode='22023'; end if;
  if p_thermal='cold' and p_elapsed is not null then raise exception 'aps_restart_cold_criterion_unavailable' using errcode='22023'; end if;
  if (p_criterion is not null)<>(p_elapsed is not null) then raise exception 'aps_restart_context_rule_input' using errcode='22023'; end if;
  band:=case when p_stop_min is not null then numrange(p_stop_min,p_stop_max,'[)') end;
  request_intent:=jsonb_build_array(p_run,p_setup_revision,p_rule,p_expected,p_thermal,band,
    p_elapsed,p_blocked,p_scrap_kg,p_criterion,trim(p_basis),trim(p_reason));
  select * into prior from private.aps_restart_context_rules where (factory_id,request_id)=(p_factory,p_request);
  if not found then
    scope:=private.aps_restart_stability_scope(p_factory,p_run);
    context_key:=scope->>'scopeKey';
    line:=(scope->>'line')::uuid;
    select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
    if scope is null or line is distinct from pilot or (scope->>'setupRevision')::bigint is distinct from p_setup_revision then
      raise exception 'aps_restart_context_rule_setup' using errcode='22023';
    end if;
    perform private.aps_restart_bump_rule_generation(p_factory,context_key);
    select * into prior from private.aps_restart_context_rules where (factory_id,rule_id)=(p_factory,p_rule)
      order by revision desc limit 1;
    if coalesce(prior.revision,0)<>p_expected then raise exception 'aps_restart_context_rule_stale' using errcode='40001'; end if;
    if prior.revision is not null and (prior.line_id,prior.scope_key,prior.thermal_class,prior.stop_band)
      is distinct from (line,context_key,p_thermal,band) then raise exception 'aps_restart_context_rule_identity' using errcode='22023'; end if;
    if p_criterion is not null then
      select * into criterion from private.aps_restart_stability_criteria c
        where (c.factory_id,c.line_id,c.scope_key)=(p_factory,line,context_key) order by revision desc limit 1;
      if criterion.revision is distinct from p_criterion then raise exception 'aps_restart_context_criterion_stale' using errcode='40001'; end if;
      if p_elapsed<criterion.sustain_seconds then raise exception 'aps_restart_standard_window' using errcode='22023'; end if;
    end if;
    if not withdrawal and exists(select from private.aps_restart_context_heads(p_factory,line,context_key,p_thermal) h
      where h.rule_id<>p_rule and (h.stop_band is null and band is null or h.stop_band && band)) then
      raise exception 'aps_restart_context_rule_conflict' using errcode='22023';
    end if;
    begin
      insert into private.aps_restart_context_rules(factory_id,line_id,scope_key,rule_id,revision,thermal_class,stop_band,elapsed_seconds,
        blocked_seconds,scrap_kg,criterion_revision,withdrawn,setup_snapshot,basis,reason,effective_at,actor_id,request_id,intent)
      values(p_factory,line,context_key,p_rule,p_expected+1,p_thermal,band,p_elapsed,p_blocked,p_scrap_kg,p_criterion,withdrawal,
        scope,trim(p_basis),trim(p_reason),clock_timestamp(),actor,p_request,request_intent) returning * into prior;
    exception when unique_violation then raise exception 'aps_restart_context_rule_stale' using errcode='40001';
    end;
  elsif (prior.actor_id,prior.intent) is distinct from (actor,request_intent) then
    raise exception 'aps_restart_context_rule_replay' using errcode='40001';
  end if;
  return jsonb_build_object('rule',prior.rule_id,'revision',prior.revision::text,'effectiveAt',prior.effective_at);
end
$$;

-- Resolves a supplied scenario. Only an authoritative future reader can
-- supply observed thermal classification for a learned or operational result.
create function public.aps_restart_resolve_context_rule(p_factory uuid,p_run uuid,p_thermal text,p_stop_seconds numeric,
  p_history_rule uuid default null,p_history_revision bigint default null)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  scope jsonb;
  context_key text;
  line uuid;
  pilot uuid;
  chosen private.aps_restart_context_rules%rowtype;
  matches integer;
  current_criterion bigint;
  elapsed jsonb;
  blocked jsonb;
  scrap jsonb;
  result_state text;
  current_elapsed numeric;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean','view');
  if (p_history_rule is null)<>(p_history_revision is null) or p_history_revision<=0
    or p_stop_seconds<0 or p_stop_seconds>='Infinity'::numeric or p_stop_seconds<>trunc(p_stop_seconds,6)
    or (p_history_rule is not null and (p_run is not null or p_thermal is not null or p_stop_seconds is not null))
    or (p_history_rule is null and (p_run is null or p_thermal is null or p_thermal not in ('warm','cold','unknown'))) then
    raise exception 'aps_restart_context_read_input' using errcode='22023';
  end if;
  if p_history_rule is not null then
    select * into chosen from private.aps_restart_context_rules
      where (factory_id,rule_id,revision)=(p_factory,p_history_rule,p_history_revision);
    if not found then raise exception 'aps_restart_context_rule_missing' using errcode='P0002'; end if;
    result_state:='historical';
    current_elapsed:=chosen.elapsed_seconds;
  else
    if p_thermal='unknown' then return jsonb_build_object('state','unknown','reason','thermalStateUnknown'); end if;
    scope:=private.aps_restart_stability_scope(p_factory,p_run);
    line:=(scope->>'line')::uuid;
    context_key:=scope->>'scopeKey';
    select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
    if scope is null or line is distinct from pilot then
      return jsonb_build_object('state','unknown','reason','configurationUnavailable');
    end if;
    if p_stop_seconds is null and exists(select from private.aps_restart_context_heads(p_factory,line,context_key,p_thermal) h
      where h.stop_band is not null) then
      return jsonb_build_object('state','unknown','reason','stopDurationUnknown');
    end if;
    select count(*) into matches from private.aps_restart_context_heads(p_factory,line,context_key,p_thermal) h
      where h.stop_band @> p_stop_seconds;
    if matches>1 then return jsonb_build_object('state','reassessment','reason','ruleConflict'); end if;
    if matches=1 then
      select * into chosen from private.aps_restart_context_heads(p_factory,line,context_key,p_thermal) h
        where h.stop_band @> p_stop_seconds;
    else
      select count(*) into matches from private.aps_restart_context_heads(p_factory,line,context_key,p_thermal) h
        where h.stop_band is null;
      if matches>1 then return jsonb_build_object('state','reassessment','reason','ruleConflict'); end if;
      select * into chosen from private.aps_restart_context_heads(p_factory,line,context_key,p_thermal) h where h.stop_band is null;
    end if;
    if chosen.rule_id is null then
      if p_thermal='cold' then return jsonb_build_object('state','unknown','reason','coldStandardUnavailable'); end if;
      elapsed:=public.aps_restart_engineering_standard_read(p_factory,p_run,'elapsed_to_stability');
      blocked:=public.aps_restart_engineering_standard_read(p_factory,p_run,'line_blocked');
      scrap:=public.aps_restart_engineering_standard_read(p_factory,p_run,'scrap');
      if (blocked->>'value')::numeric>(elapsed->>'value')::numeric then
        return jsonb_build_object('state','reassessment','reason','contradictoryLegacyPair');
      end if;
      return jsonb_build_object('state','warmDefaults','elapsed',elapsed,'blocked',blocked,'scrap',scrap,
        'thermalClass',p_thermal,'source','manualEngineering');
    end if;
    result_state:='approved';
    current_elapsed:=chosen.elapsed_seconds;
    if chosen.criterion_revision is not null then
      select max(c.revision) into current_criterion from private.aps_restart_stability_criteria c
        where (c.factory_id,c.line_id,c.scope_key)=(p_factory,line,context_key) and c.effective_at<=statement_timestamp();
      if current_criterion is distinct from chosen.criterion_revision then
        result_state:='reassessment';
        current_elapsed:=null;
      end if;
    end if;
  end if;
  return jsonb_build_object('state',result_state,'rule',chosen.rule_id,'revision',chosen.revision::text,
    'thermalClass',chosen.thermal_class,'stopBand',chosen.stop_band::text,
    'elapsedToStabilitySeconds',current_elapsed::text,'blockedSeconds',chosen.blocked_seconds::text,
    'scrapKg',chosen.scrap_kg::text,'criterionRevision',chosen.criterion_revision::text,'withdrawn',chosen.withdrawn,
    'basis',chosen.basis,'approvalReason',chosen.reason,'approvedBy',chosen.actor_id,'effectiveAt',chosen.effective_at,
    'source','manualEngineering');
end
$$;
revoke all on function public.aps_restart_review_context_rule(uuid,uuid,bigint,uuid,bigint,uuid,text,numeric,numeric,numeric,numeric,numeric,bigint,text,text),
  public.aps_restart_resolve_context_rule(uuid,uuid,text,numeric,uuid,bigint) from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_review_context_rule(uuid,uuid,bigint,uuid,bigint,uuid,text,numeric,numeric,numeric,numeric,numeric,bigint,text,text),
  public.aps_restart_resolve_context_rule(uuid,uuid,text,numeric,uuid,bigint) to authenticated;

commit;
