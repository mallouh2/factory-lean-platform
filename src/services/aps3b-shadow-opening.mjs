import {createHash} from 'node:crypto';
import {historyUuid} from './aps3b-native.mjs';
import {readCanonicalShadowEligibility} from './aps3b-shadow-canonical.mjs';
import {interpretOpeningOperations,readOpeningOperations} from './aps3b-shadow-operations.mjs';

export const openingVersion='aps3b-canonical-opening-v1';
const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])):value;
const digest=value=>createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
function immutable(value){
  if(value&&typeof value==='object'){Object.values(value).forEach(immutable);Object.freeze(value);}
  return value;
}

// Explicit projections omit customer and staff names, notes and command payloads.
// Query the bounded factory, including competitors outside the focus product.
const sources={
  products:['public.products','id','code unit stock_unit stage product_kind diameter length length_parent_id piece_length_m unit_weight_kg minimum_stock maximum_stock supply_mode'],
  sales:['public.sales_orders','id','code status created_at approved_at requested_delivery promised_delivery'],
  demand:['public.sales_order_lines','id','order_id product_id unit quantity dispatched_quantity release_when_ready'],
  salesRevisions:['public.fulfillment_commands','request_id','result_id operation created_at',"t.operation in ('create','approve','change','cancel','dispatch')"],
  finished:['public.finished_goods_balances','product_id unit','on_hand reserved'],
  allocations:['public.finished_goods_reservations','id','line_id quantity'],
  allocatedLots:['public.finished_goods_source_reservations','sales_line_id source_id','quantity'],
  finishedLots:['public.finished_goods_sources','id','product_id item_id unit quantity_available quantity_credited quantity_identified recorded_at origin_occurrence_key'],
  warehouses:['public.factory_warehouses','id','storage_class active revision'],
  outputLots:['private.manufactured_output_lots','output_id group_id lot_id','classification demand_item_id location'],
  output:['private.manufactured_outputs','id','item_id product_id unit quantity posting_version created_at'],
  outputPolicy:['private.manufactured_output_activation','factory_id','enabled revision first_activated_at changed_at'],
  requests:['public.production_requests','id','request_type sales_order_line_id priority required_by created_at'],
  jobs:['public.production_orders','id','product_id unit status line_id actual_line_id request_id code target_quantity remaining_quantity produced_quantity accepted_remaining_quantity start_time expected_finish planning_locked_at actual_start actual_finish execution_interrupted_at'],
  planRevisions:['public.production_plan_revisions','item_id revision_no','event after_line_id after_start after_finish changed_at'],
  execution:['private.production_execution_runs','id','item_id state line_id started_at ended_at effective_start effective_finish','t.ended_at is null'],
  lines:['public.production_lines','id','archived paused_at'],
  centers:['public.work_centers','id','line_id archived status dependency_mode impact_scope order_id'],
  transfers:['public.production_transfers','id','original_id alternative_id order_id created_at ended_at','t.ended_at is null'],
  routing:['public.production_routing_steps','id','product_id position kind line_id work_center_id output_product_id'],
  capabilities:['public.work_center_capabilities','work_center_id product_id','rate rate_unit setup_minutes'],
  shifts:['private.production_shift_schedule_revisions','id','revision_no effective_from recorded_at timezone definition_hash definitions'],
  maintenance:['public.maintenance_schedules','id','state planned_start planned_end hold_started_at released_at revision confirmed_at'],
  maintenanceResources:['public.maintenance_schedule_resources','schedule_id resource_kind machine_id line_id','impact_reason'],
  openStops:['public.downtime_events','id','work_center_id line_id started_at expected_restart blocking_at_start impact_scope_at_start','t.ended_at is null'],
  recipes:['public.bom_versions','id','product_id version batch_quantity output_unit created_at'],
  ingredients:['public.bom_items','id','bom_id material_id quantity unit waste_allowance'],
  materials:['public.materials','id','unit inventory_kind minimum_stock maximum_stock'],
  materialLedger:['public.inventory_transactions','id','material_id quantity kind unit created_at'],
  materialReservations:['public.inventory_reservations','id','material_id order_id quantity released_at','t.released_at is null'],
  stockReservations:['private.production_stock_reservations','item_id occurrence_key material_id','required reserved expected_output updated_at'],
  stockMovements:['private.production_stock_movements','id','material_id quantity kind created_at'],
  custody:['private.material_source_custody','request_id source_id','quantity consumed'],
  custodyReservations:['private.material_source_reservations','request_id source_id','quantity'],
  materialRequests:['public.material_requests','id','material_id production_item_id quantity unit status revision created_at issued_at received_at'],
  purchaseRequests:['public.purchase_requisitions','id','material_id product_id quantity unit status revision created_at received_at'],
  purchases:['public.purchase_orders','id','requisition_id created_at'],
  supplyReceipts:['public.goods_receipts','id','purchase_order_id material_id quantity created_at'],
  changeoverContext:['private.aps_changeover_context','id','line_id predecessor successor equipment_revision epoch created_at'],
  changeoverEstimates:['private.aps_changeover_estimate','context_id metric recorded_at','adoption_key policy_version model_version review_at estimate'],
  changeoverInvalidations:['private.aps_changeover_estimate_invalidations','adoption_key recorded_at',''],
  planningPolicy:['private.aps_changeover_settings','revision line_id','planning_enabled adoption_mode automatic_opt_in time_policy_version scrap_policy_version recorded_at'],
  restartEstimates:['private.aps_restart_estimate','protocol_id published_at','estimate'],
  restartPolicies:['private.aps_restart_qualification_policy','line_id metric version','approved_at parameters'],
  coverage:['private.aps_demand_coverage_decisions','revision','action effective_on through_on incident_id zone recorded_at'],
};

