begin;

insert into public.permissions(module,action) values ('finance','view'),('finance','edit');

create function private.aps_finance_allowed(f uuid,a text) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null
    and exists(select from public.memberships m where m.factory_id=f and m.user_id=auth.uid() and m.status='approved')
    and exists(select from private.effective_person_permissions(f,auth.uid()) p where p.module='finance' and p.action=a)
$$;
revoke all on function private.aps_finance_allowed(uuid,text) from public,anon,authenticated,service_role;
grant execute on function private.aps_finance_allowed(uuid,text) to authenticated;

-- Both legacy relations are dormant in the active Purchasing and receipt paths.
-- A general factory reader may no longer read their financial columns or rows.
alter policy scoped_read on public.cost_estimates using (private.aps_finance_allowed(factory_id,'view'));
alter policy scoped_read on public.goods_receipts using (private.aps_finance_allowed(factory_id,'view'));

create table private.aps_finance_revisions(
  factory_id uuid not null references public.factories(id),
  revision integer not null check(revision>0),
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  effective_date date not null,
  period_end date not null check(period_end>effective_date),
  input jsonb not null,
  primary key(factory_id,revision), unique(factory_id,request_id)
);
create index aps_finance_effective on private.aps_finance_revisions(factory_id,effective_date desc,revision desc);
alter table private.aps_finance_revisions enable row level security;
revoke all on private.aps_finance_revisions from public,anon,authenticated,service_role;
create trigger immutable before update or delete on private.aps_finance_revisions
  for each row execute function private.manufactured_output_immutable();

create function private.aps_finance_keys(j jsonb,keys text[]) returns boolean
language sql immutable set search_path='' as $$
  select case when jsonb_typeof(j)='object' then j ?& keys and (j-keys)='{}'::jsonb else false end
