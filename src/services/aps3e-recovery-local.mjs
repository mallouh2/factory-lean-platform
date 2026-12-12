import {createHash} from 'node:crypto';
import {demandCoverageSelect,reconcileDemandCoverage} from './aps3a-coverage.mjs';
import {historyUuid} from './aps3b-native.mjs';

// Internal canonical diagnostic. The caller opens one guarded transaction.
export async function readCanonicalRecovery(query,{factory,product,order,lot}) {
  if (![factory,product,lot].every(id=>typeof id==='string'&&historyUuid.test(id)) || !/^PO-\d{7}$/.test(order))
    throw new RangeError('invalid recovery scope');
  const [guard]=await query("select jsonb_build_object('database',current_database(),'port',inet_server_port(),'host',host(inet_server_addr()),'cluster',(pg_control_system()).system_identifier::text,'readOnly',current_setting('transaction_read_only')='on','repeatable',current_setting('transaction_isolation')='repeatable read','snapshot',pg_current_snapshot()::text,'cutoff',statement_timestamp());");
  if (guard?.database!=='factory_lean_quality_local'||guard.port!==29719||guard.host!=='127.0.0.1'||
      guard.cluster!=='7705305281178211340'||!guard.readOnly||!guard.repeatable)
    throw Error('canonical read-only target required');
  const [f,p,l]=[factory,product,lot].map(id=>"'"+id+"'::uuid");
  const sql=[
    'with target as materialized (select j.* from public.production_orders j where j.factory_id='+f+' and j.product_id='+p+" and j.code='"+order+"'),",
    'source as materialized (select t.*,u.id lot,u.quantity_created,u.quantity_available,u.warehouse_quantity,u.xmin::text custody_revision,h.id output,h.entry_id,r.group_id,e.effective_good,e.effective_unfinished,e.effective_scrap_kg,e.execution_key,h.operation_snapshot,private.output_quality(h.factory_id,h.id) quality',
    'from target t join public.production_entries e on (e.factory_id,e.order_id)=(t.factory_id,t.id)',
    'join public.unfinished_lots u on (u.factory_id,u.source_entry_id)=(e.factory_id,e.id) and u.id='+l,
    'join private.manufactured_outputs h on (h.factory_id,h.entry_id,h.item_id,h.product_id,h.unit)=(t.factory_id,e.id,t.id,t.product_id,t.unit)',
    'join private.manufactured_output_lots r on (r.factory_id,r.output_id,r.lot_id,r.group_id)=(h.factory_id,h.id,u.id,u.manufactured_group_id)),',
    'groups as (select g->>\'id\' id,g->>\'quantity\' quantity,g->>\'released\' released, jsonb_array_length(g->\'missing_operations\') remaining_operations,',
    'private.output_received(s.factory_id,s.output,g->>\'id\')::text received,private.output_group_held(s.factory_id,s.output,(g->>\'id\')::uuid) held',
    'from source s cross join lateral jsonb_array_elements(s.quality->\'groups\') g order by id limit 33),',
    'operations as (select c.id is not null configured_center, exists(select from public.work_center_capabilities a where (a.factory_id,a.work_center_id,a.product_id)=(s.factory_id,c.id,s.product_id) and a.rate>0 and a.rate_unit=s.unit) product_capability',
    'from source s cross join lateral jsonb_array_elements(s.quality->\'groups\') g cross join lateral jsonb_array_elements_text(g->\'missing_operations\') op(id)',
    'left join public.work_centers c on c.factory_id=s.factory_id and c.id::text=s.operation_snapshot->op.id->>\'work_center_id\' and not c.archived',
    'where g->>\'id\'=s.group_id::text order by op.id limit 101),',
    'work as (select w.choice,w.quantity::text quantity,j.code,j.status,j.expected_finish,private.output_work_consumed(w.factory_id,w.item_id)::text consumed',
    'from source s join private.manufactured_completion_work w on (w.factory_id,w.lot_id)=(s.factory_id,s.lot) join public.production_orders j on (j.factory_id,j.id)=(w.factory_id,w.item_id) order by w.item_id limit 33),',
    'allocations as (select so.code,so.status,so.promised_delivery,so.requested_delivery,sl.release_when_ready,',
    '(sl.quantity-sl.dispatched_quantity)::text outstanding,coalesce(r.quantity,0)::text reserved,',
    'a.quantity::text linked,a.received_quantity::text received,a.released_quantity::text released',
    'from target t join public.sales_incoming_allocations a on (a.factory_id,a.item_id)=(t.factory_id,t.id)',
    'join public.sales_order_lines sl on (sl.factory_id,sl.id)=(a.factory_id,a.line_id)',
    'join public.sales_orders so on (so.factory_id,so.id)=(sl.factory_id,sl.order_id)',
    'left join public.finished_goods_reservations r on (r.factory_id,r.line_id)=(sl.factory_id,sl.id) order by a.id limit 33)',
    "select jsonb_build_object('order',s.code,'status',s.status,'unit',s.unit,'target',s.target_quantity::text,'plannedFinish',s.expected_finish,",
    "'currentPlanRevision',(select max(revision_no)::text from public.production_plan_revisions pr where (pr.factory_id,pr.item_id)=(s.factory_id,s.id)),",
    "'runEvidence',exists(select from private.production_execution_runs x where (x.factory_id,x.item_id)=(s.factory_id,s.id)),",
    "'recordingEvidence',jsonb_build_object('good',s.effective_good::text,'unfinished',s.effective_unfinished::text,'scrapKg',s.effective_scrap_kg::text,'executionKeyBound',s.execution_key is not null),",
    "'corrections',(select count(*) from public.production_entry_corrections c where c.entry_id=s.entry_id),",
    "'quantityCreated',s.quantity_created::text,'lotQuantityRemaining',s.quantity_available::text,'warehouseQuantity',s.warehouse_quantity::text,'custodyRevision',s.custody_revision,",
    "'qualityRevision',s.quality->>'revision','appliedQualityRevision',s.quality->>'applied_quality_revision','reconciliationPending',s.quality->'reconciliation_pending','rejected',s.quality->>'rejected',",
    "'wipHeld',private.output_group_held(s.factory_id,s.output,s.group_id),",
    "'wipReceipt',private.output_received(s.factory_id,s.output,s.group_id::text)::text,",
    "'historicalDispositionEvents',(select count(*) from private.manufactured_output_events d where (d.factory_id,d.output_id)=(s.factory_id,s.output) and d.operation='DISPOSITION'),",
    "'configuredRemainingOperationCenters',(select count(*) from operations where configured_center),",
    "'remainingOperationsWithProductCapability',(select count(*) from operations where product_capability),",
    "'groups',(select coalesce(jsonb_agg(to_jsonb(groups) order by groups.id),'[]') from groups),",
    "'completionWork',(select coalesce(jsonb_agg(to_jsonb(work) order by work.code),'[]') from work),",
    "'allocations',(select coalesce(jsonb_agg(to_jsonb(allocations) order by allocations.code),'[]') from allocations)) from source s;"
  ].join('\n');
  const [value]=await query(sql);
  if (!value) return {state:'outside-source-scope',operational:false};
  const [coverageData]=await query(demandCoverageSelect({factory,product})+';');
  const coverage=reconcileDemandCoverage(coverageData);
  const [after]=await query("select jsonb_build_object('snapshot',pg_current_snapshot()::text,'readOnly',current_setting('transaction_read_only')='on');");
  if (!after?.readOnly||after.snapshot!==guard.snapshot) throw Error('recovery snapshot identity changed');
  const truncated=[value.groups,value.completionWork,value.allocations].some(rows=>rows.length>32);
  const summary={...value,groups:value.groups.slice(0,32).map(({id,...row})=>row),
    completionWork:value.completionWork.slice(0,32),allocations:value.allocations.slice(0,32)};
  return {version:'aps3e-recovery-opening-v1',state:'evidence-incomplete',cutoff:guard.cutoff,
    snapshot:createHash('sha256').update(JSON.stringify([guard.snapshot,guard.cutoff,summary,coverage.categories])).digest('hex'),
    advisoryOnly:true,operational:false,preferred:null,supportedCustomerRecovery:null,readOnly:guard.readOnly,truncated,
    source:summary,coverage:{state:coverage.status,outstanding:coverage.outstanding??null,net:coverage.net??null,
      categories:coverage.categories??null},
    missing:['authorized-finishing-route-rate-and-yield','dated-quality-release-and-physical-receipt','verified-customer-allocation',
      ...(summary.wipHeld?['quality-hold']:[]),...(truncated?['complete-source-scope']:[])]};
}
