-- Phase 3B.1. Private analytical evidence. No existing rows are backfilled.
begin;

create table private.aps_demand_native_identity (
  factory_id uuid not null references public.factories(id),
  line_id uuid not null,
  source_id uuid not null,
  quantity numeric not null check (quantity>0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (factory_id,line_id)
);

-- Future create receipts preserve the resolved line identities, including cut lengths.
-- The immutable Sales commands and dispatch ledger still own all lifecycle quantities.
create function private.aps_demand_capture_identity() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into private.aps_demand_native_identity(factory_id,line_id,source_id,quantity)
  select l.factory_id,l.id,new.request_id,l.quantity from public.sales_order_lines l
  where (l.factory_id,l.order_id)=(new.factory_id,new.result_id)
  on conflict do nothing;
  return new;
end
$$;
create trigger aps_demand_capture_identity
  after insert on public.fulfillment_commands for each row when (new.operation='create')
  execute function private.aps_demand_capture_identity();

create table private.aps_demand_import_batches (
  id uuid primary key default gen_random_uuid(),
  factory_id uuid not null references public.factories(id),
  source text not null,
  filename text not null,
  file_bytes bytea not null check (octet_length(file_bytes) between 1 and 262144),
  file_hash text not null,
  evidence_hash text not null,
  setup jsonb not null,
  review jsonb not null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  unique (factory_id,id),
  unique (factory_id,source,evidence_hash)
);

create table private.aps_demand_import_decisions (
  factory_id uuid not null,
  batch_id uuid not null,
  decision text not null check (decision in ('approved','invalidated')),
  reason text not null check (char_length(reason) between 1 and 500),
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (factory_id,batch_id,decision),
  foreign key (factory_id,batch_id) references private.aps_demand_import_batches(factory_id,id)
);

create table private.aps_demand_import_rows (
  factory_id uuid not null,
  batch_id uuid not null,
  source text not null,
  record text not null,
  revision integer not null check (revision between 1 and 999999),
  product uuid not null,
  unit text not null check (unit in ('meter','piece','kg')),
  grain text not null check (grain in ('event','day','week','month')),
  start_date date not null,
  end_date date not null check (end_date>start_date),
  due_date date,
  quantity numeric,
  shipped numeric not null default 0,
  state text not null,
  evidence jsonb not null,
  primary key (factory_id,source,record,revision),
  foreign key (factory_id,batch_id) references private.aps_demand_import_batches(factory_id,id)
);
create index aps_demand_import_rows_bucket on private.aps_demand_import_rows(factory_id,product,start_date,end_date);
create index aps_demand_import_rows_batch on private.aps_demand_import_rows(factory_id,batch_id);
create index aps_demand_import_batches_latest on private.aps_demand_import_batches(factory_id,created_at desc);
alter table private.aps_demand_native_identity enable row level security;
alter table private.aps_demand_import_batches enable row level security;
alter table private.aps_demand_import_decisions enable row level security;
alter table private.aps_demand_import_rows enable row level security;
revoke all on private.aps_demand_native_identity,private.aps_demand_import_batches,
  private.aps_demand_import_decisions,private.aps_demand_import_rows from public,anon,authenticated,service_role;

create function private.aps_demand_native_overlap(f uuid,p uuid,r text,lo date,hi date,as_of timestamptz)
returns boolean language sql stable set search_path='' as $$
  select exists(
    select 1 from public.sales_order_lines l
    join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.order_id)
    join public.factories factory on factory.id=s.factory_id
    join public.fulfillment_commands c on (c.factory_id,c.result_id)=(s.factory_id,s.id)
    where (l.factory_id,l.product_id)=(f,p) and c.created_at<=as_of and c.operation in ('create','change')
         and (r in (l.id::text,s.code)
           or (c.created_at at time zone factory.timezone)::date<@daterange(lo,hi)
           or (nullif(coalesce(c.payload->'changes'->>'requested_delivery',c.payload->>'requested_delivery'),'')
               ::timestamptz at time zone factory.timezone)::date<@daterange(lo,hi))
  )
$$;

