begin;

create table private.aps_demand_coverage_decisions (
  factory_id uuid not null references public.factories(id),
  revision bigint not null,
  request_id uuid not null,
  action text not null check (action in ('native_only','all_recorded','other_channels','withdrawn','interrupted','suspected','cleared')),
  effective_on date not null,
  through_on date,
  incident_id uuid,
  zone text not null,
  reason text not null check (char_length(reason) between 1 and 500),
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(factory_id,revision), unique(factory_id,request_id),
  check ((action in ('interrupted','suspected','cleared'))=(incident_id is not null)),
  check (through_on is null or (incident_id is not null and through_on>=effective_on))
);
alter table private.aps_demand_coverage_decisions enable row level security;
revoke all on private.aps_demand_coverage_decisions from public,anon,authenticated,service_role;

alter table private.aps_demand_analysis_work add column coverage_eligible_at timestamptz;

create function private.aps_demand_coverage_admin(p_factory uuid) returns void
language plpgsql stable set search_path='' as $$begin
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'sales_orders','view');
  perform private.require_permission(p_factory,'sales_orders','approve');
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501';end if;
end$$;

create function private.aps_demand_coverage_read(p_factory uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$begin
  perform private.aps_demand_coverage_admin(p_factory);
  return jsonb_build_object('revision',coalesce((select max(revision)::text from private.aps_demand_coverage_decisions
    where factory_id=p_factory),'0'),'decisions',coalesce((select jsonb_agg(to_jsonb(d)-'factory_id' order by d.revision desc)
    from (select * from private.aps_demand_coverage_decisions where factory_id=p_factory order by revision desc limit 25) d),'[]'),
    'incidents',coalesce((select jsonb_agg(to_jsonb(i)-'factory_id' order by i.revision desc) from (
      select distinct on (incident_id) * from private.aps_demand_coverage_decisions where factory_id=p_factory
        and incident_id is not null order by incident_id,revision desc) i),'[]'));
end$$;

create function private.aps_demand_coverage_decide(p_factory uuid,p_request uuid,p_expected bigint,p_action text,
  p_effective date,p_through date,p_incident uuid,p_reason text) returns text
language plpgsql security definer set search_path='' as $$
declare head bigint; today date; factory_zone text; prior private.aps_demand_coverage_decisions; incident uuid;
begin
  perform private.aps_demand_coverage_admin(p_factory);
  perform pg_advisory_xact_lock(hashtextextended('aps-demand-coverage:'||p_factory::text,0));
  select coalesce(timezone,'UTC') into factory_zone from public.factories where id=p_factory;
  today:=(clock_timestamp() at time zone factory_zone)::date;
  incident:=case when p_action in ('interrupted','suspected','cleared') then coalesce(p_incident,p_request) end;
  select * into prior from private.aps_demand_coverage_decisions where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (prior.actor_id,prior.action,prior.effective_on,prior.through_on,prior.incident_id,prior.reason)
      is distinct from (auth.uid(),p_action,p_effective,p_through,incident,btrim(p_reason))
      then raise exception 'historyReviewChanged' using errcode='40001';end if;
    return prior.revision::text;
  end if;

  if p_request is null or p_action is null or p_action not in
      ('native_only','all_recorded','other_channels','withdrawn','interrupted','suspected','cleared')
    or p_effective is null or not isfinite(p_effective) or (p_through is not null and not isfinite(p_through))
    or p_reason is null or char_length(btrim(p_reason)) not between 1 and 500
    or (p_action in ('native_only','all_recorded') and p_effective<=today)
    or (incident is null and (p_through is not null or p_incident is not null))
    or (p_through is not null and p_through<p_effective)
    or (p_action='cleared' and p_incident is null)
    or (p_incident is not null and not exists(select from private.aps_demand_coverage_decisions
      where (factory_id,incident_id)=(p_factory,p_incident)))
  then raise exception 'demandCoverageInvalid' using errcode='22023';end if;

  if p_action='cleared' then
    select * into prior from private.aps_demand_coverage_decisions where (factory_id,incident_id)=(p_factory,p_incident)
      order by revision desc limit 1;
    if (p_effective,p_through) is distinct from (prior.effective_on,prior.through_on) then
      raise exception 'demandCoverageInvalid' using errcode='22023';
    end if;
  end if;

  select coalesce(max(revision),0) into head from private.aps_demand_coverage_decisions where factory_id=p_factory;
  if head is distinct from p_expected then raise exception 'historyReviewChanged' using errcode='40001';end if;
  insert into private.aps_demand_coverage_decisions(factory_id,revision,request_id,action,effective_on,through_on,incident_id,zone,reason,actor_id)
    values(p_factory,head+1,p_request,p_action,p_effective,p_through,incident,factory_zone,btrim(p_reason),auth.uid());
  insert into private.aps_demand_analysis_work as w(factory_id,product_id)
    select factory_id,id from public.products where factory_id=p_factory and stage='finished'
      and product_kind='FINISHED_PRODUCT' order by id
    on conflict(factory_id,product_id) do update set revision=w.revision+1,
      evidence_changed_at=clock_timestamp(),ready_at=clock_timestamp(),lease=null,lease_until=null;
  return (head+1)::text;
end$$;

create function private.aps_demand_coverage_product() returns trigger
language plpgsql security definer set search_path='' as $$begin
  if tg_op='UPDATE' then
    if (new.stage,new.product_kind,new.stock_unit) is distinct from (old.stage,old.product_kind,old.stock_unit) then
      update private.aps_demand_analysis_work set coverage_eligible_at=clock_timestamp()
      where (factory_id,product_id)=(new.factory_id,new.id);
    end if;
  end if;
  if new.stage='finished' and new.product_kind='FINISHED_PRODUCT' then
    insert into private.aps_demand_analysis_work(factory_id,product_id,coverage_eligible_at)
      values(new.factory_id,new.id,case when tg_op='UPDATE' then clock_timestamp() end)
      on conflict(factory_id,product_id) do nothing;
  end if;
  return null;
end$$;

create trigger aps_demand_coverage_product after insert or update of stage,product_kind,stock_unit on public.products
  for each row execute function private.aps_demand_coverage_product();

create function public.aps_demand_coverage_read(p_factory uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select private.aps_demand_coverage_read(p_factory)$$;

create function public.aps_demand_coverage_decide(p_factory uuid,p_request uuid,p_expected bigint,p_action text,
  p_effective date,p_through date,p_incident uuid,p_reason text) returns text
language sql security invoker set search_path='' as $$
  select private.aps_demand_coverage_decide(p_factory,p_request,p_expected,p_action,p_effective,p_through,p_incident,p_reason)
$$;

revoke all on function private.aps_demand_coverage_admin(uuid),private.aps_demand_coverage_product(),
  private.aps_demand_coverage_read(uuid),public.aps_demand_coverage_read(uuid),
  private.aps_demand_coverage_decide(uuid,uuid,bigint,text,date,date,uuid,text),
  public.aps_demand_coverage_decide(uuid,uuid,bigint,text,date,date,uuid,text) from public,anon,authenticated,service_role;
grant execute on function private.aps_demand_coverage_read(uuid),public.aps_demand_coverage_read(uuid),
  private.aps_demand_coverage_decide(uuid,uuid,bigint,text,date,date,uuid,text),
  public.aps_demand_coverage_decide(uuid,uuid,bigint,text,date,date,uuid,text) to authenticated;

-- Reconstruct existing analytics under the corrected date basis. Authority is left unset.
update private.aps_demand_analysis_work set revision=revision+1,ready_at=clock_timestamp(),lease=null,lease_until=null;

commit;
