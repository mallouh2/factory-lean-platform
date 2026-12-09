-- Linearize reliability completion after the acceptance locks are held.
begin;

create or replace function private.aps_forecast_reliability_finish(p_lease uuid,p_result jsonb) returns text
language plpgsql volatile set search_path='' as $$
declare w private.aps_forecast_reliability_windows; p private.aps_forecast_reliability_plans;
  scope jsonb; accepted_at timestamptz; issue boolean;
begin
  select * into w from private.aps_forecast_reliability_windows
  where p_lease in(lease,issue_lease,observation_lease);
  if not found then return 'stale';end if;
  select * into p from private.aps_forecast_reliability_plans where plan_id=w.plan_id for update;
  if not found or p.invalidated_at is not null then return 'stale';end if;
  scope:=p.plan->'scope';
  perform from private.aps_demand_analysis_work where (factory_id,product_id)=(p.factory_id,p.product_id) for update;
  if p.lineage is distinct from private.aps_forecast_reliability_lineage(p.factory_id,p.product_id,scope->>'source',scope->>'namespace') then
    perform private.aps_forecast_reliability_invalidate(p.plan_id,'sourceChanged');return 'stale';
  end if;
  -- Take the UPDATE relation lock now so it cannot wait after the deadline check.
  lock table private.aps_forecast_reliability_windows in row exclusive mode;
  select * into w from private.aps_forecast_reliability_windows
  where (plan_id,origin)=(w.plan_id,w.origin) for update;
  if not found then return 'stale';end if;
  if p_lease=w.issue_lease then return case when p_result=w.issued then 'replayed' else 'stale' end;end if;
  if p_lease=w.observation_lease then return case when p_result=w.observation then 'replayed' else 'stale' end;end if;

  accepted_at:=clock_timestamp();
  if w.lease is distinct from p_lease or w.lease_until<=accepted_at then return 'stale';end if;
  issue:=w.issued is null;
  if issue and accepted_at>=w.starts_at then
    -- Retire the missed window without storing a result or an acceptance receipt.
    update private.aps_forecast_reliability_windows set lease=null,lease_until=null,next_at=null
      where (plan_id,origin)=(w.plan_id,w.origin);
    return 'stale';
  elsif p_result is null then
    update private.aps_forecast_reliability_windows set lease=null,lease_until=null,next_at=accepted_at+interval '1 minute'
      where (plan_id,origin)=(w.plan_id,w.origin);
    return 'retry';
  end if;
  if not coalesce(jsonb_typeof(p_result)='object' and p_result->>'planId'=p.plan_id and (p_result->>'origin')::date=w.origin and
    coalesce(p_result->'operational','false'::jsonb)='false'::jsonb and
    coalesce(p_result->'qualified','false'::jsonb)='false'::jsonb and
    (p_result->>'state'='insufficient' or issue and p_result->>'state'='issued' or
      not issue and p_result->>'state'='observed' and accepted_at>=w.outcome_at),false)
  then raise exception 'Invalid prospective evidence result' using errcode='22023';end if;
  if issue then
    update private.aps_forecast_reliability_windows set issued=p_result,issued_at=accepted_at,issue_lease=p_lease,
      next_at=case when p_result->>'state'='issued' then outcome_at end,lease=null,lease_until=null
      where (plan_id,origin)=(w.plan_id,w.origin);
    if p_result->>'state'='insufficient' then return 'insufficient';end if;
    return 'issued';
  end if;
  update private.aps_forecast_reliability_windows set observation=p_result,observed_at=accepted_at,observation_lease=p_lease,
    next_at=null,lease=null,lease_until=null where (plan_id,origin)=(w.plan_id,w.origin);
  return 'observed';
end$$;

commit;
