import {createHash} from 'node:crypto';
import {historyDate,historyScope,historyUuid,nativeHistorySql} from './aps3b-native.mjs';

const quote=value=>`'${value.replaceAll("'","''")}'`;
const pageSize=250;
const maxRows=20000;
const maxBytes=8*1024*1024;

export function demandEvidenceScope(input){
  const {factory,origin}=historyScope(input.factory,input.origin);
  const {product,from=null,to=null,source='combined',namespace=null}=input;
  if(typeof product!=='string'||!historyUuid.test(product)||from!==null&&!historyDate(from)||to!==null&&!historyDate(to)||
    from&&to&&from>to||!['native','imported','combined'].includes(source)||namespace!==null&&
    (source==='native'||typeof namespace!=='string'||!namespace.trim()||namespace.length>100||/[\u0000-\u001f]/u.test(namespace)))
    throw Object.assign(Error('historyInvalidScope'),{code:'22023'});
  return {factory,origin,product,from,to,source,namespace};
}

function cutoff(scope){
  return scope.origin?`least(${quote(scope.origin)}::timestamptz,transaction_timestamp())`:'transaction_timestamp()';
}

function importedEvidenceSql(scope){
  const factory=`${quote(scope.factory)}::uuid`;
  const at=cutoff(scope);
  const lower=scope.from?`${quote(scope.from)}::date`:null;
  const upper=scope.to?`${quote(scope.to)}::date`:null;
  const dateFilters=[lower&&`r.end_date>${lower}`,upper&&`r.start_date<=${upper}`].filter(Boolean);
  const dueFilters=[lower&&`r.due_date>=${lower}`,upper&&`r.due_date<=${upper}`].filter(Boolean);
  // Same visibility and overlap rules as the installed reader, evaluated once
  // per product instead of executing a native replay lookup for every import.
  return `with approved as materialized (
      select distinct on (r.source,r.record) r.*,d.recorded_at approved_at
      from private.aps_demand_import_rows r join private.aps_demand_import_decisions d
        on (d.factory_id,d.batch_id,d.decision)=(r.factory_id,r.batch_id,'approved')
      where r.factory_id=${factory} and d.recorded_at<=${at}
      order by r.source,r.record,r.revision desc
    ), native_overlap as materialized (
      select l.id::text line,s.code, (c.created_at at time zone f.timezone)::date booked,
        (nullif(coalesce(c.payload->'changes'->>'requested_delivery',c.payload->>'requested_delivery'),'')
          ::timestamptz at time zone f.timezone)::date due
      from public.sales_order_lines l
      join public.sales_orders s on (s.factory_id,s.id)=(l.factory_id,l.order_id)
      join public.factories f on f.id=s.factory_id
      join public.fulfillment_commands c on (c.factory_id,c.result_id)=(s.factory_id,s.id)
      where (l.factory_id,l.product_id)=(${factory},${quote(scope.product)}::uuid)
        and c.created_at<=${at} and c.operation in ('create','change')
    ), native_dates as (
      select range_agg(daterange(evidence_date,evidence_date+1)) days
      from (select booked as evidence_date from native_overlap union select due from native_overlap) dates
      where evidence_date is not null
    ), native_refs as (
      select line reference from native_overlap union select code from native_overlap
    ) select 'imported' kind,null::timestamptz recorded,r.start_date observation,r.source namespace,r.record id,
    jsonb_build_object('batchId',r.batch_id,'source',r.source,'record',r.record,'revision',r.revision,
      'product',r.product,'unit',r.unit,'grain',r.grain,'date',r.start_date,'end',r.end_date,'due',r.due_date,
      'quantity',r.quantity::text,'shipped',r.shipped::text,'state',r.state,'evidence',r.evidence,
      'availableAt',r.approved_at,'dateBasis',b.setup->>'dateBasis','coverageStart',b.setup->>'start','coverageEnd',b.setup->>'end',
      'revisions',(select jsonb_agg(jsonb_build_object('revision',prior.revision,'batchId',prior.batch_id,
        'date',prior.start_date,'end',prior.end_date,'due',prior.due_date,'unit',prior.unit,'grain',prior.grain,
        'state',prior.state,'quantity',prior.quantity::text,'shipped',prior.shipped::text,'evidence',prior.evidence,
        'availableAt',seen.recorded_at) order by prior.revision)
        from private.aps_demand_import_rows prior join private.aps_demand_import_decisions seen
          on (seen.factory_id,seen.batch_id,seen.decision)=(prior.factory_id,prior.batch_id,'approved')
        where (prior.factory_id,prior.source,prior.record)=(r.factory_id,r.source,r.record) and seen.recorded_at<=${at})) evidence
    from approved r
    join private.aps_demand_import_batches b on (b.factory_id,b.id)=(r.factory_id,r.batch_id)
    cross join native_dates dates
    where r.product=${quote(scope.product)}::uuid
      and not exists(select from private.aps_demand_import_decisions d
        where (d.factory_id,d.batch_id,d.decision)=(r.factory_id,r.batch_id,'invalidated') and d.recorded_at<=${at})
      and not exists(select from native_refs refs where refs.reference=r.record)
      and not coalesce(dates.days && daterange(r.start_date,r.end_date),false)
      and (r.due_date is null or not coalesce(dates.days @> r.due_date,false))
      ${scope.namespace===null?'':`and r.source=convert_from(decode('${Buffer.from(scope.namespace).toString('hex')}','hex'),'UTF8')`}
      ${dateFilters.length?`and case when r.grain='event' then r.due_date is null or (${dueFilters.join(' and ')})
        else ${dateFilters.join(' and ')} end`:''}`;
}

