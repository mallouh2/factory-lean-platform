import {createHash} from 'node:crypto';
import {historyUuid} from './aps3b-native.mjs';

// Internal canonical diagnostic. The trusted caller opens one guarded transaction.
// Receipt destinations are movement evidence, never opening balances.
export async function readWarehouseCapacityEvidence(query,{factory,warehouse,product,limit=300}){
  if(![factory,warehouse,product].every(value=>historyUuid.test(value))||!Number.isInteger(limit)||limit<1||limit>300)
    throw new TypeError('invalid canonical capacity scope');
  const f=`'${factory}'::uuid`,w=`'${warehouse}'::uuid`,p=`'${product}'::uuid`;
  const [guard]=await query(`select jsonb_build_object('database',current_database(),'host',host(inet_server_addr()),'port',inet_server_port(),
    'cluster',(pg_control_system()).system_identifier::text,'readOnly',current_setting('transaction_read_only')='on',
    'repeatable',current_setting('transaction_isolation')='repeatable read','visibility',pg_current_snapshot()::text,
    'firstStatement',statement_timestamp(),'firstSample',clock_timestamp());`);
  if(guard?.database!=='factory_lean_quality_local'||guard.host!=='127.0.0.1'||guard.port!==29719||guard.cluster!=='7705305281178211340'||
    !guard.readOnly||!guard.repeatable) throw Error('canonical read-only capacity transaction required');
  const [candidate]=await query(`select jsonb_build_object('warehouse',w.id,'warehouseName',w.name,'warehouseRevision',w.revision::text,
    'storageClass',w.storage_class,'product',p.id,'productCode',p.code,'stockUnit',p.stock_unit,'productRevision',p.xmin::text,'timezone',f.timezone)
    from public.factory_warehouses w join public.products p on p.factory_id=w.factory_id join public.factories f on f.id=w.factory_id
    where w.factory_id=${f} and w.id=${w} and w.active and w.storage_class='FINISHED'
      and p.id=${p} and p.stage='finished' and p.product_kind='FINISHED_PRODUCT';`);
  if(!candidate) return {state:'unavailable',reason:'warehouseOrProductOutsideScope',advisoryOnly:true};
  const groups={};
  async function read(name,source,select,order){
    const [rows]=await query(`select coalesce(jsonb_agg(to_jsonb(r) order by ${order}),'[]') from (${select} order by ${order} limit ${limit+1}) r;`);
    if(!Array.isArray(rows)) throw Error(`unavailable capacity evidence: ${name}`);
    groups[name]={source,truncated:rows.length>limit,rows:rows.slice(0,limit)};
  }
  await read('warehouses','public.factory_warehouses',`select id,name,storage_class,active,revision::text from public.factory_warehouses where factory_id=${f}`,'id');
  await read('products','public.products',`select id,code,stock_unit,stage,product_kind,diameter::text,length::text,unit_weight_kg::text,
    piece_length_m::text,minimum_stock::text,maximum_stock::text,xmin::text as revision from public.products where factory_id=${f}`,'id');
  await read('finishedBalances','public.finished_goods_balances: factory-level',`select product_id,unit,on_hand::text,reserved::text,xmin::text as revision
    from public.finished_goods_balances where factory_id=${f}`,'product_id,unit');
  await read('inbound','private.receipt_warehouses and private.stock_receipt_warehouses with posted movement',`
    select 'manufactured' as path,r.movement_id as id,r.warehouse_id,m.product_id,r.unit,r.quantity::text,m.created_at as posted_at,r.xmin::text as revision
      from private.receipt_warehouses r join public.finished_goods_movements m on (m.factory_id,m.id)=(r.factory_id,r.movement_id)
      where r.factory_id=${f} and r.warehouse_id=${w} and m.stock_delta>0
    union all
    select 'warehouse' as path,r.movement_id,r.warehouse_id,m.product_id,m.unit,m.stock_delta::text,m.created_at,r.xmin::text
      from private.stock_receipt_warehouses r join public.finished_goods_movements m on (m.factory_id,m.id)=(r.factory_id,r.movement_id)
      where r.factory_id=${f} and r.warehouse_id=${w} and m.stock_delta>0`,'path,id');
  await read('departures','public.finished_goods_movements and source allocations',`
    select m.id,m.product_id,m.unit,(-m.stock_delta)::text quantity,m.kind,m.created_at as posted_at,m.xmin::text as revision,
      null::uuid as verified_outbound_warehouse,
      exists(select from public.finished_goods_source_allocations a where (a.factory_id,a.movement_id)=(m.factory_id,m.id) and a.source_id is not null) as identified_source
    from public.finished_goods_movements m where m.factory_id=${f} and m.stock_delta<0 and m.sales_line_id is not null`,'id');
  await read('raw','public.materials and public.inventory_transactions: factory-level',`
    select m.id,m.unit,m.xmin::text as revision,
      (select coalesce(sum(t.quantity),0)::text from public.inventory_transactions t where (t.factory_id,t.material_id)=(m.factory_id,m.id)
        having not coalesce(bool_or(t.unit is distinct from m.unit),false)) as physical_ledger
    from public.materials m where m.factory_id=${f}`,'id');
  await read('wip','public.unfinished_lots and private.manufactured_output_lots',`
    select l.id,l.source_entry_id,l.warehouse_quantity::text,l.quantity_available::text,l.xmin::text as revision,g.location,
     g.classification->>'kind' as classification
    from public.unfinished_lots l left join private.manufactured_output_lots g on (g.factory_id,g.lot_id)=(l.factory_id,l.id)
    where l.factory_id=${f} and l.quantity_available>0`,'id');
  await read('quality','private.output_quality and private.output_group_held',`
    select h.id as output,g->>'id' as output_group,h.product_id,h.unit,h.xmin::text as revision,g->>'quantity' as recorded,
      private.output_group_held(h.factory_id,h.id,(g->>'id')::uuid) as held
    from private.manufactured_outputs h cross join lateral jsonb_array_elements(coalesce(private.output_quality(h.factory_id,h.id)->'groups',h.recorded_groups)) g
    where h.factory_id=${f}`,'output,output_group');
  await read('futureProduction','public.production_orders: approved intervals only',`
    select id,product_id,unit,status,expected_finish,xmin::text as revision,null::timestamptz as verified_receipt_at
    from public.production_orders where factory_id=${f} and status in ('planned','active') and expected_finish is not null`,'id');
  await read('futureDispatch','public.sales_orders: requested delivery only',`
    select id,requested_delivery,xmin::text as revision,null::timestamptz as verified_departure_at
    from public.sales_orders where factory_id=${f} and status='approved'`,'id');
  const [end]=await query(`select jsonb_build_object('visibility',pg_current_snapshot()::text,'sample',clock_timestamp(),
    'catalogCandidates',coalesce((select jsonb_agg(n.nspname||'.'||c.relname order by n.nspname,c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('public','private') and c.relkind in ('r','p','v','m') and
        c.relname ~ '(warehouse.*(capacity|zone)|storage.*(capacity|zone|location)|packing.*(config|rule))'),'[]'));`);
  if(end?.visibility!==guard.visibility) throw Error('capacity snapshot visibility changed');
  const missing=['measured-zone-and-authorized-limits','verified-load-conversions','dated-reconciled-physical-opening',
    'outbound-location-attribution','verified-available-to-use-receipt-times','verified-physical-departure-times','wip-staging-and-held-location-coverage'];
  const evidence={version:'aps3c-canonical-readiness-v1',state:'incomplete',scope:{factory,warehouse,product},candidate,zone:null,
    openingOccupancy:null,compliance:null,knownBreach:null,measuredCapacity:null,conversionCoverage:null,scopeOfLoads:'entire-bounded-factory',
    groups,truncation:Object.entries(groups).filter(([,g])=>g.truncated).map(([name])=>name),missing,advisoryOnly:true,
    snapshot:{visibility:guard.visibility,firstStatement:guard.firstStatement,firstSample:guard.firstSample,collectedAt:end.sample,readOnly:true,cluster:guard.cluster},
    catalogCandidates:end.catalogCandidates};
  return {...evidence,id:createHash('sha256').update(JSON.stringify(evidence)).digest('hex')};
}
