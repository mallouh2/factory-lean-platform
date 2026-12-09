-- The Warehouse Item / Code search uses the existing name filter before paging.
-- Keep the separate code filter and all existing authorization and ordering.
begin;

CREATE OR REPLACE FUNCTION private.warehouse_filter_matches(row_data jsonb, filters jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare k text;v jsonb;n numeric;op text;a numeric;b numeric;matched boolean:=true;begin
 if jsonb_typeof(filters) is distinct from 'object' or octet_length(filters::text)>12000 then raise exception 'fulfillment_invalid';end if;
 for k,v in select * from jsonb_each(filters) loop
 if k in ('name','code') then
  if jsonb_typeof(v)<>'string' or length(v#>>'{}')>200 then raise exception 'fulfillment_invalid';end if;
  if k='name' then
   if strpos(lower(coalesce(row_data->>'name','')||' '||coalesce(row_data->>'name_ar','')),lower(btrim(v#>>'{}')))=0
      and strpos(lower(coalesce(row_data->>'code','')),lower(btrim(v#>>'{}')))=0 then matched:=false;end if;
  elsif strpos(lower(coalesce(row_data->>'code','')),lower(v#>>'{}'))=0 then matched:=false;end if;
 elsif k in ('item_type','supply_source','unit','minimum_status','replenishment_status') then
  if jsonb_typeof(v)<>'array' or jsonb_array_length(v)>100 then raise exception 'fulfillment_invalid';end if;
  if jsonb_array_length(v)>0 and not v @> jsonb_build_array(coalesce(row_data->>k,'NOT_CONFIGURED')) and not (k='replenishment_status' and v @> jsonb_build_array(row_data->>'minimum_status')) then matched:=false;end if;
 elsif k in ('on_hand','semi_finished','in_production','reserved','available','incoming','projected','minimum_stock','maximum_stock') then
  if jsonb_typeof(v)<>'object' then raise exception 'fulfillment_invalid';end if;
  op:=v->>'op';n:=(row_data->>k)::numeric;
  if op='configured' then if n is null then matched:=false;end if;
  elsif op='not_configured' then if n is not null then matched:=false;end if;
  elsif op='positive' then if n is null or n<=0 then matched:=false;end if;
  else
   if op not in ('eq','gt','lt','range') or op is null or jsonb_typeof(v->'value') is distinct from 'number' then raise exception 'fulfillment_invalid';end if;
   a:=(v->>'value')::numeric;b:=(v->>'to')::numeric;
   if op='range' and (b is null or b<a) then raise exception 'fulfillment_invalid';end if;
   if n is null or (op='eq' and n<>a) or (op='gt' and n<=a) or (op='lt' and n>=a) or (op='range' and (n<a or n>b)) then matched:=false;end if;
  end if;
 else raise exception 'fulfillment_invalid';end if;
 end loop;return matched;
end$function$;

commit;
