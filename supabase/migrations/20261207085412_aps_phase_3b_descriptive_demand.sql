begin;

create table private.aps_demand_analysis_work (
  factory_id uuid not null references public.factories(id),
  product_id uuid not null,
  revision bigint not null default 1,
  evidence_changed_at timestamptz not null default clock_timestamp(),
  ready_at timestamptz not null default clock_timestamp(),
  lease uuid unique,
  lease_until timestamptz,
  primary key(factory_id,product_id),
  check ((lease is null)=(lease_until is null))
);
create index aps_demand_analysis_work_ready on private.aps_demand_analysis_work(ready_at,factory_id,product_id);

create table private.aps_demand_analysis_versions (
  factory_id uuid not null,
  product_id uuid not null,
  revision bigint not null,
  lease uuid not null unique,
  source_digest text check (source_digest ~ '^[a-f0-9]{64}$'),
  captured_at timestamptz not null,
  completed_at timestamptz not null default clock_timestamp(),
  analysis jsonb not null check (jsonb_typeof(analysis)='object' and octet_length(analysis::text)<=1048576),
  primary key(factory_id,product_id,revision),
  foreign key (factory_id,product_id) references private.aps_demand_analysis_work(factory_id,product_id),
  check (coalesce(analysis->>'state' in ('collecting','insufficient','incomplete','available'),false)),
  check (source_digest is not null or analysis->>'state'='incomplete')
);
alter table private.aps_demand_analysis_work enable row level security;
alter table private.aps_demand_analysis_versions enable row level security;
revoke all on private.aps_demand_analysis_work,private.aps_demand_analysis_versions from public,anon,authenticated,service_role;

create function private.aps_demand_analysis_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare f uuid; affected uuid[];
begin
  if tg_table_name='fulfillment_commands' then
    f:=new.factory_id;
    select array_agg(distinct l.product_id) into affected from public.sales_order_lines l
    where (l.factory_id,l.order_id)=(f,new.result_id);
  elsif tg_table_name='aps_demand_import_decisions' then
    f:=new.factory_id;
    select array_agg(distinct r.product) into affected from private.aps_demand_import_rows r
    where (r.factory_id,r.batch_id)=(f,new.batch_id);
  elsif tg_table_name='finished_goods_movements' then
    f:=new.factory_id;
    affected:=array[new.product_id];
  elsif tg_table_name='products' then
    f:=new.factory_id;
    select array_agg(w.product_id) into affected from private.aps_demand_analysis_work w
    where (w.factory_id,w.product_id)=(f,new.id);
  else
    f:=new.id;
    select array_agg(w.product_id) into affected from private.aps_demand_analysis_work w where w.factory_id=f;
  end if;
  insert into private.aps_demand_analysis_work as w(factory_id,product_id)
  select p.factory_id,p.id from public.products p where p.factory_id=f and p.id=any(affected)
    and p.stage='finished' and p.product_kind='FINISHED_PRODUCT' order by p.id
  on conflict (factory_id,product_id) do update set revision=w.revision+1,evidence_changed_at=clock_timestamp(),
    ready_at=clock_timestamp(),lease=null,lease_until=null;
  return null;
end$$;

create trigger aps_demand_analysis_sales after insert on public.fulfillment_commands for each row
  when (new.operation in ('create','approve','change')) execute function private.aps_demand_analysis_changed();
create trigger aps_demand_analysis_import after insert on private.aps_demand_import_decisions for each row
  execute function private.aps_demand_analysis_changed();
create trigger aps_demand_analysis_dispatch after insert on public.finished_goods_movements for each row
  when (new.kind='dispatch' and new.sales_line_id is not null) execute function private.aps_demand_analysis_changed();
create trigger aps_demand_analysis_calendar after update of timezone on public.factories for each row
  when (new.timezone is distinct from old.timezone) execute function private.aps_demand_analysis_changed();
create trigger aps_demand_analysis_product after update of stock_unit,stage,product_kind on public.products for each row
  when ((new.stock_unit,new.stage,new.product_kind) is distinct from (old.stock_unit,old.stage,old.product_kind))
  execute function private.aps_demand_analysis_changed();

-- Seed existing evidence once. An empty product remains in evidence collection.
insert into private.aps_demand_analysis_work(factory_id,product_id)
select p.factory_id,p.id from (
  select l.factory_id,l.product_id from public.sales_order_lines l
  join public.fulfillment_commands c on (c.factory_id,c.result_id,c.operation)=(l.factory_id,l.order_id,'approve')
  union
  select r.factory_id,r.product from private.aps_demand_import_rows r
) evidence join public.products p on (p.factory_id,p.id)=(evidence.factory_id,evidence.product_id)
where p.stage='finished' and p.product_kind='FINISHED_PRODUCT';

