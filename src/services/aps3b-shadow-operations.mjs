// Internal projections run only inside the guarded opening transaction.
// Reuse installed read-only accounting functions. No readiness RPC is used.
import {historyUuid} from './aps3b-native.mjs';

export const operationsVersion='aps3b-opening-operations-v1';

export async function readOpeningOperations(query,factory,limit){
  if(!historyUuid.test(factory)||!Number.isInteger(limit)||limit<1||limit>300) throw Error('invalid operational evidence scope');
  const [readOnly]=await query(`select to_jsonb(current_setting('transaction_read_only')='on'
    and current_setting('transaction_isolation')='repeatable read');`);
  if(!readOnly) throw Error('operational evidence requires the read-only opening transaction');
  const f=`'${factory}'::uuid`;
  const sections={};
  async function read(name,source,select,order){
    const [rows]=await query(`select coalesce(jsonb_agg(to_jsonb(r) order by ${order}),'[]') from (${select} order by ${order} limit ${limit+1}) r;`);
    if(!Array.isArray(rows)) throw Error(`operational evidence unavailable: ${name}`);
    sections[name]={source,truncated:rows.length>limit,rows:rows.slice(0,limit)};
  }
  await read('executionAmounts','public.production_orders + private.ordinary_output_remaining',`
    select o.id as item,o.product_id as product,o.unit,o.status,o.target_quantity::text target,
      o.produced_quantity::text produced,o.good_quantity::text recorded_good,o.accepted_good_quantity::text accepted_good,
      o.rejected_quantity::text rejected,o.quality_rejected_quantity::text quality_rejected,
      private.ordinary_output_remaining(o.factory_id,o.id)::text executable_remaining,
      o.line_id as approved_line,o.actual_line_id,o.actual_start,o.actual_finish,o.start_time approved_start,o.expected_finish approved_finish,
      o.execution_interrupted_at,o.xmin::text revision
    from public.production_orders o where o.factory_id=${f} and (o.status='active' or o.execution_interrupted_at is not null
      or exists(select from private.production_execution_runs x where x.factory_id=o.factory_id and x.item_id=o.id and x.ended_at is null))`,'item');
  await read('recordings','public.production_entries + legacy stock credit and physical acknowledgment records',`
    select e.id as entry,e.order_id as item,o.product_id as product,e.unit,e.created_at as recorded_at,e.accepted_at,
      e.produced::text produced,e.rejected::text rejected,e.effective_good::text effective_good,
      e.effective_unfinished::text unfinished,e.effective_scrap_kg::text scrap_kg,e.effective_startup_kg::text startup_kg,
      e.execution_key as execution_id,e.effective_occurrence_key as occurrence,
      h.id as manufactured_output,legacy.received_good::text legacy_credited,ack.received_at as legacy_acknowledged_at,e.xmin::text revision
    from public.production_entries e join public.production_orders o on (o.factory_id,o.id)=(e.factory_id,e.order_id)
    left join private.manufactured_outputs h on (h.factory_id,h.entry_id)=(e.factory_id,e.id)
    left join public.finished_goods_entry_receipts legacy on (legacy.factory_id,legacy.entry_id)=(e.factory_id,e.id)
    left join public.production_receipt_acknowledgments ack on (ack.factory_id,ack.entry_id)=(e.factory_id,e.id)
    where e.factory_id=${f}`,'entry');
  await read('unfinished','public.unfinished_lots',`
    select w.id as lot,w.source_entry_id as entry,w.manufactured_group_id as output_group,w.quantity_created::text quantity_created,
      w.quantity_available::text quantity_available,w.warehouse_quantity::text warehouse_quantity,w.remaining_work,w.created_at,w.xmin::text revision
    from public.unfinished_lots w where w.factory_id=${f}`,'lot');
  await read('qualityGroups','private.output_quality + private.output_received + private.output_group_held',`
    select h.id as output,h.entry_id as entry,h.item_id as item,h.product_id as product,h.unit,h.quantity::text recorded,
      g->>'id' as output_group,h.created_at, qa->>'revision' quality_revision,
      qa->>'applied_quality_revision' applied_revision,qa->>'reconciliation_pending' reconciliation_pending,
      qa->>'rejected' rejected_on_output,qa is null as quality_pending,
      g->>'quantity' as group_quantity,case when qa is not null then g->>'released' end as released,
      case when g is not null then jsonb_array_length(g->'missing_operations') end missing_operations,
      private.output_received(h.factory_id,h.id,g->>'id')::text received_net,
      case when g is not null then private.output_group_held(h.factory_id,h.id,(g->>'id')::uuid) end as quality_hold
    from private.manufactured_outputs h cross join lateral (select private.output_quality(h.factory_id,h.id) qa) q
    left join lateral jsonb_array_elements(coalesce(qa->'groups',h.recorded_groups)) g on true where h.factory_id=${f}`,'output,output_group');
  await read('receiptEvents','private.manufactured_output_events + public.finished_goods_movements + receipt location binding',`
    select e.id as event,e.output_id as output,e.result->>'group_id' as output_group,e.revision::text revision,e.created_at as physical_at,
      e.result->>'quantity' as quantity,h.unit,h.product_id as product,e.finished_movement_id as finished_movement,
      m.stock_delta::text finished_credit,e.unfinished_movement_id as unfinished_movement,w.warehouse_id
    from private.manufactured_output_events e join private.manufactured_outputs h on (h.factory_id,h.id)=(e.factory_id,e.output_id)
    left join public.finished_goods_movements m on (m.factory_id,m.id)=(e.factory_id,e.finished_movement_id)
    left join private.receipt_warehouses w on (w.factory_id,w.request_id)=(e.factory_id,e.request_id)
    where e.factory_id=${f} and e.operation='RECEIPT'`,'event');
  await read('rawPositions','signed Warehouse ledger + private.production_stock_quantity + private.production_stock_return_pending',`
    select m.id as material,m.unit,m.xmin::text revision,
     case when not coalesce(t.unit_conflict,false) then coalesce(t.physical,0)::text end warehouse_physical,
     coalesce(r.reserved,0)::text warehouse_reserved,case when not coalesce(t.unit_conflict,false)
       then (coalesce(t.physical,0)-coalesce(r.reserved,0))::text end warehouse_unallocated,
     coalesce(t.unit_conflict,false) unit_conflict,
     private.production_stock_quantity(m.factory_id,m.id)::text production_stock_kg,
     coalesce(s.reserved,0)::text retained_projection_all_occurrences_kg,private.production_stock_return_pending(m.factory_id,m.id)::text return_hold_kg
    from public.materials m
    left join lateral (select sum(i.quantity) physical,bool_or(i.unit is distinct from m.unit) unit_conflict
      from public.inventory_transactions i where (i.factory_id,i.material_id)=(m.factory_id,m.id)) t on true
    left join lateral (select sum(i.quantity) reserved from public.inventory_reservations i
      where (i.factory_id,i.material_id)=(m.factory_id,m.id) and i.released_at is null) r on true
    left join lateral (select sum(i.reserved) reserved from private.production_stock_reservations i
      where (i.factory_id,i.material_id)=(m.factory_id,m.id)) s on true
    where m.factory_id=${f}`,'material');
  await read('orderCustody','private.material_request_progress + private.material_return_balance',`
    select m.id as request,m.production_item_id as item,m.material_id as material,m.unit,m.status,m.revision::text revision,
      m.issued_at,m.received_at,p.issued::text issued,p.consumed::text consumed,p.reserved::text reserved,
      case when p.request_id is not null then b->>'returned' end returned,
      case when p.request_id is not null then b->>'pending' end return_pending
    from public.material_requests m left join private.material_request_progress p on (p.factory_id,p.request_id)=(m.factory_id,m.id)
    cross join lateral (select private.material_return_balance(m.factory_id,m.id) b) r
    where m.factory_id=${f} and m.material_id is not null`,'request');
  await read('stockDebits','private.production_stock_consumption',`
    select c.entry_id as entry,c.material_id as material,c.quantity::text as quantity,c.xmin::text revision
    from private.production_stock_consumption c where c.factory_id=${f}`,'entry,material');
  await read('dispatchRules','private.sales_dispatch_scope_allowed + private.pooled_dispatch_available + private.sales_order_pool_ready',`
    select l.id as line,l.order_id as customer_order,l.product_id as product,l.unit,l.quantity::text confirmed,l.dispatched_quantity::text dispatched,
      (l.quantity-l.dispatched_quantity)::text outstanding,coalesce(r.quantity,0)::text reserved,l.release_when_ready as release_separately,
      s.approved_at,s.requested_delivery,l.xmin::text revision,
      private.sales_dispatch_scope_allowed(l.factory_id,l.order_id,l.id,null) as line_scope_allowed,
      private.sales_order_pool_ready(l.factory_id,l.order_id) as whole_order_pool_ready,
      private.pooled_dispatch_available(l.factory_id,l.id)::text as pooled_quantity,
      private.output_pool_held(l.factory_id,l.product_id,l.unit) as pool_quality_hold
    from public.sales_order_lines l join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.order_id)
    left join public.finished_goods_reservations r on (r.factory_id,r.line_id)=(l.factory_id,l.id)
    where l.factory_id=${f} and s.status='approved' and l.quantity>l.dispatched_quantity`,'line');
  return sections;
}