function projection(name,[relation,identity,fields,filter],factory,limit){
  const order=identity.split(' ').map(column=>`t.${column}`).join(',');
  const columns=[...new Set([...identity.split(' '),...fields.split(' ')])].filter(Boolean).map(column=>`t.${column}::text as ${column}`);
  return `select jsonb_build_object('name','${name}','source','${relation}','rows',coalesce(jsonb_agg(to_jsonb(s)-'_order' order by s._order),'[]'))
    from (select ${columns.join(',')},t.xmin::text as row_revision,row_number() over(order by ${order}) _order
      from ${relation} t where t.factory_id='${factory}'::uuid${filter?` and ${filter}`:''} order by ${order} limit ${limit+1}) s;`;
}

export async function collectCanonicalShadowOpening(query,{factory,product,horizonHours=168,limit=300,authorization,reconcile=false}) {
  if(!historyUuid.test(factory)||!historyUuid.test(product)||authorization!=='owner-local-qa-shadow-3b3d'||
    !Number.isInteger(horizonHours)||horizonHours<1||horizonHours>336||!Number.isInteger(limit)||limit<1||limit>300)
    throw new TypeError('invalid authorized opening scope');
  // Must be the first snapshot-taking statement after BEGIN and SET LOCAL.
  const [start]=await query(`select jsonb_build_object('database',current_database(),'port',inet_server_port(),
    'host',host(inet_server_addr()),'cluster',(pg_control_system()).system_identifier::text,
    'readOnly',current_setting('transaction_read_only')='on','repeatable',current_setting('transaction_isolation')='repeatable read',
    'transactionStart',transaction_timestamp(),'firstStatement',statement_timestamp(),'firstSample',clock_timestamp(),
    'visibility',pg_current_snapshot()::text);`);
  if(start?.database!=='factory_lean_quality_local'||start.host!=='127.0.0.1'||start.port!==29719||
    start.cluster!=='7705305281178211340'||!start.readOnly||!start.repeatable) throw Error('canonical read-only target required');
  const eligibility=await readCanonicalShadowEligibility(query,{factory,product});
  if(eligibility.reason==='productOutsideScope') return eligibility;
  const [site]=await query(`select jsonb_build_object('timezone',timezone,'working_days_mask',working_days_mask::text,
    'workday_start',workday_start::text,'workday_end',workday_end::text,'structure_version',structure_version::text,
    'row_revision',xmin::text,'is_demo',is_demo) from public.factories where id='${factory}'::uuid;`);
  const groups={};
  for(const [name,spec] of Object.entries(sources)){
    const [section]=await query(projection(name,spec,factory,limit));
    if(section?.source!==spec[0]||!Array.isArray(section.rows)) throw Error(`unavailable required reader ${name}`);
    groups[name]={source:section.source,truncated:section.rows.length>limit,rows:section.rows.slice(0,limit)};
  }
  const [confirmed]=await query(`select coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]') from (
    select l.id,l.order_id,l.product_id,l.unit,l.quantity::text as confirmed,l.dispatched_quantity::text as dispatched,
      greatest(0,l.quantity-l.dispatched_quantity)::text as remaining,s.requested_delivery,s.promised_delivery,s.approved_at,
      (select coalesce(sum(r.quantity),0)::text from public.finished_goods_reservations r
        where (r.factory_id,r.line_id)=(l.factory_id,l.id)) as reserved,l.release_when_ready,
      greatest(0,l.quantity-l.dispatched_quantity-(select coalesce(sum(r.quantity),0) from public.finished_goods_reservations r
        where (r.factory_id,r.line_id)=(l.factory_id,l.id)))::text as unreserved
    from public.sales_order_lines l join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.order_id)
    where l.factory_id='${factory}'::uuid and s.status='approved' order by l.id limit ${limit+1}) c;`);
  if(!Array.isArray(confirmed)) throw Error('confirmed demand collection unavailable');
  groups.confirmed={source:'public.sales_orders + public.sales_order_lines + public.finished_goods_reservations',
    truncated:confirmed.length>limit,rows:confirmed.slice(0,limit)};
  const [stock]=await query(`select coalesce(jsonb_agg(to_jsonb(s) order by s.product_id,s.unit),'[]') from (
    select b.product_id,b.unit,b.on_hand::text as physical,b.reserved::text as reserved,
      (b.on_hand-b.reserved)::text as unallocated_book,null::text as usable,
      'quality-and-custody-mapping-required' as usable_status
    from public.finished_goods_balances b where b.factory_id='${factory}'::uuid order by b.product_id,b.unit limit ${limit+1}) s;`);
  if(!Array.isArray(stock)) throw Error('finished stock collection unavailable');
  groups.finishedPosition={source:'public.finished_goods_balances',truncated:stock.length>limit,rows:stock.slice(0,limit)};
  if(reconcile) Object.assign(groups,await readOpeningOperations(query,factory,limit));
  const [evidence]=await query(`select jsonb_build_object('descriptive',(select jsonb_build_object('revision',revision::text,'sourceDigest',source_digest,
    'capturedAt',captured_at,'state',analysis->>'state','imports',analysis->'imports') from private.aps_demand_analysis_versions
    where (factory_id,product_id)=('${factory}','${product}') order by revision desc limit 1),
    'forecast',(select jsonb_build_object('revision',revision::text,'result',result,'completedAt',completed_at) from private.aps_demand_forecast_evaluations
    where (factory_id,product_id)=('${factory}','${product}') and completed_at is not null order by revision desc limit 1),
    'reliability',(select coalesce(jsonb_agg(to_jsonb(p) order by p.plan_id),'[]') from (select plan_id,lineage,recorded_at,invalidated_at,invalidation_reason,
      plan#>'{scope}' scope,plan->'horizon' horizon from private.aps_forecast_reliability_plans
      where (factory_id,product_id)=('${factory}','${product}') order by plan_id limit ${limit+1}) p));`);
  const [end]=await query(`select jsonb_build_object('sample',clock_timestamp(),'visibility',pg_current_snapshot()::text,'readOnly',current_setting('transaction_read_only')='on');`);
  if(end?.visibility!==start.visibility||!end.readOnly||!site||!evidence) throw Error('canonical snapshot consistency lost');
  const truncation=Object.entries(groups).filter(([,part])=>part.truncated).map(([name])=>name);
  if(evidence.reliability.length>limit){truncation.push('reliability');evidence.reliability=evidence.reliability.slice(0,limit);}
  const missing=['approvedEndToEndReplenishmentHorizon','availableToUseSupplyTiming','qualityAndCustodySimulationMapping',
    'operationalAdmissionAndDispatchParity','productionIncrementAndStartupAuthority'];
  if(groups.execution.rows.length) missing.push('openingExecutionCounterfactual');
  const {asOf:legacyTransactionStart,...forecastStatus}=eligibility;
  const content={version:openingVersion,evidence:'canonical-local-qa-opening',state:'incomplete',scope:{factory,product,authorization,dependencies:'bounded-factory'},
    opening:{transactionStarted:start.transactionStart,visibility:start.visibility,firstStatement:start.firstStatement,
      firstSample:start.firstSample,collectionEnded:end.sample,knownAt:'first-statement-mvcc-visibility',historical:false},
    site,horizonHours,limit,groups,evidenceStatus:{...forecastStatus,legacyTransactionStart,...evidence},truncation,missing,
    ...reconcile&&{operations:interpretOpeningOperations(groups)},operational:false};
  return immutable({...content,id:digest(content)});
}

export function verifyCanonicalShadowOpening({id,...content}){
  if(content.version!==openingVersion||content.evidence!=='canonical-local-qa-opening'||content.state!=='incomplete'||digest(content)!==id)
    throw Error('canonical opening snapshot identity changed');
}
