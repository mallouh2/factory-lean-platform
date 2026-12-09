-- Private prospective study ledger. No operational readers or grants.
begin;

create table private.aps_forecast_reliability_plans (
  plan_id text primary key check (plan_id ~ '^[a-f0-9]{64}$'),
  factory_id uuid not null,
  product_id uuid not null,
  lineage text not null check (lineage ~ '^[a-f0-9]{64}$'),
  plan jsonb not null check (jsonb_typeof(plan)='object' and octet_length(plan::text)<=524288),
  recorded_at timestamptz not null,
  invalidated_at timestamptz,
  invalidation_reason text
);

create table private.aps_forecast_reliability_windows (
  plan_id text not null references private.aps_forecast_reliability_plans(plan_id),
  origin date not null,
  origin_at timestamptz not null,
  starts_at timestamptz not null,
  outcome_at timestamptz not null,
  next_at timestamptz,
  lease uuid unique,
  lease_until timestamptz,
  issue_lease uuid unique,
  issued jsonb,
  issued_at timestamptz,
  observation_lease uuid unique,
  observation jsonb,
  observed_at timestamptz,
  primary key (plan_id,origin),
  check (origin_at<starts_at and starts_at<outcome_at),
  check ((lease is null)=(lease_until is null)),
  check ((issued is null)=(issued_at is null)),
  check ((observation is null)=(observed_at is null)),
  check (coalesce(octet_length(issued::text),0)<=65536 and coalesce(octet_length(observation::text),0)<=65536)
);
create index aps_forecast_reliability_pending on private.aps_forecast_reliability_windows(next_at) where next_at is not null;
alter table private.aps_forecast_reliability_plans enable row level security;
alter table private.aps_forecast_reliability_windows enable row level security;
revoke all on private.aps_forecast_reliability_plans,private.aps_forecast_reliability_windows
  from public,anon,authenticated,service_role;

-- Structural/source authority changes invalidate a study. New demand events
-- are observations and do not, by themselves, invalidate a frozen plan.
create function private.aps_forecast_reliability_lineage(p_factory uuid,p_product uuid,p_source text,p_namespace text)
returns text language sql stable set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_array(p.id,p.factory_id,p.stock_unit,f.timezone,w.coverage_eligible_at,
    (select max(c.revision) from private.aps_demand_coverage_decisions c where c.factory_id=p_factory),
    (select jsonb_agg(jsonb_build_array(d.batch_id,d.decision,d.recorded_at) order by d.batch_id,d.decision,d.recorded_at)
     from private.aps_demand_import_decisions d
     where p_source='imported' and d.factory_id=p_factory and exists(
       select from private.aps_demand_import_rows r where (r.factory_id,r.batch_id,r.product,r.source)=
         (d.factory_id,d.batch_id,p_product,p_namespace)))
    )::text,'UTF8')),'hex')
  from public.products p join public.factories f on f.id=p.factory_id
  join private.aps_demand_analysis_work w on (w.factory_id,w.product_id)=(p.factory_id,p.id)
  where (p.factory_id,p.id)=(p_factory,p_product) and p.stage='finished' and p.product_kind='FINISHED_PRODUCT'
    and (p_source='native' and p_namespace is null or p_source='imported' and length(p_namespace) between 1 and 100);
$$;

create function private.aps_forecast_reliability_freeze(p_plan jsonb) returns text
language plpgsql volatile set search_path='' as $$
declare saved private.aps_forecast_reliability_plans;
  inserted_at timestamptz:=clock_timestamp(); f uuid; p uuid; scope jsonb; win jsonb;
  origin_day date; start_day date; end_day date; previous date; zone text; id text; horizon integer; gap integer; maturity integer;
  stage text; last_holdout_at timestamptz; monitoring boolean:=false;