// Convert the exact decimal scale only for arithmetic, never to JS Number.
function quantityDifference(first,...debits){
  const values=[first,...debits];
  if(!values.every(value=>typeof value==='string'&&/^\d+(\.\d+)?$/.test(value))) return null;
  const scale=Math.max(...values.map(v=>(v.split('.')[1]??'').length));
  const integer=v=>{const [a,b='']=v.split('.');return BigInt(a+b.padEnd(scale,'0'));};
  const result=debits.reduce((n,v)=>n-integer(v),integer(first));
  if(result<0n) return null;
  if(scale===0) return result.toString();
  const digits=result.toString().padStart(scale+1,'0');
  return `${digits.slice(0,-scale)}.${digits.slice(-scale)}`;
}

export function interpretOpeningOperations(groups){
  const rows=name=>groups[name].rows;
  const mappings=(needs,build)=>needs.every(name=>groups[name]&&!groups[name].truncated)?build():null;
  return {version:operationsVersion,
    execution:mappings(['executionAmounts','execution','transfers','recordings','stockDebits'],()=>rows('executionAmounts').map(job=>{
      const recordings=rows('recordings').filter(r=>r.item===job.item).map(r=>r.entry);
      return {item:job.item,product:job.product,unit:job.unit,revision:job.revision,recordings,
        runs:rows('execution').filter(r=>r.item_id===job.item).map(r=>({id:r.id,line:r.line_id,state:r.state,started:r.started_at})),
        transfers:rows('transfers').filter(r=>r.order_id===job.item).map(r=>r.id),executableRemaining:job.executable_remaining,
        recordedConsumption:rows('stockDebits').filter(r=>recordings.includes(r.entry)),
        status:'quantity-evidence-only',restriction:'canonical-continuation-unverified'};
    })),
    custody:mappings(['orderCustody'],()=>rows('orderCustody').map(r=>{
      const held=quantityDifference(r.issued,r.consumed,r.returned);
      const uncommittedHeld=quantityDifference(r.issued,r.consumed,r.returned,r.return_pending);
      return {...r,held,uncommittedHeld,restriction:held===null||uncommittedHeld===null?
        'unmapped-or-unreconciled-custody':'opening-custody-excluded-from-shared-free-stock'};
    })),
    output:mappings(['qualityGroups','recordings','unfinished','receiptEvents'],()=>({
      legacy:rows('recordings').filter(r=>!r.manufactured_output).map(r=>({entry:r.entry,product:r.product,unit:r.unit,revision:r.revision,
        credited:r.legacy_credited,physicallyAcknowledgedAt:r.legacy_acknowledged_at,unfinished:r.unfinished,
        restriction:r.legacy_credited===null?'legacy-credit-not-evidenced':'legacy-credit-never-receive-again'})),
      manufactured:rows('qualityGroups').map(g=>{
        const pendingFinished=g.quality_pending||g.missing_operations!==0?null:quantityDifference(g.released,g.received_net);
        return {...g,pendingFinished,futureAvailableAt:null,restriction:g.quality_pending?'quality-pending':
          g.reconciliation_pending==='true'?'quality-reconciliation-pending':g.missing_operations!==0?'unfinished-or-unclassified':
            g.quality_hold?'quality-held':pendingFinished===null?'release-and-receipt-unreconciled':'physical-receipt-timing-unverified'};
      }),
    })),
    dispatch:mappings(['dispatchRules'],()=>rows('dispatchRules').map(d=>({...d,futureDispatchAt:null,
      restriction:'authorization-dispatch-time-and-physical-pick-remain-separate'}))),operational:false};
}
