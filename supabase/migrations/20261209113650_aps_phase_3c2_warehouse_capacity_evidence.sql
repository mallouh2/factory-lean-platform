begin;

create table private.aps_capacity_revisions (
  factory_id uuid not null,
  warehouse_id uuid not null,
  revision integer not null check (revision > 0),
  request_id uuid not null,
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null,
  effective_at timestamptz not null,
  state text not null check (state in ('draft','approved')),
  reason text not null,
  evidence jsonb not null,
  primary key (factory_id,warehouse_id,revision),
  unique (factory_id,request_id),
  foreign key (factory_id,warehouse_id) references public.factory_warehouses(factory_id,id)
);
create index aps_capacity_approved_effective on private.aps_capacity_revisions
  (factory_id,warehouse_id,effective_at desc) where state='approved';

create table private.aps_capacity_attributions (
  factory_id uuid not null,
  warehouse_id uuid not null,
  movement_id uuid not null,
  ledger text not null check (ledger in ('finished','raw')),
  revision integer not null check (revision > 0),
  request_id uuid not null,
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null,
  evidence jsonb not null,
  primary key (factory_id,ledger,movement_id,revision),
  unique (factory_id,request_id),
  foreign key (factory_id,warehouse_id) references public.factory_warehouses(factory_id,id)
);
alter table private.aps_capacity_revisions enable row level security;
alter table private.aps_capacity_attributions enable row level security;
revoke all on private.aps_capacity_revisions,private.aps_capacity_attributions from public,anon,authenticated,service_role;
create trigger immutable before update or delete on private.aps_capacity_revisions
  for each row execute function private.manufactured_output_immutable();
create trigger immutable before update or delete on private.aps_capacity_attributions
  for each row execute function private.manufactured_output_immutable();

create function private.aps_capacity_text(v text, max_length integer) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(length(btrim(v)) between 1 and max_length,false)
$$;
create function private.aps_capacity_decimal(v text, positive boolean default false) returns boolean
language sql immutable set search_path='' as $$
  select case when v ~ '^[0-9]{1,18}([.][0-9]{1,6})?$' then not positive or v::numeric>0 else false end
$$;
create function private.aps_capacity_unit(f uuid, item uuid) returns text
language sql stable set search_path='' as $$
  select stock_unit from public.products where factory_id=f and id=item
  union all select unit from public.materials where factory_id=f and id=item
$$;

-- Source identity, product, unit, signed quantity and posting time come from the
-- original operational ledgers. A pooled dispatch has no destination or origin here.
create function private.aps_capacity_movements(f uuid)
returns table(ledger text, movement uuid, item uuid, unit text, quantity text, kind text, warehouse uuid, posted_at timestamptz)
language sql stable set search_path='' as $$
  select 'finished',m.id,m.product_id,m.unit,abs(m.stock_delta)::text,
    case when m.kind='opening_balance' then 'opening_reference' when m.stock_delta>0 then 'receipt' else 'departure' end,
    coalesce(r.warehouse_id,s.warehouse_id),coalesce(r.created_at,s.created_at,m.created_at)
  from public.finished_goods_movements m
  left join private.receipt_warehouses r on (r.factory_id,r.movement_id)=(m.factory_id,m.id)
  left join private.stock_receipt_warehouses s on (s.factory_id,s.movement_id)=(m.factory_id,m.id)
  where m.factory_id=f and ((m.stock_delta>0 and coalesce(r.warehouse_id,s.warehouse_id) is not null)
    or (m.stock_delta<0 and m.kind='dispatch' and m.sales_line_id is not null))
  union all
  select 'raw',m.id,m.material_id,m.unit,m.quantity::text,
    case when m.kind='opening_balance' then 'opening_reference' else 'receipt' end,r.warehouse_id,r.created_at
  from public.inventory_transactions m join private.stock_receipt_warehouses r
    on (r.factory_id,r.movement_id)=(m.factory_id,m.id)
  where m.factory_id=f and m.quantity>0
  union all
  select 'raw',m.id,m.material_id,m.unit,m.quantity::text,'receipt',h.warehouse_id,r.created_at
  from private.material_return_events r
  join private.material_returns h on (h.factory_id,h.id)=(r.factory_id,r.return_id)
  join public.inventory_transactions m on (m.factory_id,m.id)=(r.factory_id,r.movement_id)
  where r.factory_id=f and r.operation='RECEIVE' and m.kind='material_return' and m.quantity>0
  union all
  select 'raw',m.id,m.material_id,m.unit,abs(m.quantity)::text,'departure',null::uuid,m.created_at
  from public.inventory_transactions m where m.factory_id=f and m.kind='material_issue' and m.quantity<0