begin
  id:=p_plan->>'planId'; scope:=p_plan->'scope'; zone:=scope->>'zone';
  f:=(scope->>'factory')::uuid; p:=(scope->>'product')::uuid;
  horizon:=(p_plan#>>'{horizon,weeks}')::integer; gap:=(p_plan->>'leadWeeks')::integer;
  maturity:=(p_plan->>'reconciliationWeeks')::integer;
  if not coalesce(p_plan->>'version'='lead-time-reliability-v1' and p_plan->>'modelVersion'='aps3b-expected-demand-v1'
    and p_plan->>'state'='frozen' and p_plan->>'study'='prospective' and id ~ '^[a-f0-9]{64}$'
    and (p_plan->>'frozenAt')::timestamptz<=inserted_at and jsonb_array_length(p_plan->'windows') between 1 and 128
    and scope->>'target' in ('gross-bookings','net-demand','delivery-requirements')
    and horizon between 1 and 12 and gap between 1 and 12 and maturity between 0 and 12
    and coalesce(p_plan->'operational','false'::jsonb)='false'::jsonb
    and coalesce(p_plan->'qualified','false'::jsonb)='false'::jsonb
    and jsonb_typeof(p_plan->'calibration')='array' and jsonb_typeof(p_plan->'chosen')='object',false)
  then raise exception 'Invalid prospective plan' using errcode='22023'; end if;
  select * into saved from private.aps_forecast_reliability_plans where plan_id=id;
  if found then
    if saved.plan=p_plan then return 'replayed'; end if;
    raise exception 'Plan identity conflict' using errcode='22023';
  end if;
  if p_plan->>'lineage' is distinct from private.aps_forecast_reliability_lineage(f,p,scope->>'source',scope->>'namespace')
    or not exists(select from public.products pr join public.factories fa on fa.id=pr.factory_id
      where (pr.factory_id,pr.id,pr.stock_unit,fa.timezone)=(f,p,scope->>'unit',zone))
  then raise exception 'Prospective source scope is stale' using errcode='22023'; end if;
  insert into private.aps_forecast_reliability_plans(plan_id,factory_id,product_id,lineage,plan,recorded_at)
    values(id,f,p,p_plan->>'lineage',p_plan,inserted_at) on conflict do nothing;
  if not found then
    if exists(select from private.aps_forecast_reliability_plans where plan_id=id and plan=p_plan) then return 'replayed'; end if;
    raise exception 'Plan identity conflict' using errcode='22023';
  end if;
  for win in select value from jsonb_array_elements(p_plan->'windows') loop
    origin_day:=(win->>'origin')::date;
    start_day:=origin_day+7*gap;
    end_day:=start_day+7*horizon;
    stage:=win->>'phase';
    if not coalesce(stage in ('holdout','monitoring') and extract(isodow from origin_day)=1
      and (previous is null or origin_day>previous) and (origin_day::timestamp at time zone zone)>inserted_at
      and (win->>'start')::date=start_day and (win->>'end')::date=end_day
      and (win->>'originAt')::timestamptz=(origin_day::timestamp at time zone zone)
      and (win->>'startsAt')::timestamptz=(start_day::timestamp at time zone zone)
      and (win->>'outcomeAt')::timestamptz=((end_day+7*maturity)::timestamp at time zone zone),false)
    then raise exception 'Invalid or retrospective prospective window' using errcode='22023'; end if;
    if stage='monitoring' then
      if last_holdout_at is null or (win->>'originAt')::timestamptz<last_holdout_at then
        raise exception 'Monitoring overlaps holdout' using errcode='22023'; end if;
      monitoring:=true;
    elsif monitoring then raise exception 'Holdout follows monitoring' using errcode='22023';
    else last_holdout_at:=(win->>'outcomeAt')::timestamptz;
    end if;
    previous:=origin_day;
    insert into private.aps_forecast_reliability_windows(plan_id,origin,origin_at,starts_at,outcome_at,next_at)
      values(id,origin_day,(win->>'originAt')::timestamptz,(win->>'startsAt')::timestamptz,
        (win->>'outcomeAt')::timestamptz,(win->>'originAt')::timestamptz);
  end loop;
  return 'frozen';
end$$;

create function private.aps_forecast_reliability_invalidate(p_id text,p_reason text) returns boolean
language plpgsql volatile set search_path='' as $$
begin
  if p_reason is null or p_reason not in ('sourceChanged','modelChanged','policyChanged','horizonChanged','demonstratedDeterioration')
  then raise exception 'Invalid study invalidation reason' using errcode='22023';end if;
  update private.aps_forecast_reliability_plans set invalidated_at=clock_timestamp(),invalidation_reason=p_reason
  where plan_id=p_id and invalidated_at is null;
  return found;
end$$;

create function private.aps_forecast_reliability_claim() returns jsonb
language sql volatile set search_path='' as $$
  with due as (
    select w.plan_id,w.origin from private.aps_forecast_reliability_windows w
    join private.aps_forecast_reliability_plans p using(plan_id)
    where p.invalidated_at is null and w.next_at<=statement_timestamp()
      and (w.lease is null or w.lease_until<=statement_timestamp())
    order by w.next_at,p.recorded_at,p.factory_id,p.product_id,w.origin
    limit 1 for update of w skip locked
  ), claimed as (
    update private.aps_forecast_reliability_windows w set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes'
    from due where (w.plan_id,w.origin)=(due.plan_id,due.origin)
    returning w.*
  ) select jsonb_build_object('lease',w.lease,'origin',w.origin,'plan',p.plan,'issued',w.issued,
    'missedIssue',w.issued is null and w.starts_at<=clock_timestamp())
    from claimed w join private.aps_forecast_reliability_plans p using(plan_id);
$$;

create function private.aps_forecast_reliability_finish(p_lease uuid,p_result jsonb) returns text
language plpgsql volatile set search_path='' as $$
declare w private.aps_forecast_reliability_windows; p private.aps_forecast_reliability_plans;
  scope jsonb; now_at timestamptz:=clock_timestamp(); issue boolean;
begin
  select * into w from private.aps_forecast_reliability_windows
  where p_lease in(lease,issue_lease,observation_lease);
  if not found then return 'stale';end if;
  select * into p from private.aps_forecast_reliability_plans where plan_id=w.plan_id for update;
  if p.invalidated_at is not null then return 'stale';end if;
  scope:=p.plan->'scope';
  perform from private.aps_demand_analysis_work where (factory_id,product_id)=(p.factory_id,p.product_id) for update;
  if p.lineage is distinct from private.aps_forecast_reliability_lineage(p.factory_id,p.product_id,scope->>'source',scope->>'namespace') then
    perform private.aps_forecast_reliability_invalidate(p.plan_id,'sourceChanged');return 'stale';
  end if;
  select * into w from private.aps_forecast_reliability_windows
  where (plan_id,origin)=(w.plan_id,w.origin) for update;
  if p_lease=w.issue_lease then return case when p_result=w.issued then 'replayed' else 'stale' end;end if;
  if p_lease=w.observation_lease then return case when p_result=w.observation then 'replayed' else 'stale' end;end if;
  if w.lease is distinct from p_lease or w.lease_until<=now_at then return 'stale';end if;
  issue:=w.issued is null;
  if issue and now_at>=w.starts_at then
    p_result:=jsonb_build_object('state','insufficient','reason','prospectiveIssueMissed','planId',p.plan_id,'origin',w.origin);
  elsif p_result is null then
    update private.aps_forecast_reliability_windows set lease=null,lease_until=null,next_at=now_at+interval '1 minute'
      where (plan_id,origin)=(w.plan_id,w.origin);
    return 'retry';
  end if;
  if not coalesce(jsonb_typeof(p_result)='object' and p_result->>'planId'=p.plan_id and (p_result->>'origin')::date=w.origin and
    coalesce(p_result->'operational','false'::jsonb)='false'::jsonb and
    coalesce(p_result->'qualified','false'::jsonb)='false'::jsonb and
    (p_result->>'state'='insufficient' or issue and p_result->>'state'='issued' or
      not issue and p_result->>'state'='observed' and now_at>=w.outcome_at),false)
  then raise exception 'Invalid prospective evidence result' using errcode='22023';end if;
  if issue then
    update private.aps_forecast_reliability_windows set issued=p_result,issued_at=now_at,issue_lease=p_lease,
      next_at=case when p_result->>'state'='issued' then outcome_at end,lease=null,lease_until=null
      where (plan_id,origin)=(w.plan_id,w.origin);
    if p_result->>'state'='insufficient' then return 'insufficient';end if;
    return 'issued';
  end if;
  update private.aps_forecast_reliability_windows set observation=p_result,observed_at=now_at,observation_lease=p_lease,
    next_at=null,lease=null,lease_until=null where (plan_id,origin)=(w.plan_id,w.origin);
  return 'observed';
end$$;

revoke all on function private.aps_forecast_reliability_lineage(uuid,uuid,text,text),
  private.aps_forecast_reliability_freeze(jsonb),private.aps_forecast_reliability_invalidate(text,text),
  private.aps_forecast_reliability_claim(),private.aps_forecast_reliability_finish(uuid,jsonb)
  from public,anon,authenticated,service_role;

commit;
