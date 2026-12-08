export const historyUuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
export const historyDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value&&value.slice(0,4)!=='0000';

export function historyScope(factory, origin) {
  if(typeof factory!=='string'||!historyUuid.test(factory)||
     origin!=null&&(typeof origin!=='string'||!instant.test(origin)||!Number.isFinite(Date.parse(origin))))
    throw Object.assign(new Error('historyInvalidScope'),{code:'22023'});
  return {factory,origin:origin??null};
}

export function historyBrowse(input) {
  if(input==null)return null;
  const {product,from,to,search,page,unresolved}=input;
  if(typeof product!=='string'||product&&!historyUuid.test(product)||typeof from!=='string'||from&&!historyDate(from)||
     typeof to!=='string'||to&&!historyDate(to)||from&&to&&from>to||typeof search!=='string'||search.length>100||
     /[\u0000-\u001f]/u.test(search)||!Number.isInteger(page)||page<1||page>100000||typeof unresolved!=='boolean')
    throw Object.assign(new Error('historyInvalidScope'),{code:'22023'});
  return {product,from,to,search:search.trim(),page,unresolved};
}

// Only immutable commands and posted dispatches determine historical quantities.
// Current Sales lines supply stable identity, never their present quantity or dates.
export function nativeHistorySql(factory, origin, captured=false, browse=null, analysis=null) {
  const scope=historyScope(factory,origin);
  const f=`'${scope.factory}'::uuid`;
  const now=analysis?'transaction_timestamp()':'statement_timestamp()';
  const at=scope.origin?`least('${scope.origin}'::timestamptz,${now})`:now;
  const canonical=captured?`select line_id,quantity from private.aps_demand_native_identity
    where factory_id=${f} and recorded_at<=(select cutoff from clock)`:
    'select null::uuid line_id,null::numeric quantity where false';
  const booked='((o.known_at at time zone (select zone from cfg))::date)';
  const filters=browse?[
    browse.product&&`l.product_id='${browse.product}'::uuid`,
    browse.search&&`strpos(lower(o.code),lower(convert_from(decode('${Buffer.from(browse.search).toString('hex')}','hex'),'UTF8')))>0`,
    browse.from&&`${booked}>='${browse.from}'::date`,
    browse.to&&`${booked}<='${browse.to}'::date`,
  ].filter(Boolean):analysis?[`l.product_id='${analysis.product}'::uuid`]:[];
  const unresolved='(not mapped or shipped>ordered or due_at is null)';
  const confirmed='mapped and shipped<=ordered and confirmed_at is not null and not cancelled';
  const nativePage=browse?`select * from state ${browse.unresolved?`where ${unresolved}`:''}
    order by known_at desc,id desc limit 25 offset ${(browse.page-1)*25}`:'select * from state order by known_at,id limit 501';
  const stats=browse?`,'nativeSummary',(select jsonb_build_object(
    'total',count(*) ${browse.unresolved?`filter(where ${unresolved})`:''},
    'unresolved',count(*) filter(where ${unresolved}),
    'confirmed',count(*) filter(where ${confirmed}),
    'first',min((known_at at time zone (select zone from cfg))::date) filter(where ${confirmed}),
    'last',max((known_at at time zone (select zone from cfg))::date) filter(where ${confirmed})) from state)`:'';
  const ctes=`with
  clock as (select ${at} cutoff),
  cfg as (select coalesce(timezone,'UTC') zone from public.factories where id=${f}),
  canonical as (${canonical}),
  orders as materialized (
    select s.id,s.code,c.request_id,c.created_at known_at,c.payload,
      (select min(a.created_at) from public.fulfillment_commands a
       where (a.factory_id,a.result_id,a.operation)=(${f},s.id,'approve') and a.created_at<=clock.cutoff) confirmed_at
    from clock cross join public.sales_orders s
    join public.fulfillment_commands c on (c.factory_id,c.result_id,c.operation)=(${f},s.id,'create')
    where s.factory_id=${f} and c.created_at<=clock.cutoff
  ), revisions as materialized (
    select c.result_id sales,c.request_id,c.created_at known_at,c.payload->'changes' change,c.payload->>'reason' reason
    from clock cross join public.fulfillment_commands c
    join orders o on o.id=c.result_id
    where (c.factory_id,c.operation)=(${f},'change') and c.created_at<=clock.cutoff
  ), lines as (
    select l.id,l.product_id,l.unit,${scope.origin?'null::text':'p.code'} product_code,o.id sales,o.code order_code,o.confirmed_at,
      o.known_at,o.request_id,o.payload,coalesce(k.quantity,raw.quantity) original_quantity,
      k.line_id is not null or raw.quantity is not null mapped
    from orders o join public.sales_order_lines l on (l.factory_id,l.order_id)=(${f},o.id)
    join public.products p on (p.factory_id,p.id)=(${f},l.product_id)
    left join canonical k on k.line_id=l.id
    left join lateral (
      select min((in_line->>'quantity')::numeric) quantity
      from jsonb_array_elements(o.payload->'lines') in_line
      where (in_line->>'product_id',in_line->>'unit')=(l.product_id::text,l.unit)
        and nullif(in_line->>'piece_length_m','') is null
      having count(*)=1 and (select count(*) from public.sales_order_lines m
        where (m.factory_id,m.order_id,m.product_id,m.unit)=(${f},o.id,l.product_id,l.unit))=1
    ) raw on true
    ${filters.length?`where ${filters.join(' and ')}`:''}
  ), state as (
    select l.*,coalesce(q.quantity,l.original_quantity) ordered,
      ${analysis?'coalesce(initial.quantity,l.original_quantity) first_confirmed,':''}
      case when d.request_id is null then nullif(l.payload->>'requested_delivery','')::timestamptz
        else nullif(d.change->>'requested_delivery','')::timestamptz end due_at,
      coalesce(ship.quantity,0) shipped, coalesce(ship.events,'[]'::jsonb) shipment_events,
      coalesce(rev.events,'[]'::jsonb) revision_events,coalesce(rev.cancelled,false) cancelled
    from lines l
    left join lateral (
      select (a->>'quantity')::numeric quantity from revisions r
        cross join lateral jsonb_array_elements(coalesce(r.change->'lines','[]')) a
      where r.sales=l.sales and a->>'id'=l.id::text and a ? 'quantity'
      order by r.known_at desc,r.request_id desc limit 1
    ) q on true
    ${analysis?`left join lateral (
      select (a->>'quantity')::numeric quantity from revisions r
        cross join lateral jsonb_array_elements(coalesce(r.change->'lines','[]')) a
      where r.sales=l.sales and r.known_at<=l.confirmed_at and a->>'id'=l.id::text and a ? 'quantity'
      order by r.known_at desc,r.request_id desc limit 1
    ) initial on true`:''}
    left join lateral (
      select r.request_id,r.change from revisions r where r.sales=l.sales and r.change ? 'requested_delivery'
      order by r.known_at desc,r.request_id desc limit 1
    ) d on true
    left join lateral (
      select sum(-m.stock_delta) quantity,jsonb_agg(jsonb_build_object('id',m.id,'knownAt',m.created_at,
        'quantity',(-m.stock_delta)::text) order by m.created_at,m.id) events
      from clock cross join public.finished_goods_movements m
      where (m.factory_id,m.sales_line_id,m.product_id,m.unit,m.kind)=(${f},l.id,l.product_id,l.unit,'dispatch')
        and m.stock_delta<0 and m.created_at<=clock.cutoff
    ) ship on true
    left join lateral (
      select bool_or(change->>'cancel'='true') cancelled,
        jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',request_id,'knownAt',known_at,'reason',reason,'cancel',change->'cancel',
          'dueChanged',change ? 'requested_delivery','due',change->'requested_delivery',
          'quantity',(select a->'quantity' from jsonb_array_elements(coalesce(change->'lines','[]')) a
            where a->>'id'=l.id::text limit 1))) order by known_at,request_id) events
      from revisions where sales=l.sales
    ) rev on true
  )`;
  const evidence=`jsonb_build_object('id',x.id,'order',x.order_code,'product',x.product_id,'code',x.product_code,
      'unit',x.unit,'sourceId',x.request_id,'booked',((x.known_at at time zone cfg.zone)::date),
      'recordedAt',x.known_at,'confirmedAt',x.confirmed_at,'due',((x.due_at at time zone cfg.zone)::date),
      'originalDue',nullif(x.payload->>'requested_delivery','')::timestamptz,
      'original',x.original_quantity::text,'ordered',case when x.mapped then x.ordered::text end,
      ${analysis?"'firstConfirmed',case when x.mapped and x.confirmed_at is not null then x.first_confirmed::text end,":''}
      'demand',case when not x.mapped or x.confirmed_at is null or x.shipped>x.ordered then null
        when x.cancelled then x.shipped::text else x.ordered::text end,
      'open',case when not x.mapped or x.confirmed_at is null or x.shipped>x.ordered then null
        when x.cancelled then '0' else (x.ordered-x.shipped)::text end,
      'shipped',x.shipped::text,'cancelled',x.cancelled,'shipments',x.shipment_events,'revisions',x.revision_events)`;
  if(analysis){
    const due='(x.due_at at time zone cfg.zone)::date';
    const period=[analysis.from&&`${due}>='${analysis.from}'::date`,analysis.to&&`${due}<='${analysis.to}'::date`].filter(Boolean);
    return `${ctes} select x.known_at recorded,x.id::text line_id,${evidence} evidence from state x cross join cfg
      ${period.length?`where x.due_at is null or (${period.join(' and ')})`:''}`;
  }
  return `${ctes}
  select jsonb_build_object('asOf',(select cutoff from clock),'zone',(select zone from cfg),'native',coalesce(
    (select jsonb_agg(${evidence}
      order by ${browse?'x.known_at desc,x.id desc':'x.known_at,x.id'}) from (${nativePage}) x cross join cfg),'[]')${stats})`;
}