$$;

create function private.aps_capacity_validate(f uuid,w uuid,e jsonb,approving boolean) returns void
language plpgsql stable set search_path='' as $$
declare s jsonb:=e->'scope'; limits jsonb:=e->'limits'; conversions jsonb:=e->'conversions';
  opening jsonb:=e->'opening'; r jsonb; c jsonb;
begin
  if jsonb_typeof(e) is distinct from 'object' or octet_length(e::text)>65536
    or jsonb_typeof(s) is distinct from 'object'
    or jsonb_typeof(s->'kind') is distinct from 'string'
    or not coalesce(s->>'kind' in ('warehouse','zone'),false)
    or (s ? 'name' and jsonb_typeof(s->'name') is distinct from 'string')
    or (s->>'kind'='zone' and not private.aps_capacity_text(s->>'name',100))
    or jsonb_typeof(limits) is distinct from 'array' or jsonb_array_length(limits)>20
    or jsonb_typeof(conversions) is distinct from 'array' or jsonb_array_length(conversions)>120
    or (approving and jsonb_array_length(limits)=0) then raise exception 'capacity_invalid'; end if;

  if exists(select 1 from jsonb_array_elements(limits) x group by x->>'id' having count(*)>1)
     or exists(select 1 from jsonb_array_elements(limits) x group by x->>'dimension',x->>'product' having count(*)>1)
     or exists(select 1 from jsonb_array_elements(conversions) x group by x->>'constraint',x->>'product',x->>'packaging' having count(*)>1)
     then raise exception 'capacity_duplicate'; end if;
  for r in select value from jsonb_array_elements(limits) loop
    if exists(select from unnest(array['id','source','dimension','unit','value']) as key
        where jsonb_typeof(r->key) is distinct from 'string')
      or (r ? 'product' and jsonb_typeof(r->'product') is distinct from 'string')
      or not private.aps_capacity_text(r->>'id',100) or not private.aps_capacity_text(r->>'source',240)
      or not private.aps_capacity_decimal(r->>'value')
      or not coalesce(case r->>'dimension'
        when 'mass' then r->>'unit'='kg' when 'volume' then r->>'unit'='m3'
        when 'area' then r->>'unit'='m2' when 'positions' then r->>'unit'='position' and r->>'value' ~ '^[0-9]+$'
        when 'product-quantity' then r->>'unit'=private.aps_capacity_unit(f,(r->>'product')::uuid) else false end,false)
      or (r->>'dimension'<>'product-quantity' and r->>'product' is not null)
      then raise exception 'capacity_limit'; end if;
  end loop;
  for r in select value from jsonb_array_elements(conversions) loop
    select x into c from jsonb_array_elements(limits) x where x->>'id'=r->>'constraint';
    if c is null or exists(select from unnest(array['constraint','product','unit','packaging','source']) as key
        where jsonb_typeof(r->key) is distinct from 'string')
      or not private.aps_capacity_text(r->>'source',240)
      or not private.aps_capacity_text(r->>'packaging',100)
      or (r ? 'nativeReceipt' and jsonb_typeof(r->'nativeReceipt') is distinct from 'boolean')
      or (r->>'nativeReceipt'='true' and (s->>'kind'<>'warehouse' or c->>'dimension'='positions'))
      or r->>'unit' is null or r->>'unit' is distinct from private.aps_capacity_unit(f,(r->>'product')::uuid)
      or (c->>'product' is not null and c->>'product' is distinct from r->>'product')
      or not coalesce(case when c->>'dimension'='positions' then
        jsonb_typeof(r->'unitsPerPackage')='string' and jsonb_typeof(r->'positionsPerPackage')='string'
        and jsonb_typeof(r->'stackingRule')='string' and not (r ? 'factor')
        and private.aps_capacity_decimal(r->>'unitsPerPackage',true)
        and r->>'positionsPerPackage' ~ '^[1-9][0-9]{0,17}$'
        and private.aps_capacity_text(r->>'stackingRule',240)
      else jsonb_typeof(r->'factor')='string' and not (r ?| array['unitsPerPackage','positionsPerPackage','stackingRule'])
        and private.aps_capacity_decimal(r->>'factor',true)
        and (c->>'dimension'<>'product-quantity' or (r->>'factor')::numeric=1)
      end,false) then raise exception 'capacity_conversion'; end if;
  end loop;
  if opening is null or opening='null'::jsonb then return; end if;
  if jsonb_typeof(opening) is distinct from 'object'
    or jsonb_typeof(opening->'reference') is distinct from 'string'
    or jsonb_typeof(opening->'at') is distinct from 'string'
    or (opening ? 'differences' and jsonb_typeof(opening->'differences') is distinct from 'string')
    or not private.aps_capacity_text(opening->>'reference',240)
    or jsonb_typeof(opening->'complete') is distinct from 'boolean'
    or not coalesce(opening->>'at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[.]\d{3}Z$',false)
    or (opening->>'at')::timestamptz>statement_timestamp()
    or jsonb_typeof(opening->'loads') is distinct from 'array' or jsonb_array_length(opening->'loads')>240
    or (opening->>'complete'='true' and coalesce(btrim(opening->>'differences'),'')<>'')
    or (opening->>'complete'='false' and not private.aps_capacity_text(opening->>'differences',1000))
    then raise exception 'capacity_opening'; end if;
  if exists(select 1 from jsonb_array_elements(opening->'loads') x group by x->>'id' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(opening->'loads') x group by lower(btrim(x->>'label')) having count(*)>1)
    or exists(select 1 from jsonb_array_elements(opening->'loads') x where x->>'movement' is not null
      group by x->>'ledger',x->>'movement' having count(*)>1)
    then raise exception 'capacity_duplicate'; end if;
  for r in select value from jsonb_array_elements(opening->'loads') loop
    if exists(select from unnest(array['id','label','product','unit','quantity','kind','packaging','source']) as key
        where jsonb_typeof(r->key) is distinct from 'string')
      or (r ? 'movement' and (jsonb_typeof(r->'movement') is distinct from 'string'
        or jsonb_typeof(r->'ledger') is distinct from 'string'))
      or not private.aps_capacity_text(r->>'id',100) or not private.aps_capacity_text(r->>'label',100)
      or not private.aps_capacity_text(r->>'source',240)
      or not private.aps_capacity_text(r->>'packaging',100) or not private.aps_capacity_decimal(r->>'quantity',true)
      or not coalesce(r->>'kind' in ('finished','raw','wip','staging','held'),false)
      or r->>'unit' is null or r->>'unit' is distinct from private.aps_capacity_unit(f,(r->>'product')::uuid)
      or (r->>'movement' is not null and not exists(select from private.aps_capacity_movements(f) m
        where m.movement=(r->>'movement')::uuid and m.ledger=r->>'ledger' and m.warehouse=w
          and m.item=(r->>'product')::uuid and m.unit=r->>'unit' and m.kind in ('receipt','opening_reference')
          and m.posted_at<=(opening->>'at')::timestamptz))
      then raise exception 'capacity_opening_load'; end if;
  end loop;