$$;
create function private.aps_finance_amount(j jsonb,allow_null boolean) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(case jsonb_typeof(j) when 'null' then allow_null when 'string' then
    (j#>>'{}') ~ '^(0|[1-9][0-9]{0,17})([.][0-9]{1,12})?$' else false end,false)
$$;
create function private.aps_finance_date(v text) returns date
language plpgsql immutable set search_path='' as $$
begin
  if v is null or v !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then raise exception 'finance_invalid_date' using errcode='22023'; end if;
  return v::date;
exception when datetime_field_overflow or invalid_datetime_format then
  raise exception 'finance_invalid_date' using errcode='22023';
end $$;
revoke all on function private.aps_finance_keys(jsonb,text[]),private.aps_finance_amount(jsonb,boolean),private.aps_finance_date(text)
  from public,anon,authenticated,service_role;

create function private.aps_finance_snapshot(f uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  today date; head jsonb; active jsonb; items jsonb; positions jsonb;
begin
  if not private.aps_finance_allowed(f,'view') then raise exception 'permission_denied' using errcode='42501'; end if;
  select (statement_timestamp() at time zone timezone)::date into today from public.factories where id=f;
  select to_jsonb(r)-array['factory_id','request_id'] into head from private.aps_finance_revisions r
    where r.factory_id=f order by revision desc limit 1;
  select case when r.period_end>today then to_jsonb(r)-array['factory_id','request_id'] end into active
    from private.aps_finance_revisions r where r.factory_id=f and r.effective_date<=today
    order by r.effective_date desc,r.revision desc limit 1;
  select coalesce(jsonb_agg(i order by i.kind,i.code,i.id),'[]') into items from (
    select * from (select 'product' kind,id,code,name,name_ar,stock_unit unit from public.products where factory_id=f and stock_unit is not null
    union all select 'material',id,code,name,name_ar,unit from public.materials where factory_id=f) p
    order by kind,code,id limit 301
  ) i;
  if active is not null and active#>'{input,ownedBalances}'='true'::jsonb then
    with raw as (
      select 'raw' stage,m.id::text id,m.id item,m.unit,
        case when not coalesce(t.unit_conflict,false) and coalesce(t.quantity,0)>=0 and p.quantity>=0
          and (m.unit='kg' or p.quantity=0) then (coalesce(t.quantity,0)+p.quantity)::text end quantity,
        'posted-material-and-shared-stock' source
      from public.materials m left join lateral (
        select sum(k.quantity) quantity,bool_or(k.unit is distinct from m.unit) unit_conflict from public.inventory_transactions k
          where (k.factory_id,k.material_id)=(m.factory_id,m.id)
      ) t on true cross join lateral (select private.production_stock_quantity(m.factory_id,m.id) quantity) p
      where m.factory_id=f and (coalesce(t.quantity,0)<>0 or p.quantity<>0 or coalesce(t.unit_conflict,false))
    ), finished as (
      select 'finished' stage,b.product_id::text||'/'||b.unit id,b.product_id item,b.unit,b.on_hand::text quantity,'posted-finished-balance' source
      from public.finished_goods_balances b where b.factory_id=f and b.on_hand<>0
    ), wip as (
      select 'wip' stage,l.id::text id,o.product_id item,e.unit,l.quantity_available::text quantity,'open-wip-lot' source
      from public.unfinished_lots l left join public.production_entries e on (e.factory_id,e.id)=(l.factory_id,l.source_entry_id)
      left join public.production_orders o on (o.factory_id,o.id)=(e.factory_id,e.order_id)
      where l.factory_id=f and l.quantity_available>0
    ) select coalesce(jsonb_agg(s order by s.stage,s.id),'[]') into positions from (
      select * from (select * from raw union all select * from finished union all select * from wip) ledger order by stage,id limit 301
    ) s;
  end if;
  return jsonb_build_object('today',today,'canEdit',private.aps_finance_allowed(f,'edit'),'head',head,'active',active,
    'items',items,'positions',coalesce(positions,'[]'::jsonb));
end $$;

create function private.aps_finance_save(f uuid,exp integer,rid uuid,doc jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  d date; finish date; start_at date; x jsonb; entry_kind text; unit_code text; current_unit text;
  item uuid; key text; seen text[]:='{}'; n integer:=0; prev private.aps_finance_revisions;
  head_revision integer; wire jsonb; booked_on date; expected_start date;
begin
  if not private.aps_finance_allowed(f,'view') or not private.aps_finance_allowed(f,'edit') then
    raise exception 'permission_denied' using errcode='42501';
  end if;
  if exp is null or exp<0 or exp>=2147483646 or rid is null or doc is null or octet_length(doc::text)>92000
    or not private.aps_finance_keys(doc,array['currency','cash','reserve','ceiling','budget','effective','end','cadence','transitionDays',
      'ownedBalances','periods','obligations','costs'])
    or jsonb_typeof(doc->'currency')<>'string' or (doc->>'currency') !~ '^[A-Z]{3}$'
    or (doc->>'cadence') not in ('weekly','monthly') or jsonb_typeof(doc->'cadence')<>'string'
    or jsonb_typeof(doc->'ownedBalances')<>'boolean'
    or jsonb_typeof(doc->'transitionDays')<>'number' or (doc->>'transitionDays') !~ '^(0|[1-9][0-9]{0,2})$'
    or (doc->>'transitionDays')::int>365 then raise exception 'finance_invalid_settings' using errcode='22023'; end if;
  foreach key in array array['cash','reserve','ceiling','budget'] loop
    if not private.aps_finance_amount(doc->key,true) then raise exception 'finance_invalid_amount' using errcode='22023'; end if;
  end loop;
  d:=private.aps_finance_date(doc->>'effective'); finish:=private.aps_finance_date(doc->>'end');
  if finish<=d or finish-d>366 then raise exception 'finance_invalid_date' using errcode='22023'; end if;
  foreach key in array array['periods','obligations','costs'] loop
    if jsonb_typeof(doc->key)<>'array' then raise exception 'finance_invalid_settings' using errcode='22023'; end if;
  end loop;
  if jsonb_array_length(doc->'periods')>12 or jsonb_array_length(doc->'obligations')>20 or jsonb_array_length(doc->'costs')>250 then
    raise exception 'finance_invalid_settings' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('aps-finance:'||f::text,0));
  if not private.aps_finance_allowed(f,'view') or not private.aps_finance_allowed(f,'edit') then
    raise exception 'permission_denied' using errcode='42501'; end if;
  select * into prev from private.aps_finance_revisions where factory_id=f and request_id=rid;
  if found then
    if prev.actor_id<>auth.uid() or prev.input<>doc or prev.revision<>exp+1 then
      raise exception 'finance_request_conflict' using errcode='40001'; end if;
    return jsonb_build_object('revision',prev.revision);
  end if;
  select coalesce(max(revision),0) into head_revision from private.aps_finance_revisions where factory_id=f;
  if head_revision<>exp then raise exception 'finance_revision' using errcode='40001'; end if;
  for x in select value from jsonb_array_elements(doc->'periods') loop
    if not private.aps_finance_keys(x,array['start','inflows','supplier','operating']) then
      raise exception 'finance_invalid_period' using errcode='22023'; end if;
    start_at:=private.aps_finance_date(x->>'start');
    expected_start:=case when doc->>'cadence'='weekly' then d+7*n else (d+make_interval(months=>n))::date end;
    if start_at<>expected_start or start_at>=finish or not private.aps_finance_amount(x->'inflows',true)
      or not private.aps_finance_amount(x->'supplier',true) or not private.aps_finance_amount(x->'operating',true) then
      raise exception 'finance_invalid_period' using errcode='22023'; end if;
    n:=n+1;
  end loop;
  for x in select value from jsonb_array_elements(doc->'obligations') loop
    if not private.aps_finance_keys(x,array['date','amount','label']) or not private.aps_finance_amount(x->'amount',false)
      or jsonb_typeof(x->'label')<>'string' or length(btrim(x->>'label')) not between 1 and 100 then
      raise exception 'finance_invalid_obligation' using errcode='22023'; end if;
    booked_on:=private.aps_finance_date(x->>'date');
    if booked_on<d or booked_on>=finish then raise exception 'finance_invalid_obligation' using errcode='22023'; end if;
  end loop;
  if (select count(distinct value) from jsonb_array_elements(doc->'obligations'))<>jsonb_array_length(doc->'obligations') then
    raise exception 'finance_invalid_obligation' using errcode='22023'; end if;
  for x in select value from jsonb_array_elements(doc->'costs') loop
    if not private.aps_finance_keys(x,array['kind','item','unit','value','basis','effective','source'])
      or coalesce(x->>'kind','') not in ('product','wip','material') or coalesce(x->>'basis','') not in ('estimated','actual')
      or not private.aps_finance_amount(x->'value',false) or jsonb_typeof(x->'unit')<>'string'
      or jsonb_typeof(x->'source')<>'string' or length(btrim(x->>'source')) not between 1 and 140
      or coalesce(x->>'item','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      raise exception 'finance_invalid_cost' using errcode='22023'; end if;
    booked_on:=private.aps_finance_date(x->>'effective');
    if booked_on>=finish then raise exception 'finance_invalid_cost' using errcode='22023'; end if;
    item:=(x->>'item')::uuid; entry_kind:=x->>'kind'; unit_code:=x->>'unit'; key:=entry_kind||'/'||item::text;
    if key=any(seen) then raise exception 'finance_duplicate_cost' using errcode='22023'; end if;
    seen:=array_append(seen,key);
    if entry_kind='material' then select m.unit into current_unit from public.materials m where m.factory_id=f and m.id=item;
    else select p.stock_unit into current_unit from public.products p where p.factory_id=f and p.id=item; end if;
    if current_unit is null or current_unit is distinct from unit_code then raise exception 'finance_cost_scope' using errcode='22023'; end if;
  end loop;
  -- All values are exact base-currency text. A new currency requires a fresh
  -- input document rather than silently relabelling an earlier revision.
  select r.input into wire from private.aps_finance_revisions r where r.factory_id=f and revision=head_revision;
  if wire is not null and (wire->>'currency')<>(doc->>'currency') and (
    exists(select from unnest(array['cash','reserve','ceiling','budget']) k where doc->k<>'null'::jsonb)
    or exists(select from unnest(array['periods','obligations','costs']) k where doc->k<>'[]'::jsonb)) then
    raise exception 'finance_currency_reset' using errcode='22023'; end if;
  insert into private.aps_finance_revisions(factory_id,revision,actor_id,request_id,effective_date,period_end,input)
    values(f,head_revision+1,auth.uid(),rid,d,finish,doc);
  return jsonb_build_object('revision',head_revision+1);
end $$;

create function public.aps_finance_read(factory uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select private.aps_finance_snapshot(factory)$$;
create function public.aps_finance_update(factory uuid,expected integer,request uuid,settings jsonb) returns jsonb
language sql security invoker set search_path='' as $$select private.aps_finance_save(factory,expected,request,settings)$$;
revoke all on function private.aps_finance_snapshot(uuid),private.aps_finance_save(uuid,integer,uuid,jsonb),
  public.aps_finance_read(uuid),public.aps_finance_update(uuid,integer,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.aps_finance_snapshot(uuid),private.aps_finance_save(uuid,integer,uuid,jsonb),
  public.aps_finance_read(uuid),public.aps_finance_update(uuid,integer,uuid,jsonb) to authenticated;

commit;
