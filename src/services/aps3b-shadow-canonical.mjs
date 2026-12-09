import {createHash} from 'node:crypto';
import {historyUuid} from './aps3b-native.mjs';

// Internal, trusted snapshot transport. The caller checks the canonical target
// and supplies one repeatable-read transaction. There is no application route.
export async function readCanonicalShadowEligibility(query,{factory,product}) {
  if(!historyUuid.test(factory)||!historyUuid.test(product)) throw new TypeError('invalid factory or product scope');
  const [guard]=await query(`select jsonb_build_object('readOnly',current_setting('transaction_read_only')='on',
    'repeatable',current_setting('transaction_isolation')='repeatable read');`);
  if(!guard?.readOnly||!guard.repeatable) throw new Error('shadow requires a repeatable read-only database snapshot');
  const [row]=await query(`select jsonb_build_object('factory',p.factory_id,'product',p.id,'code',p.code,'unit',p.stock_unit,
    'asOf',transaction_timestamp(),'verifiedWeeks',d.analysis#>'{coverage,verified}',
    'descriptiveRevision',d.revision::text,'evaluationRevision',f.revision::text,'forecastQualified',coalesce(f.result->'qualified','false'::jsonb),
    'activeReliabilityPlan',exists(select from private.aps_forecast_reliability_plans r where
      (r.factory_id,r.product_id)=(p.factory_id,p.id) and r.invalidated_at is null),
    'sourcePresence',jsonb_build_object(
      'sales',exists(select from public.sales_order_lines s where (s.factory_id,s.product_id)=(p.factory_id,p.id)),
      'finishedStock',exists(select from public.finished_goods_balances b where (b.factory_id,b.product_id)=(p.factory_id,p.id)),
      'plannedProduction',exists(select from public.production_orders o where (o.factory_id,o.product_id)=(p.factory_id,p.id) and o.start_time is not null),
      'capabilities',exists(select from public.work_center_capabilities c where (c.factory_id,c.product_id)=(p.factory_id,p.id)),
      'shiftRevisions',exists(select from private.production_shift_schedule_revisions s where s.factory_id=p.factory_id),
      'maintenanceSchedule',exists(select from public.maintenance_schedules m where m.factory_id=p.factory_id),
      'billOfMaterials',exists(select from public.bom_versions b where (b.factory_id,b.product_id)=(p.factory_id,p.id)),
      'purchaseOrders',exists(select from public.purchase_orders o where o.factory_id=p.factory_id),
      'changeoverEstimates',exists(select from private.aps_changeover_estimate c where c.factory_id=p.factory_id),
      'restartEstimates',exists(select from private.aps_restart_estimate c where c.factory_id=p.factory_id)))
    from public.products p
    left join lateral(select v.revision,v.analysis from private.aps_demand_analysis_versions v
      where (v.factory_id,v.product_id)=(p.factory_id,p.id) order by v.revision desc limit 1)d on true
    left join lateral(select v.revision,v.result from private.aps_demand_forecast_evaluations v
      where (v.factory_id,v.product_id)=(p.factory_id,p.id) and v.completed_at is not null order by v.revision desc limit 1)f on true
    where p.factory_id='${factory}'::uuid and p.id='${product}'::uuid and p.stage='finished' and p.product_kind='FINISHED_PRODUCT';`);
  if(!row) return {state:'unavailable',reason:'productOutsideScope',operational:false};
  return {...row,snapshot:createHash('sha256').update(JSON.stringify(row)).digest('hex'),state:'insufficient',
    reasons:['canonicalShadowInputsUnavailable',...(!row.forecastQualified?['qualifiedForecastUnavailable']:[])],
    replenishmentHorizon:'unresolved',fallback:'confirmed-only',operational:false};
}
