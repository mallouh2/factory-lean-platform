import {createHash} from 'node:crypto';
import {historyUuid} from './aps3b-native.mjs';

// Internal local diagnostic. Return source population and authorization metadata
// only. An operational movement cannot stand in for approved valuation evidence.
const sources={
  'public.cost_estimates':['id','true','legacy-cost-estimate'],
  'public.goods_receipts':['id','true','legacy-formal-purchase-receipt'],
  'public.purchase_orders':['id','true','legacy-formal-purchase-order'],
  'public.purchase_requisitions':['id','true','active-purchasing-request'],
  'public.bom_versions':['id','true','versioned-engineering-input'],
  'public.bom_items':['id','true','theoretical-quantities'],
  'public.materials':['id','true','material-identities'],
  'public.inventory_transactions':['id','true','posted-material-movements'],
  'private.production_stock_consumption':['entry_id,material_id','true','recorded-stock-consumption'],
  'public.production_entries':['id','true','line-recording'],
  'private.manufactured_outputs':['id','true','manufactured-output-and-quality-lineage'],
  'public.unfinished_lots':['id','quantity_available>0','open-wip-custody'],
  'public.finished_goods_balances':['product_id,unit','on_hand>0','positive-finished-balances'],
  'private.receipt_warehouses':['movement_id','true','manufactured-receipt-location'],
  'private.stock_receipt_warehouses':['movement_id','true','warehouse-receipt-location'],
  'public.finished_goods_movements':['id','stock_delta<0 and sales_line_id is not null','sales-linked-stock-exits'],
};

export async function readCanonicalCapitalReadiness(query,{factory,authorizedFactory,limit=300}){
  if(!historyUuid.test(factory)||!historyUuid.test(authorizedFactory)||!Number.isInteger(limit)||limit<1||limit>300)
    throw new TypeError('invalid canonical capital scope');
  if(factory!==authorizedFactory) return {state:'unavailable',reason:'outsideAuditFactory'};
  const [guard]=await query(`select jsonb_build_object('database',current_database(),'host',host(inet_server_addr()),'port',inet_server_port(),
    'cluster',(pg_control_system()).system_identifier::text,'readOnly',current_setting('transaction_read_only')='on',
    'repeatable',current_setting('transaction_isolation')='repeatable read','visibility',pg_current_snapshot()::text);`);
  if(guard?.database!=='factory_lean_quality_local'||guard.host!=='127.0.0.1'||guard.port!==29719||
    guard.cluster!=='7705305281178211340'||!guard.readOnly||!guard.repeatable) throw Error('canonical read-only capital transaction required');
  const f=`'${factory}'::uuid`;
  const [member]=await query(`select to_jsonb(exists(select from public.factories where id=${f}));`);
  if(!member) return {state:'unavailable',reason:'unknownAuditFactory'};
  const groups={};
  for(const [table,[order,where,role]] of Object.entries(sources)){
    const [observation]=await query(`select jsonb_build_object('observed',count(*),'fingerprint',
      md5(coalesce(string_agg(to_jsonb(bounded)::text,chr(10) order by ${order}),''))) from
      (select ${order},xmin::text as revision from ${table} where factory_id=${f} and (${where}) order by ${order} limit ${limit+1}) bounded;`);
    if(!observation||!Number.isSafeInteger(observation.observed)||typeof observation.fingerprint!=='string')
      throw Error(`capital evidence unavailable: ${table}`);
    groups[table]={role,...observation,truncated:observation.observed>limit};
  }
  const [catalog]=await query(`select jsonb_build_object('visibility',pg_current_snapshot()::text,
    'factoryCurrencyColumn',exists(select from information_schema.columns where table_schema='public' and table_name='factories' and column_name~'currency'),
    'financialPermissionModules',coalesce((select jsonb_agg(m order by m) from (select distinct module::text m from public.permissions
      where module::text ~* '(accounting|finance|capital|valuation)') modules),'[]'),
    'financialSourceRelations',coalesce((select jsonb_agg(n.nspname||'.'||c.relname order by n.nspname,c.relname) from pg_class c
      join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','p','v','m') and
      c.relname ~ '(exchange_rate|fx_rate|inventory_valuation|inventory_ownership|factory_currency|accounts_receiv|accounts_pay|cash_balance|purchase_budget|invoice|capital_limit)'),'[]'),
    'legacyVisibility',coalesce((select jsonb_agg(jsonb_build_object('table',c.relname,'authenticatedSelect',
      has_table_privilege('authenticated',c.oid,'select'),'rls',c.relrowsecurity,'policies',
      (select jsonb_agg(jsonb_build_object('expression',p.qual,'roles',p.roles) order by p.policyname) from pg_policies p
        where p.schemaname='public' and p.tablename=c.relname and p.cmd in ('ALL','SELECT'))) order by c.relname)
      from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('cost_estimates','goods_receipts','purchase_orders')),'[]'));`);
  if(catalog?.visibility!==guard.visibility) throw Error('capital snapshot visibility changed');
  const {visibility:_,...metadata}=catalog;
  const snapshot={version:'aps3d-canonical-readiness-v1',state:'incomplete',advisoryOnly:true,
    scope:'whole-factory',groups,metadata,readOnly:true,cluster:guard.cluster,
    truncatedSources:Object.keys(groups).filter(table=>groups[table].truncated),valuation:null,compliance:null,
    missing:['reconciled-owned-opening','ownership-and-transit-recognition','approved-base-currency-and-fx','approved-cost-components-and-basis',
      'authorized-valuation-adjustments-and-exits','dated-capital-ceiling','scoped-financial-permissions']};
  return {...snapshot,id:createHash('sha256').update(JSON.stringify({factory,snapshot})).digest('hex')};
}
