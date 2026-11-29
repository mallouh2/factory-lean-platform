import type { authenticatedClient } from './authorization';
import { compareHistoryOrderMatches, historyOrderSearch, scopeHistoryRows } from '@/utils/production-history.mjs';
import type { Row } from '@/types';
type Client = Awaited<ReturnType<typeof authenticatedClient>>['db'];

export async function readHistoryOrderOptions(db: Client, factory: string, search: string, page: number, signal: AbortSignal) {
  if (!Number.isSafeInteger(page) || page<1 || page>2000 || search.length>120) throw Error('invalid_input');
  const term=historyOrderSearch(search), offset=(page-1)*50;
  if (term===null) return {rows:[],total:0};
  const orders=()=>db.from('production_orders').select('id,code').eq('factory_id',factory);
  const option=(row:{id:string;code:string})=>({id:row.id,name:row.code,name_ar:row.code});
  if (!term) {
    const {data,error}=await orders().order('code',{ascending:false}).order('id').range(offset,offset+50).abortSignal(signal);
    if (error) throw error;
    return {rows:(data || []).slice(0,50).map(option),total:offset+(data?.length || 0)};
  }
  const matches:{id:string;code:string}[]=[];
  let after:string|undefined;
  // Search in the database first and rank the complete match set before serving any page.
  for (;;) {
    signal.throwIfAborted();
    let query=orders().ilike('code',`%${term}%`).order('id').limit(500);
    if (after) query=query.gt('id',after);
    const {data,error}=await query.abortSignal(signal);
    if (error) throw error;
    if (!data?.length) break;
    matches.push(...data);
    if (data.length<500) break;
    after=data.at(-1)!.id;
  }
  matches.sort((left,right)=>compareHistoryOrderMatches(term,left,right));
  return {rows:matches.slice(offset,offset+50).map(option),total:matches.length};
}

async function readHistoryPage(db: Client, factory: string, args: Record<string, unknown>) {
  const {data,error}=await db.rpc('production_history',{factory,...args});
  if (error) throw error;
  return data;
}

async function readOrderHistory(db: Client, factory: string, args: Record<string, unknown>, filters: Record<string,string>) {
  const {order,...legacyFilters}=filters;
  const ids=[...new Set(order.toLowerCase().split(','))];
  const {data,error}=await db.from('production_orders').select('id,request_id').eq('factory_id',factory).in('id',ids);
  if (error) throw error;
  const page=Number(args.page || 1);
  const requestIds=[...new Set((data || []).flatMap(row=>row.request_id ? [String(row.request_id)] : []))];
  if (!requestIds.length) return {rows:[],page,page_size:50,total:0};
  legacyFilters.request=requestIds.join(',');
  // Keep the existing reader's native paging when these parents contain no other items.
  const siblings=await db.from('production_orders').select('id').eq('factory_id',factory).in('request_id',requestIds).limit(ids.length+1);
  if (siblings.error) throw siblings.error;
  const selected=new Set(ids);
  if (siblings.data?.every(row=>selected.has(String(row.id)))) return readHistoryPage(db,factory,{...args,filters:legacyFilters});

  const shiftFilter=filters.scrap_metric==='percentage' && filters.scrap_scope==='shift' && filters.scrap_op ? filters : null;
  if (shiftFilter) for (const key of ['scrap_op','scrap_min','scrap_max']) delete legacyFilters[key];
  const load=(current:number)=>readHistoryPage(db,factory,{...args,filters:legacyFilters,page:current});
  const first=await load(1);
  const total=Number(first.total);
  if (total>10000) throw Error('historyOrderScopeLimit');
  const rows: Row[]=[...first.rows];
  const seen=new Set(rows.map(row=>row.id));
  for (let current=2; rows.length<total; current++) {
    const next=await load(current);
    if (Number(next.total)!==total || !next.rows.length) throw Error('tableExportChanged');
    for (const row of next.rows) {
      if (seen.has(row.id)) throw Error('tableExportChanged');
      seen.add(row.id);
      rows.push(row);
    }
  }
  const matches=scopeHistoryRows(rows,selected,shiftFilter);
  return {rows:matches.slice((page-1)*50,page*50),total:matches.length,page,page_size:50};
}

// The on-screen history and export must use the same protected reader and KG supplements.
export async function readProductionHistory(db: Client, factory: string, args: Record<string, unknown>) {
  const filters=args.filters as Record<string,string> | undefined;
  const data=filters?.order ? await readOrderHistory(db,factory,args,filters) : await readHistoryPage(db,factory,args);
  if (data?.rows?.length) {
    const { data: mass, error: massError } = await db.from('production_entries')
      .select('id,effective_scrap_kg,effective_startup_kg,lean_startup_id,produced_weight_kg,weight_kg_per_unit')
      .eq('factory_id', factory).in('id', data.rows.map((x: { id: string }) => x.id));
    if (massError) throw massError;
    data.rows = data.rows.map((x: { id: string }) => ({ ...x, ...mass?.find(y => y.id === x.id) }));
  }
  return data;
}
