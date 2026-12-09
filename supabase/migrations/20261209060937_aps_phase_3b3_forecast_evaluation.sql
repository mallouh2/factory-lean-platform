-- Private experimental results only. Reuse the authoritative descriptive work
-- revision, including its source invalidation and factory/product scope.
begin;

create table private.aps_demand_forecast_evaluations (
  factory_id uuid not null,
  product_id uuid not null,
  revision bigint not null,
  evaluator text not null default 'matched-rolling-origin-v1',
  ready_at timestamptz not null default clock_timestamp(),
  lease uuid unique,
  lease_until timestamptz,
  result jsonb,
  completed_at timestamptz,
  primary key (factory_id,product_id,revision,evaluator),
  foreign key (factory_id,product_id,revision)
    references private.aps_demand_analysis_versions(factory_id,product_id,revision),
  check ((completed_at is null)=(result is null)),
  check (result is null or
    (coalesce(jsonb_typeof(result)='object' and result->>'version'=evaluator and
      result->'qualified'='false'::jsonb and result->'operational'='false'::jsonb,false)
      and octet_length(result::text)<=524288))
);
alter table private.aps_demand_forecast_evaluations enable row level security;
revoke all on private.aps_demand_forecast_evaluations from public,anon,authenticated,service_role;
create index aps_demand_forecast_ready on private.aps_demand_forecast_evaluations(ready_at)
  where completed_at is null;

create function private.aps_demand_forecast_enqueue() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into private.aps_demand_forecast_evaluations(factory_id,product_id,revision)
  values(new.factory_id,new.product_id,new.revision) on conflict do nothing;
  return null;
end$$;

create trigger aps_demand_forecast_enqueue after insert on private.aps_demand_analysis_versions
for each row execute function private.aps_demand_forecast_enqueue();

create function private.aps_demand_forecast_claim() returns jsonb
language sql volatile set search_path='' as $$
  with candidate as (
    select j.factory_id,j.product_id,j.revision,j.evaluator,v.captured_at,v.source_digest,
      v.analysis->>'unit' unit,v.analysis->>'zone' zone,
      coalesce((v.analysis#>>'{coverage,verified}')::integer,0) native_verified
    from private.aps_demand_forecast_evaluations j
    join private.aps_demand_analysis_work w using (factory_id,product_id,revision)
    join private.aps_demand_analysis_versions v using (factory_id,product_id,revision)
    where j.evaluator='matched-rolling-origin-v1' and j.completed_at is null
      and j.ready_at<=statement_timestamp()
      and (j.lease_until is null or j.lease_until<=statement_timestamp())
    order by j.ready_at,j.factory_id,j.product_id
    limit 1 for update of j skip locked
  ), claimed as (
    update private.aps_demand_forecast_evaluations j
    set lease=gen_random_uuid(),lease_until=statement_timestamp()+interval '2 minutes'
    from candidate c where (j.factory_id,j.product_id,j.revision,j.evaluator)=(c.factory_id,c.product_id,c.revision,c.evaluator)
    returning c.*,j.lease
  ) select to_jsonb(claimed) from claimed;
$$;

create function private.aps_demand_forecast_finish(p_lease uuid,p_result jsonb) returns text
language plpgsql volatile set search_path='' as $$
declare job private.aps_demand_forecast_evaluations; current_revision bigint;
begin
  select * into job from private.aps_demand_forecast_evaluations where lease=p_lease;
  if not found then return 'stale'; end if;
  -- Same lock order as descriptive publication and its enqueue trigger.
  select w.revision into current_revision from private.aps_demand_analysis_work w
  where (w.factory_id,w.product_id)=(job.factory_id,job.product_id) for update;
  select * into job from private.aps_demand_forecast_evaluations where lease=p_lease for update;
  if not found or current_revision is distinct from job.revision then return 'stale'; end if;
  if job.completed_at is not null then
    return case when p_result=job.result then 'replayed' else 'stale' end;
  end if;
  if job.lease_until<=clock_timestamp() then return 'stale'; end if;
  if p_result is null then
    update private.aps_demand_forecast_evaluations set lease=null,lease_until=null,
      ready_at=clock_timestamp()+interval '1 minute' where lease=p_lease;
    return 'retry';
  end if;
  if p_result->>'sourceRevision' is distinct from job.revision::text or
    p_result->>'sourceDigest' is distinct from (select v.source_digest from private.aps_demand_analysis_versions v
      where (v.factory_id,v.product_id,v.revision)=(job.factory_id,job.product_id,job.revision)) then
    raise exception 'Forecast source revision mismatch' using errcode='22023';
  end if;
  update private.aps_demand_forecast_evaluations set result=p_result,completed_at=clock_timestamp(),lease_until=null
  where lease=p_lease;
  return 'stored';
end$$;

revoke all on function private.aps_demand_forecast_enqueue(),
  private.aps_demand_forecast_claim(),private.aps_demand_forecast_finish(uuid,jsonb)
  from public,anon,authenticated,service_role;

commit;