-- Rank approved revisions first, then apply invalidation. Withdrawing a correction
-- must never silently reactivate the earlier revision.
create function private.aps_demand_import_visible(f uuid,as_of timestamptz)
returns setof private.aps_demand_import_rows language sql stable set search_path='' as $$
  with latest as (
    select distinct on (r.source,r.record) r.* from private.aps_demand_import_rows r
    join private.aps_demand_import_decisions d on (d.factory_id,d.batch_id,d.decision)=(r.factory_id,r.batch_id,'approved')
    where r.factory_id=f and d.recorded_at<=as_of
    order by r.source,r.record,r.revision desc
  )
  select l.* from latest l
  where not exists(select 1 from private.aps_demand_import_decisions d
    where (d.factory_id,d.batch_id,d.decision)=(f,l.batch_id,'invalidated') and d.recorded_at<=as_of)
    and not private.aps_demand_native_overlap(f,l.product,l.record,l.start_date,l.end_date,as_of)
    and (l.due_date is null or not private.aps_demand_native_overlap(f,l.product,l.record,l.due_date,l.due_date+1,as_of))
$$;

-- The application formats the preview. The database independently gates the
-- factory identity, canonical units, observation semantics and publication.
create function private.aps_demand_check_import(f uuid,setup jsonb,review jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare
  row jsonb; previous jsonb; product_id uuid; product_unit text; cut numeric; cut_parent uuid;
  input_unit text; raw_quantity text; raw_shipped text; qty numeric; shipped numeric; expected numeric;
  lo date; hi date; due date; day_end date; source_name text:=setup->>'source'; kind text:=setup->>'grain';
  stated text; actor_approves boolean:=private.has_permission(f,'sales_orders','approve');
  display_fields text[]:=array['number','original','code','sourceUnit','issues','disposition'];
begin
  if jsonb_typeof(setup) is distinct from 'object' or jsonb_typeof(review) is distinct from 'array'
     or jsonb_array_length(review) not between 1 and 250 or source_name is null or source_name !~ '^[[:alnum:]][[:alnum:] ._:/-]{0,99}$'
     or lower(source_name) like 'synthetic%' or kind is null or kind not in ('event','day','week','month')
     or jsonb_typeof(setup->'mapping') is distinct from 'object'
     or jsonb_typeof(setup->'aliases') is distinct from 'object'
     or setup->'attested' is distinct from 'true'::jsonb
     or not coalesce((setup->>'start') ~ '^\d{4}-\d{2}-\d{2}$' and (setup->>'end') ~ '^\d{4}-\d{2}-\d{2}$',false)
     or (setup->>'start')::date>(setup->>'end')::date
     or (setup->>'end')::date>(select (clock_timestamp() at time zone timezone)::date from public.factories where id=f)
  then raise exception 'historyMappingInvalid' using errcode='22023';end if;
  if not exists(select from jsonb_array_elements(review) x where x->>'disposition'='accepted') then
    raise exception 'historyNothingToPublish' using errcode='22023';
  end if;
  if exists(select from jsonb_array_elements(review) x where x->>'disposition' is null or
       x->>'disposition' not in ('accepted','duplicate')) then
    raise exception 'historyUnresolved' using errcode='22023';
  end if;
  for row in select x from jsonb_array_elements(review) x where x->>'disposition'='duplicate' loop
    if not exists(select from jsonb_array_elements(review) prior
      where prior->>'disposition'='accepted' and prior-display_fields=row-display_fields)
      and not exists(select from private.aps_demand_import_rows prior where
        (prior.factory_id,prior.source,prior.record,prior.revision::text)=(f,source_name,row->>'record',row->>'revision')
        and prior.evidence-display_fields=row-display_fields)
    then raise exception 'historyRevisionConflict' using errcode='22023';end if;
  end loop;

  for row in select x from jsonb_array_elements(review) x where x->>'disposition'='accepted'
    order by x->>'record',(x->>'revision')::integer
  loop
    if row->>'record' is null or row->>'record' !~ '^[[:alnum:]][[:alnum:] ._:/-]{0,99}$'
      or lower(row->>'record') ~ '^synthetic[-_]' or row->>'revision' is null
      or (row->>'revision') !~ '^[1-9][0-9]{0,5}$'
      or row->>'grain' is distinct from kind
      or jsonb_typeof(row->'original') is distinct from 'object'
      or btrim(row->'original'->>'record_id') is distinct from row->>'record'
      or coalesce(nullif(btrim(row->'original'->>'revision'),''),'1') is distinct from row->>'revision'
      or btrim(row->'original'->>'date') is distinct from row->>'date'
      or nullif(btrim(row->'original'->>'due'),'') is distinct from row->>'due'
      or nullif(btrim(row->'original'->>'effective_date'),'') is distinct from row->>'effective'
      or nullif(btrim(row->'original'->>'available_at'),'') is distinct from row->>'sourceAvailable'
      or coalesce(nullif(lower(btrim(row->'original'->>'completeness')),''),'unknown') is distinct from row->>'completeness'
      or lower(btrim(row->'original'->>'state')) is distinct from row->>'state'
    then raise exception 'historyIdentityInvalid' using errcode='22023';end if;
    stated:=row->>'state';
    product_id:=(row->>'product')::uuid;
    select p.stock_unit,p.piece_length_m,p.length_parent_id into product_unit,cut,cut_parent
    from public.products p where (p.factory_id,p.id)=(f,product_id) and p.stage='finished'
      and p.product_kind='FINISHED_PRODUCT' and
      (case when setup->'aliases' ? btrim(row->'original'->>'product') then
        setup->'aliases'->>btrim(row->'original'->>'product')=p.id::text
        else p.code=btrim(row->'original'->>'product') and (select count(*) from public.products other
          where (other.factory_id,other.code,other.stage)=(f,p.code,'finished') and other.product_kind='FINISHED_PRODUCT')=1 end);
    if product_unit is null or product_unit is distinct from row->>'unit' then
      raise exception 'historyProductUnresolved' using errcode='22023';
    end if;

    if not coalesce((row->>'date') ~ '^\d{4}-\d{2}-\d{2}$' and (row->>'end') ~ '^\d{4}-\d{2}-\d{2}$',false)
       or row->>'due' is not null and row->>'due' !~ '^\d{4}-\d{2}-\d{2}$'
       or row->>'effective' is not null and (row->>'effective' !~ '^\d{4}-\d{2}-\d{2}$'
          or (row->>'effective')::date>(select (clock_timestamp() at time zone timezone)::date from public.factories where id=f))
       or row->>'sourceAvailable' is not null and
         (row->>'sourceAvailable' !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$'
          or (row->>'sourceAvailable')::timestamptz>clock_timestamp()) then
      raise exception 'historyDateInvalid' using errcode='22023';
    end if;
    lo:=(row->>'date')::date;hi:=(row->>'end')::date;due:=(row->>'due')::date;
    day_end:=case kind when 'week' then lo+7 when 'month' then (lo+interval '1 month')::date else lo+1 end;
    if lo<(setup->>'start')::date or hi>(setup->>'end')::date+1 or hi<>day_end
       or kind='week' and extract(isodow from lo)<>1 or kind='month' and extract(day from lo)<>1
       or kind<>'event' and (due is not null or nullif(btrim(row->'original'->>'shipped'),'') is not null)
    then raise exception 'historyDateInvalid' using errcode='22023';end if;

    input_unit:=case lower(btrim(row->'original'->>'unit')) when 'm' then 'meter' when 'metre' then 'meter'
      when 'pc' then 'piece' when 'pcs' then 'piece' else lower(btrim(row->'original'->>'unit')) end;
    raw_quantity:=nullif(btrim(row->'original'->>'quantity'),'');
    raw_shipped:=coalesce(nullif(btrim(row->'original'->>'shipped'),''),'0');
    if input_unit is null or input_unit not in ('meter','piece','kg') or
      (input_unit<>product_unit and not (input_unit='meter' and product_unit='piece' and cut_parent is not null and cut>0))
      or raw_quantity is not null and raw_quantity !~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
      or raw_shipped !~ '^[0-9]{1,12}(\.[0-9]{1,6})?$'
      or row->>'quantity' is not null and row->>'quantity' !~ '^[0-9]{1,19}(\.[0-9]{1,6})?$'
      or not coalesce(row->>'shipped' ~ '^[0-9]{1,19}(\.[0-9]{1,6})?$',false)
    then raise exception 'historyQuantityInvalid' using errcode='22023';end if;
    qty:=(row->>'quantity')::numeric; shipped:=(row->>'shipped')::numeric;
    expected:=case when input_unit=product_unit then 1 else cut end;
    if (qty*expected is distinct from raw_quantity::numeric) or shipped*expected is distinct from raw_shipped::numeric
      or product_unit='piece' and (trunc(qty)<>qty or trunc(shipped)<>shipped)
      or qty is not null and (qty<0 or shipped>qty)
      or stated is null or stated not in ('positive','zero','missing','censored','exceptional','unknown','confirmed',
         'amended','cancelled','fulfilled','unfulfilled')
      or stated in ('confirmed','amended','cancelled','fulfilled') and kind<>'event'
      or stated in ('zero','missing') and kind='event'
      or stated='zero' and qty is distinct from 0
      or row->>'completeness' not in ('complete','partial','unknown')
      or stated='zero' and (row->>'completeness'<>'complete' or coalesce(row->>'notes','')='')
      or stated in ('missing','censored','unknown') and row->>'completeness'='complete'
      or stated<>'zero' and qty=0
      or stated in ('missing','unknown') and qty is not null
      or stated not in ('missing','unknown','censored') and qty is null
      or stated='fulfilled' and shipped<>qty or qty is null and shipped<>0
      or coalesce(row->>'notes','') is distinct from coalesce(btrim(row->'original'->>'notes'),'')
      or char_length(coalesce(row->>'notes',''))>500
      or stated in ('censored','exceptional','unfulfilled') and coalesce(row->>'notes','')=''
    then raise exception 'historyStateInvalid' using errcode='22023';end if;

    if private.aps_demand_native_overlap(f,product_id,row->>'record',lo,hi,clock_timestamp()) or
       due is not null and private.aps_demand_native_overlap(f,product_id,row->>'record',due,due+1,clock_timestamp()) then
      raise exception 'historyNativeOverlap' using errcode='22023';
    end if;
    if exists(select from private.aps_demand_import_visible(f,clock_timestamp()) old
        where old.product=product_id and daterange(lo,hi)&&daterange(old.start_date,old.end_date)
        and (old.source<>source_name or old.grain<>kind or kind<>'event' and old.record<>row->>'record'))
       or exists(select from jsonb_array_elements(review) other where other->>'disposition'='accepted'
           and other->>'record'<>row->>'record' and other->>'product'=row->>'product' and kind<>'event'
           and other->>'date'=row->>'date')
    then raise exception 'historyImportOverlap' using errcode='22023';end if;
    if exists(select from private.aps_demand_import_rows old where (old.factory_id,old.source,old.record,old.revision)=
          (f,source_name,row->>'record',(row->>'revision')::integer))
       or (select count(*) from jsonb_array_elements(review) other where other->>'disposition'='accepted'
          and (other->>'record',other->>'revision')=(row->>'record',row->>'revision'))<>1
    then raise exception 'historyRevisionConflict' using errcode='22023';end if;
    if (row->>'revision')::integer=1 then
      if stated in ('amended','cancelled') then raise exception 'historyRevisionConflict' using errcode='22023';end if;
    else
      select old.evidence into previous from private.aps_demand_import_rows old
      where (old.factory_id,old.source,old.record,old.revision)=(f,source_name,row->>'record',(row->>'revision')::integer-1);
      if previous is null then
        select other into previous from jsonb_array_elements(review) other
        where other->>'disposition'='accepted' and other->>'record'=row->>'record'
          and other->>'revision'=((row->>'revision')::integer-1)::text limit 1;
      end if;
      if previous is null or previous->>'product'<>row->>'product' or previous->>'grain'<>kind
        or lo<(previous->>'date')::date or shipped<(previous->>'shipped')::numeric
        or previous->>'state'='cancelled' and not actor_approves
      then raise exception 'historyRevisionConflict' using errcode='22023';end if;
    end if;
  end loop;
end
$$;

create function public.aps_demand_import_stage(p_factory uuid,p_name text,p_file text,p_setup jsonb,p_review jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare bytes bytea; row private.aps_demand_import_batches; digest text;
begin
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'sales_orders','view');
  perform private.require_permission(p_factory,'sales_orders','edit');
  if auth.uid() is null or p_name is null or char_length(p_name) not between 1 and 180 or p_name ~* 'synthetic'
     or p_name !~* '\.(csv|xlsx)$' or p_file is null or char_length(p_file)>350000
     or octet_length(p_setup::text)>20000 or octet_length(p_review::text)>530000
  then raise exception 'historyFileInvalid' using errcode='22023';end if;
  bytes:=decode(p_file,'base64');
  if octet_length(bytes) not between 1 and 262144 then raise exception 'historyFileLimit' using errcode='22023';end if;
  if p_name ~* '\.csv$' and position(convert_to('factory_lean_synthetic','UTF8') in bytes)>0 then
    raise exception 'historySynthetic' using errcode='22023';
  end if;
  digest:=encode(sha256(convert_to(jsonb_build_array(encode(sha256(bytes),'hex'),p_setup,p_review)::text,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended('aps-demand-history:'||p_factory::text,0));
  select * into row from private.aps_demand_import_batches b
  where (b.factory_id,b.source,b.evidence_hash)=(p_factory,p_setup->>'source',digest);
  if not found then
    perform private.aps_demand_check_import(p_factory,p_setup,p_review);
    insert into private.aps_demand_import_batches(factory_id,source,filename,file_bytes,file_hash,evidence_hash,setup,review,created_by)
    values(p_factory,p_setup->>'source',p_name,bytes,encode(sha256(bytes),'hex'),digest,p_setup,p_review,auth.uid())
    returning * into row;
  end if;
  return jsonb_build_object('id',row.id,'token',row.evidence_hash);
end
$$;

create function public.aps_demand_import_decide(p_factory uuid,p_batch uuid,p_token text,p_decision text,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare current_batch private.aps_demand_import_batches; receipt private.aps_demand_import_decisions;
begin
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'sales_orders','view');
  perform private.require_permission(p_factory,'sales_orders','approve');
  if auth.uid() is null or p_decision is null or p_decision not in ('approved','invalidated') or
     p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then
    raise exception 'historyDecisionInvalid' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('aps-demand-history:'||p_factory::text,0));
  select * into current_batch from private.aps_demand_import_batches where (factory_id,id)=(p_factory,p_batch);
  if not found or current_batch.evidence_hash is distinct from p_token then
    raise exception 'historyReviewChanged' using errcode='40001';
  end if;
  select * into receipt from private.aps_demand_import_decisions
    where (factory_id,batch_id,decision)=(p_factory,p_batch,p_decision);
  if found then
    if receipt.actor_id<>auth.uid() or receipt.reason<>btrim(p_reason) then
      raise exception 'historyReviewChanged' using errcode='40001';
    end if;
    return jsonb_build_object('id',p_batch,'decision',p_decision,'at',receipt.recorded_at);
  end if;
  if p_decision='approved' then
    if exists(select from private.aps_demand_import_decisions where (factory_id,batch_id,decision)=(p_factory,p_batch,'invalidated')) then
      raise exception 'historyReviewChanged' using errcode='40001';
    end if;
    perform private.aps_demand_check_import(p_factory,current_batch.setup,current_batch.review);
    insert into private.aps_demand_import_rows(factory_id,batch_id,source,record,revision,product,unit,grain,
      start_date,end_date,due_date,quantity,shipped,state,evidence)
    select p_factory,p_batch,current_batch.source,x->>'record',(x->>'revision')::integer,
      (x->>'product')::uuid,x->>'unit',x->>'grain',(x->>'date')::date,(x->>'end')::date,
      (x->>'due')::date,(x->>'quantity')::numeric,(x->>'shipped')::numeric,x->>'state',x
    from jsonb_array_elements(current_batch.review) x where x->>'disposition'='accepted';
  end if;
  insert into private.aps_demand_import_decisions(factory_id,batch_id,decision,reason,actor_id)
  values(p_factory,p_batch,p_decision,btrim(p_reason),auth.uid()) returning * into receipt;
  return jsonb_build_object('id',p_batch,'decision',p_decision,'at',receipt.recorded_at);
end
$$;

create function public.aps_demand_import_read(p_factory uuid,p_origin timestamptz,p_source text,p_batch uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cutoff timestamptz:=clock_timestamp(); batch_evidence jsonb;
begin
  cutoff:=least(coalesce(p_origin,cutoff),cutoff);
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'sales_orders','view');
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501';end if;
  if p_batch is not null then
    select jsonb_build_object('id',id,'token',evidence_hash,'source',source,'fileHash',file_hash,'setup',setup,
      'review',review,'createdAt',created_at,'createdBy',created_by,
      'decisions',(select coalesce(jsonb_agg(to_jsonb(d)-'factory_id'-'batch_id' order by recorded_at),'[]')
        from private.aps_demand_import_decisions d where (d.factory_id,d.batch_id)=(p_factory,p_batch) and d.recorded_at<=cutoff))
    into batch_evidence from private.aps_demand_import_batches where (factory_id,id)=(p_factory,p_batch) and created_at<=cutoff;
    if batch_evidence is null then raise exception 'historyReviewChanged' using errcode='P0002';end if;
    return batch_evidence;
  end if;
  return jsonb_build_object(
    'batches',(select coalesce(jsonb_agg(to_jsonb(b) order by b."createdAt" desc),'[]') from (
      select id,source,filename,"createdAt","approvedAt","invalidatedAt" from (
        select b.id,b.source,b.filename,b.created_at "createdAt",
          (select d.recorded_at from private.aps_demand_import_decisions d where (d.factory_id,d.batch_id,d.decision)=
            (p_factory,b.id,'approved') and d.recorded_at<=cutoff) "approvedAt",
          (select d.recorded_at from private.aps_demand_import_decisions d where (d.factory_id,d.batch_id,d.decision)=
            (p_factory,b.id,'invalidated') and d.recorded_at<=cutoff) "invalidatedAt"
        from private.aps_demand_import_batches b where b.factory_id=p_factory and b.created_at<=cutoff
        order by b.created_at desc,b.id limit 20
      ) recent) b),
    'imported',(select coalesce(jsonb_agg(to_jsonb(v) order by v.date,v.record),'[]') from (
      select r.batch_id,r.source,r.record,r.revision,r.product,r.unit,r.grain,r.start_date date,r.end_date "end",r.due_date due,
        r.quantity::text quantity,r.shipped::text shipped,r.state,r.evidence->>'notes' notes,d.recorded_at "availableAt",
        r.evidence->>'effective' effective,r.evidence->>'sourceAvailable' "sourceAvailable",r.evidence->>'completeness' completeness,
        case when r.state in ('missing','censored','unknown','unfulfilled') then null
          when r.state='cancelled' then r.shipped::text else r.quantity::text end demand,
        case when r.grain<>'event' or r.state in ('missing','censored','unknown','unfulfilled') then null
          when r.state='cancelled' then '0' else (r.quantity-r.shipped)::text end open,
        b.setup->>'start' "coverageStart",b.setup->>'end' "coverageEnd",
        (select coalesce(jsonb_agg(jsonb_build_object('revision',prior.revision,'batch',prior.batch_id,'state',prior.state,
          'date',prior.start_date,'due',prior.due_date,'quantity',prior.quantity::text,'availableAt',seen.recorded_at)
          order by prior.revision),'[]') from private.aps_demand_import_rows prior
          join private.aps_demand_import_decisions seen on (seen.factory_id,seen.batch_id,seen.decision)=(p_factory,prior.batch_id,'approved')
          where (prior.factory_id,prior.source,prior.record)=(p_factory,r.source,r.record) and seen.recorded_at<=cutoff) revisions
      from private.aps_demand_import_visible(p_factory,cutoff) r
      join private.aps_demand_import_batches b on (b.factory_id,b.id)=(p_factory,r.batch_id)
      join private.aps_demand_import_decisions d on (d.factory_id,d.batch_id,d.decision)=(p_factory,r.batch_id,'approved')
      order by r.start_date desc,r.record limit 501
    ) v),
    'importKeys',(select coalesce(jsonb_agg(to_jsonb(k)),'[]') from (
      select record,revision,product,grain,state,start_date date,trim_scale(shipped)::text shipped,
        jsonb_build_array(product,grain,start_date,end_date,due_date,unit,trim_scale(quantity)::text,trim_scale(shipped)::text,state,
          evidence->>'notes',evidence->>'effective',evidence->>'sourceAvailable',evidence->>'completeness') signature
      from private.aps_demand_import_rows r where r.factory_id=p_factory and r.source=p_source
        and exists(select from private.aps_demand_import_decisions d where (d.factory_id,d.batch_id,d.decision)=(p_factory,r.batch_id,'approved')
          and d.recorded_at<=cutoff)
      order by revision desc,record limit 501) k)
  );
end
$$;

revoke all on function private.aps_demand_capture_identity(),private.aps_demand_native_overlap(uuid,uuid,text,date,date,timestamptz),
  private.aps_demand_import_visible(uuid,timestamptz),private.aps_demand_check_import(uuid,jsonb,jsonb)
  from public,anon,authenticated,service_role;
revoke all on function public.aps_demand_import_stage(uuid,text,text,jsonb,jsonb),
  public.aps_demand_import_decide(uuid,uuid,text,text,text),public.aps_demand_import_read(uuid,timestamptz,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_demand_import_stage(uuid,text,text,jsonb,jsonb),
  public.aps_demand_import_decide(uuid,uuid,text,text,text),public.aps_demand_import_read(uuid,timestamptz,text,uuid) to authenticated;
commit;
