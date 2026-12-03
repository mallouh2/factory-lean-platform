import {decimalCompare, decimalSubtract, quantityValid} from '../utils/quality-quantities.mjs';

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function demandCoverageScope(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).sort().join() !== 'factory,product' ||
      typeof input.factory !== 'string' || typeof input.product !== 'string' ||
      !uuid.test(input.factory) || !uuid.test(input.product)) throw {code:'22023'};
  return {factory:input.factory.toLowerCase(), product:input.product.toLowerCase()};
}

// This capture runs only in the canonical adapter's permission-checked, read-only snapshot.
export function demandCoverageSelect(input) {
  const {factory, product} = demandCoverageScope(input);
  const f = `'${factory}'::uuid`, p = `'${product}'::uuid`;
  return `with
  product as (
    select id,code,name,name_ar,stock_unit unit,supply_source
    from public.products where (factory_id,id)=(${f},${p}) and stage='finished'
  ), demand as materialized (
    select l.id,s.code reference,s.requested_delivery requested,l.release_when_ready partial_release,
      (l.quantity-l.dispatched_quantity) outstanding,coalesce(r.quantity,0) reserved,
      private.sales_receipt_priority(${f},l.id) priority,s.created_at
    from product p join public.sales_order_lines l on (l.factory_id,l.product_id,l.unit)=(${f},p.id,p.unit)
    join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.order_id) and s.status='approved'
    left join public.finished_goods_reservations r on (r.factory_id,r.line_id)=(l.factory_id,l.id)
    where l.quantity>l.dispatched_quantity
    order by priority,s.requested_delivery nulls last,s.created_at,l.id limit 101
  ), physical_sources as materialized (
    select s.id,s.quantity_available,private.source_reserved(${f},s.id) committed,
      private.output_source_held(${f},s.entry_id) held
    from product p join public.finished_goods_sources s on (s.factory_id,s.product_id,s.unit)=(${f},p.id,p.unit)
  ), physical_links as materialized (
    select r.sales_line_id line,r.quantity,s.held,s.id is not null valid
    from demand d join public.finished_goods_source_reservations r on (r.factory_id,r.sales_line_id)=(${f},d.id)
    left join physical_sources s on s.id=r.source_id
  ), stock as (
    select coalesce(b.on_hand,0) on_hand,coalesce(b.reserved,0) reserved,coalesce(u.quantity,0) pool,
      private.output_pool_held(${f},p.id,p.unit) pool_held,private.output_stock_free(${f},p.id,p.unit) free,
      coalesce(b.reserved,0)=(select coalesce(sum(reserved),0) from demand)
      and coalesce(b.on_hand,0)=coalesce(u.quantity,0)+(select coalesce(sum(quantity_available),0) from physical_sources)
      and not exists(select from physical_sources where committed>quantity_available)
      and not exists(select from physical_links where not valid)
      and coalesce(b.reserved,0)-(select coalesce(sum(quantity),0) from physical_links)<=coalesce(u.quantity,0)
      and not exists(select from demand d where reserved<
        (select coalesce(sum(l.quantity),0) from physical_links l where l.line=d.id)) consistent
    from product p left join public.finished_goods_balances b on (b.factory_id,b.product_id,b.unit)=(${f},p.id,p.unit)
    left join private.finished_goods_unattributed u on (u.factory_id,u.product_id,u.unit)=(${f},p.id,p.unit)
  ), links as materialized (
    select a.id,a.line_id line,a.item_id item,a.quantity,a.received_quantity,a.released_quantity,
      (select sum(c.proposed_quantity)
       from private.aps_combined_demand_links c join private.aps_combined_order_drafts draft
         using (factory_id,parent_order_id)
       where (c.factory_id,c.parent_order_id,c.sales_line_id)=(${f},a.item_id,a.line_id)
         and draft.confirmed_at is not null) original_quantity
    from demand d join public.sales_incoming_allocations a on (a.factory_id,a.line_id)=(${f},d.id)
    where a.quantity>0 or a.received_quantity>0 or a.released_quantity>0
    order by a.line_id,a.item_id limit 501
  ), item_rows as materialized (
    select o.id,o.code reference,o.status,o.expected_finish finish,o.start_time starts,o.line_id,p.unit,
      o.actual_start,o.actual_finish,o.target_quantity,
      d.total_quantity original_target,d.confirmed_at original_at,
      (o.product_id,o.unit)=(p.id,p.unit) compatible,
      private.quality_production_remaining(${f},o.id) available,
      private.output_pending(${f},o.id) pending,private.output_work_held(${f},o.id) held,
      exists(select from private.manufactured_outputs h
        cross join lateral jsonb_array_elements(coalesce(
          (select result->'groups' from private.manufactured_output_events e where (e.factory_id,e.output_id)=(${f},h.id)
            and e.operation='CORRECTION' order by e.revision desc limit 1),h.recorded_groups)) g
        where (h.factory_id,h.item_id)=(${f},o.id) and private.output_quality(${f},h.id) is null
          and jsonb_array_length(g->'missing_operations')=0 and not private.output_group_held(${f},h.id,(g->>'id')::uuid)
          and (g->>'quantity')::numeric>private.output_received(${f},h.id,g->>'id')) awaiting_quality,
      (select coalesce(sum(a.quantity),0) from public.sales_incoming_allocations a
        where (a.factory_id,a.item_id)=(${f},o.id)) total_allocated,
      d.confirmed_at is not null combined,
      coalesce(r.request_type='APS_COMBINED',false) requires_combination
    from product p cross join (select distinct item from links) l
    join public.production_orders o on (o.factory_id,o.id)=(${f},l.item)
    left join public.production_requests r on (r.factory_id,r.id)=(o.factory_id,o.request_id)
    left join private.aps_combined_order_drafts d on (d.factory_id,d.parent_order_id)=(${f},o.id) and d.confirmed_at is not null
  ), order_recordings as (
    select i.id, sum(e.effective_good)::text finished,
      sum(coalesce(e.effective_unfinished,0))::text unfinished,
      sum((private.output_quality(${f},h.id)->>'rejected')::numeric)::text quality_rejected
    from item_rows i join public.production_entries e on (e.factory_id,e.order_id,e.unit)=(${f},i.id,i.unit)
    left join private.manufactured_outputs h on (h.factory_id,h.entry_id)=(${f},e.id)
    where i.compatible
    group by i.id
  ), order_lots as (
    select i.id,sum(l.warehouse_quantity)::text stored_wip
    from item_rows i join public.production_entries e on (e.factory_id,e.order_id,e.unit)=(${f},i.id,i.unit)
    join public.unfinished_lots l on (l.factory_id,l.source_entry_id)=(${f},e.id)
    where i.compatible and l.manufactured_group_id is not null
      and not exists(select from private.manufactured_completion_work w where (w.factory_id,w.lot_id)=(${f},l.id))
    group by i.id
  ), order_receipts as (
    select i.id item,r.*
    from item_rows i cross join lateral (
      select m.id,m.created_at at,m.stock_delta::text quantity,'production_receipt' kind,
        a.name_snapshot warehouse,a.name_ar_snapshot warehouse_ar
      from public.production_entries e join public.finished_goods_movements m
        on (m.factory_id,m.entry_id,m.unit)=(${f},e.id,i.unit) and m.kind='production_receipt' and m.stock_delta>0
      left join private.receipt_warehouses a on (a.factory_id,a.movement_id)=(${f},m.id)
      where (e.factory_id,e.order_id,e.unit)=(${f},i.id,i.unit)
      union all
      select m.id,m.created_at,m.location_delta::text,'wip_receipt',coalesce(a.name_snapshot,e.result->>'location'),a.name_ar_snapshot
      from private.manufactured_outputs h join private.manufactured_output_events e on (e.factory_id,e.output_id)=(${f},h.id)
      join public.unfinished_movements m on (m.factory_id,m.id)=(${f},e.unfinished_movement_id)
      left join private.receipt_warehouses a on (a.factory_id,a.movement_id)=(${f},m.id)
      where (h.factory_id,h.item_id,h.unit)=(${f},i.id,i.unit) and e.operation='RECEIPT'
        and m.kind='warehouse_receipt' and m.location_delta>0
      order by at desc,id desc limit 11
    ) r where i.compatible
  ), target_changes as (
    select i.id item,c.created_at at,c.payload->>'previous_target' previous,c.payload->>'remaining_target' revised,
      c.payload->>'quantity' quantity
    from item_rows i cross join lateral (
      select c.created_at,c.payload
      from public.fulfillment_commands c join links l on c.payload->>'incoming_allocation'=l.id::text
      where (c.factory_id,c.result_id)=(${f},i.id) and l.item=i.id
        and c.operation in ('APS_EXISTING_STOCK_RECONCILIATION','APS_RECEIPT_RECONCILIATION')
      order by c.created_at desc,c.request_id desc limit 1
    ) c where i.compatible
  ), events as (
    select m.id,m.kind, m.created_at at,
      abs(m.stock_delta)::text quantity,o.code production,s.code sales,w.name warehouse,w.name_ar warehouse_ar
    from product p join public.finished_goods_movements m on (m.factory_id,m.product_id,m.unit)=(${f},p.id,p.unit)
    left join public.sales_order_lines d on (d.factory_id,d.id)=(m.factory_id,m.sales_line_id)
    left join public.sales_orders s on (s.factory_id,s.id)=(d.factory_id,d.order_id)
    left join public.production_entries e on (e.factory_id,e.id)=(m.factory_id,m.entry_id)
    left join public.production_orders o on (o.factory_id,o.id)=(e.factory_id,e.order_id)
    left join private.receipt_warehouses a on (a.factory_id,a.movement_id)=(m.factory_id,m.id)
    left join private.stock_receipt_warehouses b on (b.factory_id,b.movement_id)=(m.factory_id,m.id)
    left join public.factory_warehouses w on (w.factory_id,w.id)=(m.factory_id,coalesce(a.warehouse_id,b.warehouse_id))
    where (m.kind in ('production_receipt','external_receipt','opening_balance') and m.stock_delta>0)
       or (m.kind='dispatch' and m.stock_delta<0)
    order by m.created_at desc,m.id desc limit 31
  ), purchased as (
    select r.code,r.quantity::text quantity
    from product p join public.purchase_requisitions r on (r.factory_id,r.product_id,r.unit)=(${f},p.id,p.unit)
    where r.status in ('ORDERED','READY_FOR_RECEIPT') and r.receipt_movement_id is null
    order by r.created_at desc,r.id limit 31
  )
  select jsonb_build_object(
    'asOf',statement_timestamp(),'product',(select to_jsonb(p) from product p),
    'stock',(select jsonb_build_object('onHand',on_hand::text,'reserved',reserved::text,'free',free::text,'consistent',consistent) from stock),
    'demand',(select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'reference',d.reference,'requested',d.requested,
      'partialRelease',d.partial_release,'outstanding',d.outstanding::text,'reserved',d.reserved::text,
      'blockedPhysical',(select coalesce(sum(l.quantity) filter(where l.held),0) +
        case when coalesce((select pool_held from stock),false)
        then greatest(d.reserved-coalesce(sum(l.quantity),0),0) else 0 end from physical_links l where l.line=d.id)::text)
      order by d.priority,d.requested nulls last,d.created_at,d.id),'[]') from demand d),
    'links',(select coalesce(jsonb_agg(jsonb_build_object('line',line,'item',item,'quantity',quantity::text,
      'received',received_quantity::text,'released',released_quantity::text,'original',original_quantity::text)
      order by line,item),'[]') from links),
    'items',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'reference',reference,'status',status,'finish',finish,
      'starts',starts,'line',line_id,'available',available::text,'pending',pending::text,'held',held,'awaitingQuality',awaiting_quality,
      'totalAllocated',total_allocated::text,'compatible',compatible,'combined',combined,
      'actualStart',actual_start,'actualFinish',actual_finish,
      'record',jsonb_build_object('target',target_quantity::text,'originalTarget',original_target::text,'originalAt',original_at,
        'finished',r.finished,'unfinished',r.unfinished,'qualityRejected',r.quality_rejected,'storedWip',w.stored_wip,
        'targetChange',(select to_jsonb(c)-'item' from target_changes c where c.item=i.id),
        'receipts',(select coalesce(jsonb_agg(to_jsonb(x)-'item' order by at desc,x.id desc),'[]') from order_receipts x where x.item=i.id)),
      'requiresCombination',requires_combination) order by reference),'[]')
      from item_rows i left join order_recordings r using (id) left join order_lots w using (id)),
    'events',(select coalesce(jsonb_agg(to_jsonb(e) order by at desc,id desc),'[]') from events e),
    'purchased',(select coalesce(jsonb_agg(to_jsonb(x) order by code),'[]') from purchased x),
    'otherCandidate',exists(select from demand d
      where d.outstanding>d.reserved+coalesce((select sum(a.quantity) from links a where a.line=d.id),0)
      and (
        exists(select from private.sales_incoming_candidates(${f},d.id) c where c.free_quantity>0)
        or exists(select from product p join public.production_orders o on (o.factory_id,o.product_id,o.unit)=(${f},p.id,p.unit)
          join public.production_requests r on (r.factory_id,r.id)=(o.factory_id,o.request_id)
          where r.sales_order_line_id=d.id and o.status in ('planned','active') and not exists(
            select from public.sales_incoming_allocations a
            where (a.factory_id,a.item_id,a.line_id)=(${f},o.id,d.id) and a.quantity>0))
      )),
    'otherUnits',exists(select from product p join public.sales_order_lines l on (l.factory_id,l.product_id)=(${f},p.id)
      join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.order_id)
      where s.status='approved' and l.quantity>l.dispatched_quantity and l.unit is distinct from p.unit)
  )`;
}