-- The canonical worker calls these private routines on its guarded local connection.
create function private.aps_demand_analysis_claim() returns jsonb
language sql volatile set search_path='' as $$
  with candidate as (
    select w.factory_id,w.product_id,p.stock_unit unit from private.aps_demand_analysis_work w
    join public.products p on (p.factory_id,p.id)=(w.factory_id,w.product_id)
    where p.stage='finished' and p.product_kind='FINISHED_PRODUCT'
      and w.ready_at<=statement_timestamp() and (w.lease is null or w.lease_until<=statement_timestamp())
    order by w.ready_at,w.factory_id,w.product_id limit 1 for update of w skip locked
  ), claimed as (
    update private.aps_demand_analysis_work w set lease=gen_random_uuid(),lease_until=statement_timestamp()+interval '2 minutes',
      revision=w.revision+case when exists(select from private.aps_demand_analysis_versions v
        where (v.factory_id,v.product_id,v.revision)=(w.factory_id,w.product_id,w.revision)) then 1 else 0 end
    from candidate c where (w.factory_id,w.product_id)=(c.factory_id,c.product_id)
    returning w.factory_id,w.product_id,w.lease,c.unit,w.revision
  ) select to_jsonb(claimed) from claimed;
$$;

create function private.aps_demand_analysis_finish(p_lease uuid,p_digest text,p_as_of timestamptz,p_analysis jsonb)
returns text language plpgsql volatile set search_path='' as $$
declare job private.aps_demand_analysis_work; zone text; next_week timestamptz;
begin
  select * into job from private.aps_demand_analysis_work where lease=p_lease for update;
  if not found or job.lease_until<=clock_timestamp() then
    return case when exists(select from private.aps_demand_analysis_versions v where v.lease=p_lease
      and v.source_digest is not distinct from p_digest and v.captured_at=p_as_of and v.analysis=p_analysis)
      then 'replayed' else 'stale' end;
  end if;
  if p_analysis is null then
    update private.aps_demand_analysis_work set ready_at=clock_timestamp()+interval '1 minute',lease=null,lease_until=null
    where (factory_id,product_id)=(job.factory_id,job.product_id);
    return 'retry';
  end if;
  if p_as_of is null or p_as_of<job.evidence_changed_at or p_as_of>clock_timestamp() then
    raise exception 'Invalid demand analysis origin' using errcode='22023';
  end if;
  select coalesce(f.timezone,'UTC') into zone from public.factories f where f.id=job.factory_id;
  next_week:=(date_trunc('week',p_as_of at time zone zone)+interval '1 week') at time zone zone;
  insert into private.aps_demand_analysis_versions(factory_id,product_id,revision,lease,source_digest,captured_at,analysis)
  values(job.factory_id,job.product_id,job.revision,p_lease,p_digest,p_as_of,p_analysis);
  update private.aps_demand_analysis_work set ready_at=next_week,lease=null,lease_until=null
  where (factory_id,product_id)=(job.factory_id,job.product_id);
  return 'stored';
end$$;

create function private.aps_demand_analysis_read(p_factory uuid,p_product uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare payload jsonb;
begin
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'sales_orders','view');
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501';end if;
  with status as (
    select p.id, p.stock_unit unit, coalesce(f.timezone,'UTC') zone, w.revision, w.evidence_changed_at,
      v.completed_at, v.source_digest, v.captured_at,
      coalesce((v.analysis#>>'{coverage,verified}')::integer<(v.analysis#>>'{coverage,closed}')::integer,false)
        and v.revision=w.revision and w.ready_at>statement_timestamp() has_gaps,
      case when p_product is not null then (select h.completed_at from private.aps_demand_analysis_versions h
        where (h.factory_id,h.product_id)=(w.factory_id,w.product_id) and h.analysis->>'state'<>'incomplete'
        order by h.revision desc limit 1) end last_successful_at,
      case when w.revision is null then 'collecting'
        when v.revision is distinct from w.revision or w.ready_at<=statement_timestamp() then
          case when v.revision is null then 'pending' else 'stale' end
        else v.analysis->>'state' end state,
      case when p_product is not null and v.revision=w.revision and w.ready_at>statement_timestamp()
        then v.analysis end analysis
    from public.products p join public.factories f on f.id=p.factory_id
    left join private.aps_demand_analysis_work w on (w.factory_id,w.product_id)=(p.factory_id,p.id)
    left join lateral (select h.* from private.aps_demand_analysis_versions h
      where (h.factory_id,h.product_id)=(w.factory_id,w.product_id) order by h.revision desc limit 1) v on true
    where p.factory_id=p_factory and (p_product is null or p.id=p_product)
      and p.stage='finished' and p.product_kind='FINISHED_PRODUCT'
  ) select case when p_product is null then (select jsonb_build_object('products',
    coalesce(jsonb_agg(jsonb_build_object('id',id,'state',state,'has_gaps',has_gaps) order by id),'[]')) from status)
    else (select to_jsonb(s) from status s) end into payload;
  return payload;
end$$;

create function public.aps_demand_analysis_read(p_factory uuid,p_product uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.aps_demand_analysis_read(p_factory,p_product);
$$;

revoke all on function private.aps_demand_analysis_changed(),private.aps_demand_analysis_claim(),
  private.aps_demand_analysis_finish(uuid,text,timestamptz,jsonb),private.aps_demand_analysis_read(uuid,uuid),
  public.aps_demand_analysis_read(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.aps_demand_analysis_read(uuid,uuid),public.aps_demand_analysis_read(uuid,uuid) to authenticated;

commit;