end$$;

create function public.aps_capacity_read(factory uuid, warehouse uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare edit boolean; review boolean; head private.aps_capacity_revisions; active private.aps_capacity_revisions; native jsonb; storage_class text;
begin
  perform private.require_permission(factory,'factory','view');
  edit:=private.has_permission(factory,'settings','edit') and private.has_permission(factory,'warehouse','view');
  review:=private.has_permission(factory,'settings','approve') and private.has_permission(factory,'warehouse','view');
  select w.storage_class into storage_class from public.factory_warehouses w where w.factory_id=factory and w.id=warehouse and w.active;
  if not private.has_permission(factory,'warehouse','view') or storage_class is null
    then raise exception 'permission_denied' using errcode='42501'; end if;
  select * into head from private.aps_capacity_revisions r where (r.factory_id,r.warehouse_id)=(factory,warehouse) order by r.revision desc limit 1;
  select * into active from private.aps_capacity_revisions r where (r.factory_id,r.warehouse_id)=(factory,warehouse)
    and r.state='approved' and r.effective_at<=statement_timestamp() order by r.effective_at desc limit 1;
  select coalesce(jsonb_agg(to_jsonb(m) order by m.posted_at desc,m.ledger,m.movement),'[]') into native from (
    select n.*,a.warehouse_id as attributed_warehouse,a.revision as attribution_revision,a.evidence as attribution,a.recorded_at as attribution_at
    from private.aps_capacity_movements(factory) n
    left join lateral (select * from private.aps_capacity_attributions ar
      where (ar.factory_id,ar.ledger,ar.movement_id)=(factory,n.ledger,n.movement) order by ar.revision desc limit 1) a on true
    where coalesce(a.warehouse_id,n.warehouse,aps_capacity_read.warehouse)=aps_capacity_read.warehouse
      and (n.warehouse is not null or (n.ledger='raw' and storage_class='RAW') or (n.ledger='finished' and storage_class='FINISHED'))
      and (edit or review or active.revision is not null)
    order by n.posted_at desc,n.ledger,n.movement limit 301
  ) m;
  return jsonb_build_object('canEdit',edit,'canApprove',review,'asOf',statement_timestamp(),
    'head',case when (edit or review) and head.revision is not null then to_jsonb(head) end,
    'approved',case when active.revision is not null then to_jsonb(active) end,
    'movements',native,'truncated',jsonb_array_length(native)>300);
end$$;

create function public.aps_capacity_configure(factory uuid, warehouse uuid, operation text, expected integer,
  effective timestamptz, evidence jsonb, reason text, request uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare prior private.aps_capacity_revisions; head private.aps_capacity_revisions; row private.aps_capacity_revisions; action text;
begin
  perform private.require_permission(factory,'factory','view');
  perform private.require_permission(factory,'warehouse','view');
  if operation is null or operation not in ('draft','approve') or expected is null or expected<0 or request is null
    or not private.aps_capacity_text(reason,240) then raise exception 'capacity_invalid'; end if;
  action:=case when operation='draft' then 'edit' else 'approve' end;
  perform private.require_permission(factory,'settings',action);
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'capacity_revision' using errcode='40001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('aps-capacity-config:'||factory::text||':'||warehouse::text,0));
  perform private.require_permission(factory,'factory','view');
  perform private.require_permission(factory,'warehouse','view');
  perform private.require_permission(factory,'settings',action);
  if not exists(select from public.factory_warehouses w where (w.factory_id,w.id)=(factory,warehouse) and w.active)
    then raise exception 'permission_denied' using errcode='42501'; end if;
  select * into prior from private.aps_capacity_revisions r where (r.factory_id,r.request_id)=(factory,request);
  if found then
    if prior.actor_id is distinct from auth.uid() or prior.warehouse_id<>warehouse or prior.revision<>expected+1
      or prior.reason<>btrim(reason) or (operation='draft' and
        (prior.state<>'draft' or prior.effective_at is distinct from effective or prior.evidence is distinct from evidence))
      or (operation='approve' and (prior.state<>'approved' or effective is not null or evidence is not null))
      then raise exception 'capacity_request_conflict'; end if;
    return to_jsonb(prior);
  end if;
  select * into head from private.aps_capacity_revisions r where (r.factory_id,r.warehouse_id)=(factory,warehouse) order by r.revision desc limit 1;
  if coalesce(head.revision,0)<>expected then raise exception 'capacity_revision'; end if;
  if operation='approve' then
    if head.state is distinct from 'draft' or effective is not null or evidence is not null then raise exception 'capacity_invalid'; end if;
    effective:=head.effective_at;
    evidence:=head.evidence;
    if exists(select from private.aps_capacity_revisions r where (r.factory_id,r.warehouse_id)=(factory,warehouse)
        and r.state='approved' and r.effective_at>=effective)
      then raise exception 'capacity_effective'; end if;
  end if;
  if effective is null or not isfinite(effective) then raise exception 'capacity_effective'; end if;
  perform private.aps_capacity_validate(factory,warehouse,evidence,operation='approve');
  insert into private.aps_capacity_revisions values(factory,warehouse,expected+1,request,auth.uid(),clock_timestamp(),effective,
    case when operation='approve' then 'approved' else 'draft' end,btrim(reason),evidence)
    returning * into row;
  return to_jsonb(row);
end$$;

create function public.aps_capacity_attribute(factory uuid, warehouse uuid, ledger text, movement uuid, expected integer,
  evidence jsonb, request uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare prior private.aps_capacity_attributions; approved private.aps_capacity_revisions; row private.aps_capacity_attributions;
  native record; load jsonb; current_revision integer; physical_at timestamptz; storage_class text;
begin
  perform private.require_permission(factory,'factory','view');
  perform private.require_permission(factory,'warehouse','view');
  perform private.require_permission(factory,'settings','approve');
  if current_setting('transaction_isolation')<>'read committed' then raise exception 'capacity_revision' using errcode='40001'; end if;
  if ledger is null or ledger not in ('finished','raw') or movement is null or expected is null or expected<0 or request is null
    or jsonb_typeof(evidence) is distinct from 'object' or octet_length(evidence::text)>2200
    or exists(select from unnest(array['source','reason','group','packaging','at']) as key
      where jsonb_typeof(evidence->key) is distinct from 'string')
    or not private.aps_capacity_text(evidence->>'source',240)
    or not private.aps_capacity_text(evidence->>'reason',240)
    or not private.aps_capacity_text(evidence->>'group',100)
    or not coalesce(evidence->>'at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[.]\d{3}Z$',false)
    then raise exception 'capacity_attribution'; end if;
  perform pg_advisory_xact_lock(hashtextextended('aps-capacity-movement:'||factory::text||':'||ledger||':'||movement::text,0));
  perform pg_advisory_xact_lock(hashtextextended('aps-capacity-config:'||factory::text||':'||warehouse::text,0));
  perform private.require_permission(factory,'factory','view');
  perform private.require_permission(factory,'warehouse','view');
  perform private.require_permission(factory,'settings','approve');
  select * into prior from private.aps_capacity_attributions a where (a.factory_id,a.request_id)=(factory,request);
  if found then
    if prior.actor_id is distinct from auth.uid() or prior.warehouse_id<>warehouse or prior.ledger<>ledger
      or prior.movement_id<>movement or prior.revision<>expected+1 or prior.evidence is distinct from evidence
      then raise exception 'capacity_request_conflict'; end if;
    return to_jsonb(prior);
  end if;
  select w.storage_class into storage_class from public.factory_warehouses w where (w.factory_id,w.id)=(factory,warehouse) and w.active;
  if storage_class is null
    then raise exception 'permission_denied' using errcode='42501'; end if;
  select * into native from private.aps_capacity_movements(factory) m
    where m.ledger=aps_capacity_attribute.ledger and m.movement=aps_capacity_attribute.movement;
  if not found or native.kind='opening_reference' or (native.warehouse is not null and native.warehouse<>warehouse)
    or (native.warehouse is null and storage_class is distinct from case when ledger='raw' then 'RAW' else 'FINISHED' end)
    then raise exception 'capacity_attribution_source'; end if;
  if not private.aps_capacity_decimal(trim_scale(native.quantity::numeric)::text,true)
    then raise exception 'capacity_attribution_quantity'; end if;
  select * into approved from private.aps_capacity_revisions r where (r.factory_id,r.warehouse_id)=(factory,warehouse)
    and r.state='approved' and r.effective_at<=statement_timestamp() order by r.effective_at desc limit 1;
  physical_at:=(evidence->>'at')::timestamptz;
  if approved.revision is null or physical_at>clock_timestamp() or physical_at>native.posted_at
    or evidence->'scope' is distinct from approved.evidence->'scope'
    then raise exception 'capacity_attribution'; end if;
  select x into load from jsonb_array_elements(coalesce(approved.evidence->'opening'->'loads','[]')) x
    where x->>'id'=evidence->>'group';
  if load is not null then
    if load->>'product' is distinct from native.item::text or load->>'unit' is distinct from native.unit
      or load->>'packaging' is distinct from evidence->>'packaging'
      then raise exception 'capacity_attribution_load'; end if;
  elsif not exists(select from jsonb_array_elements(approved.evidence->'conversions') x
      where x->>'product'=native.item::text and x->>'unit'=native.unit and x->>'packaging'=evidence->>'packaging')
    then raise exception 'capacity_attribution_load';
  end if;
  select coalesce(max(a.revision),0) into current_revision from private.aps_capacity_attributions a
    where (a.factory_id,a.ledger,a.movement_id)=(factory,aps_capacity_attribute.ledger,aps_capacity_attribute.movement);
  if current_revision<>expected then raise exception 'capacity_revision'; end if;
  insert into private.aps_capacity_attributions values(factory,warehouse,movement,ledger,expected+1,request,auth.uid(),clock_timestamp(),evidence)
    returning * into row;
  return to_jsonb(row);
end$$;

revoke all on function private.aps_capacity_text(text,integer),private.aps_capacity_decimal(text,boolean),
  private.aps_capacity_unit(uuid,uuid),private.aps_capacity_movements(uuid),private.aps_capacity_validate(uuid,uuid,jsonb,boolean)
  from public,anon,authenticated,service_role;
revoke all on function public.aps_capacity_read(uuid,uuid),public.aps_capacity_configure(uuid,uuid,text,integer,timestamptz,jsonb,text,uuid),
  public.aps_capacity_attribute(uuid,uuid,text,uuid,integer,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.aps_capacity_read(uuid,uuid),public.aps_capacity_configure(uuid,uuid,text,integer,timestamptz,jsonb,text,uuid),
  public.aps_capacity_attribute(uuid,uuid,text,uuid,integer,jsonb,uuid) to authenticated;

commit;