function evidenceSql(scope){
  const inputs=[];
  if(scope.source!=='imported')inputs.push(`select 'native' kind,recorded,null::date observation,'' namespace,line_id id,evidence
    from (${nativeHistorySql(scope.factory,scope.origin,true,null,scope)}) native`);
  if(scope.source!=='native')inputs.push(`select * from (${importedEvidenceSql(scope)}) imported`);
  return `select jsonb_build_object('kind',kind,'key',jsonb_build_array(kind,namespace,id),
    'expected',count(*) over (),'evidence',evidence) from (${inputs.join('\nunion all\n')}) input
    order by kind,recorded,observation,namespace collate "C",id collate "C"`;
}

// The caller establishes the guarded read-only transaction and authenticated
// factory permission before invoking this reader on that same connection.
export async function readDemandEvidence(query,input){
  const scope=demandEvidenceScope(input);
  const [snapshot]=await query(`select jsonb_build_object('asOf',${cutoff(scope)},'zone',coalesce(timezone,'UTC'),
    'installed',to_regclass('private.aps_demand_native_identity') is not null and
      to_regprocedure('private.aps_demand_import_visible(uuid,timestamp with time zone)') is not null)
    from public.factories where id=${quote(scope.factory)}::uuid;`);
  const incomplete=(reason,expected=null)=>({status:'incomplete',scope,snapshot,expected,reason});
  if(!snapshot?.installed)return incomplete('historyMigrationRequired');

  await query(`declare demand_evidence no scroll cursor for ${evidenceSql(scope)};`);
  const finish=async result=>{
    await query('close demand_evidence;');
    return result;
  };
  const {origin:_origin,...revisionScope}=scope;
  const digest=createHash('sha256').update(JSON.stringify([revisionScope,snapshot.zone]));
  const keys=new Set();
  const native=[],imported=[];
  let expected=null,bytes=0;
  for(;;){
    const page=await query(`fetch forward ${pageSize} from demand_evidence;`);
    for(const row of page){
      expected??=row.expected;
      if(expected>maxRows)return finish(incomplete('historyEvidenceLimit',expected));
      const key=JSON.stringify(row.key);
      if(!Number.isSafeInteger(expected)||expected!==row.expected||keys.has(key)||
        !['native','imported'].includes(row.kind)||!row.evidence)return finish(incomplete('historyEvidenceMismatch',expected));
      keys.add(key);
      const evidence=JSON.stringify(row.evidence);
      bytes+=Buffer.byteLength(evidence);
      if(bytes>maxBytes)return finish(incomplete('historyEvidenceLimit',expected));
      digest.update('\n').update(key).update(evidence);
      (row.kind==='native'?native:imported).push(row.evidence);
    }
    if(page.length<pageSize)break;
  }
  expected??=0;
  if(keys.size!==expected)return finish(incomplete('historyEvidenceMismatch',expected));
  return finish({status:'complete',scope,snapshot,expected,revision:digest.digest('hex'),native,imported});
}

// Read the product lifecycle and policy journal on the same snapshot as Sales.
export async function readNativeDemandCoverage(query,input){
  const scope=demandEvidenceScope(input);
  const factory=`${quote(scope.factory)}::uuid`,product=`${quote(scope.product)}::uuid`,at=cutoff(scope);
  const [coverage]=await query(`with product as (
    select (greatest(p.created_at,w.coverage_eligible_at) at time zone coalesce(f.timezone,'UTC')) begins
    from public.products p join public.factories f on f.id=p.factory_id
    left join private.aps_demand_analysis_work w on (w.factory_id,w.product_id)=(p.factory_id,p.id)
    where (p.factory_id,p.id)=(${factory},${product}) and p.stage='finished' and p.product_kind='FINISHED_PRODUCT'
  ), events as (
    select revision,action,effective_on "from",through_on "through",incident_id "incident",zone,recorded_at "recordedAt"
    from private.aps_demand_coverage_decisions where factory_id=${factory} and recorded_at<=${at}
    order by revision desc limit 2001
  ) select jsonb_build_object('eligibleFrom',(select begins::date+(begins::time<>time '00:00')::integer from product),
    'events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.revision desc),'[]') from events e),
    'unwitnessed',(select count(*) from public.sales_order_lines l join public.sales_orders s
      on (s.factory_id,s.id)=(l.factory_id,l.order_id)
      where (l.factory_id,l.product_id)=(${factory},${product}) and s.created_at<=${at}
        and (s.approved_at<=${at} or s.approved_at is null and s.status in ('approved','completed'))
        and (not exists(select from public.fulfillment_commands c where (c.factory_id,c.result_id,c.operation)=(s.factory_id,s.id,'create') and c.created_at<=${at})
          or not exists(select from public.fulfillment_commands c where (c.factory_id,c.result_id,c.operation)=(s.factory_id,s.id,'approve') and c.created_at<=${at}))));
  `);
  if(coverage.events.length>2000)return {status:'incomplete',reason:'historyEvidenceLimit'};
  return coverage;
}