const sum = (quantities) => quantities.reduce((total, value) => decimalSubtract(total, `-${value}`), '0');
const min = (a,b) => decimalCompare(a,b)<=0?a:b;
const positive = value => decimalCompare(value,'0')===1;
const natural = (value,unit) => typeof value==='string' && (decimalCompare(value,'0')===0||quantityValid(value,unit));
const by = (rows,key) => {
  const result = new Map();
  for (const row of rows) {
    if (!result.has(row[key])) result.set(row[key],[]);
    result.get(row[key]).push(row);
  }
  return result;
};

export function reconcileDemandCoverage(source) {
  const {product,stock,demand,links,items,events,purchased,asOf}=source;
  if (!product) return {status:'notFound'};
  const {unit}=product;
  if (!['meter','piece','kg'].includes(unit)) return {status:'incomplete',reason:'unit'};
  const valid = value => natural(value,unit);
  if (!Number.isFinite(Date.parse(asOf)) || demand.length>100 || links.length>500)
    return {status:'incomplete',reason:'scope'};
  const amounts = [stock.onHand,stock.reserved,stock.free,
    ...demand.flatMap(d=>[d.outstanding,d.reserved,d.blockedPhysical]),
    ...links.flatMap(l=>[l.quantity,l.received,l.released])];
  if (!amounts.every(valid)) return {status:'incomplete',reason:'data'};

  const orders = new Map(demand.map(row=>[row.id,{...row,links:[]}]));
  const allocations = by(links,'line');
  for (const row of orders.values()) {
    const allocated=sum((allocations.get(row.id)??[]).map(l=>l.quantity));
    if (decimalCompare(sum([allocated,row.reserved]),row.outstanding)>0 ||
        decimalCompare(row.blockedPhysical,row.reserved)>0) return {status:'incomplete',reason:'data'};
    row.physical=stock.consistent?decimalSubtract(row.reserved,row.blockedPhysical):'0';
  }
  const sources = new Map(items.map(item=>[item.id,item]));
  const supply = [];
  let incoming = '0';
  for (const [id, rows] of by(links,'item')) {
    const item = sources.get(id);
    const allocated=sum(rows.map(l=>l.quantity));
    const validSource=item?.compatible && (!item.requiresCombination || item.combined) && valid(item.totalAllocated) &&
      decimalCompare(item.totalAllocated,allocated)===0 && valid(item.available) && valid(item.pending);
    const covered=validSource&&!item.held?min(allocated,item.available):'0';
    incoming=sum([incoming,covered]);
    const gap=decimalSubtract(allocated,covered);
    const productionState=item?.status==='completed'?'completed':item?.status==='active'?'active':
      item?.status==='planned'?(item.line&&item.starts&&item.finish?'scheduled':'unscheduled'):'unresolved';
    const state=!validSource?'unresolved':item.held?'held':item.awaitingQuality?'awaitingQuality':
      positive(item.pending)?'awaitingReceipt':productionState;
    const timing=Date.parse(item?.finish);
    const finish=(state==='scheduled'||state==='active') && Number.isFinite(timing) && timing>Date.parse(asOf)?item.finish:null;
    const evidence={id,reference:item?.compatible?item.reference:null,combined:item?.combined??false,allocated,covered,gap,state,productionState,finish,
      plannedFinish:item?.compatible&&Number.isFinite(timing)?item.finish:null,
      actualStart:item?.compatible?item.actualStart??null:null,actualFinish:item?.compatible?item.actualFinish??null:null,
      record:item?.compatible?item.record??null:null,
      overdue:Number.isFinite(timing)&&timing<=Date.parse(asOf)&&(state==='scheduled'||state==='active')};
    supply.push(evidence);
    for(const row of rows) orders.get(row.line).links.push({...row,reference:evidence.reference,
      state,finish,overdue:evidence.overdue,sharedUnresolved:positive(gap)});
  }

  const outstanding=sum(demand.map(d=>d.outstanding));
  const physical=sum([...orders.values()].map(row=>row.physical));
  const reserved=sum(demand.map(d=>d.reserved));
  const allocated=sum(links.map(l=>l.quantity));
  const disputed=sum([decimalSubtract(reserved,physical),decimalSubtract(allocated,incoming)]);
  const unassigned=decimalSubtract(outstanding,sum([reserved,allocated]));
  const other=stock.consistent?min(stock.free,unassigned):'0';
  const afterOther=decimalSubtract(unassigned,other);
  const alternativesUnknown=!stock.consistent||source.otherCandidate||purchased.length>0;
  const uncovered=alternativesUnknown?'0':afterOther;
  const unresolved=sum([disputed,alternativesUnknown?afterOther:'0']);
  const net=positive(unresolved)?null:uncovered;
  const categories={physical,incoming,other,uncovered,unresolved};
  if (sum(Object.values(categories))!==outstanding) return {status:'incomplete',reason:'data'};

  return {status:'ready',asOf,product,stock,outstanding,categories,net,
    quantityCovered:sum([physical,incoming,other]),timelyCoverage:null,otherUnits:source.otherUnits,
    reasons:{stock:!stock.consistent,shared:positive(decimalSubtract(allocated,incoming)),
      heldPhysical:positive(decimalSubtract(reserved,physical)),alternative:alternativesUnknown},
    orders:[...orders.values()],supply,events:events.slice(0,30),eventsTruncated:events.length>30,
    purchased:purchased.slice(0,30),purchasedTruncated:purchased.length>30};
}
