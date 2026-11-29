import {exactJsonNumbers} from './exact-json.mjs';
import {decimalCompare,decimalMultiply,decimalSubtract} from './quality-quantities.mjs';
const keys = ['order','request','product','unit','technician','shift','from','to','scrap','minimum_scrap','corrected','measurement_unit','scrap_metric','scrap_scope', ...['good','scrap','unfinished'].flatMap(k=>[`${k}_op`,`${k}_min`,`${k}_max`])];
export function historyQuery(factory, filters, sort = 'date', direction = 'desc', page = 1) {
  const query = new URLSearchParams({factory, sort, direction, page:String(page)});
  for (const key of keys) if (filters[key]) query.set(key,String(filters[key]));
  return query.toString();
}
export function parseHistoryQuery(query) {
  const filters = Object.fromEntries(keys.filter(k=>query.get(k)).map(k=>[k,query.get(k)]));
  const page=Number(query.get('page') || 1),sort=query.get('sort') || 'date',direction=query.get('direction') || 'desc';
  if (!Number.isSafeInteger(page) || page<1 || page>1000000 || !['date','good','scrap','unfinished','unit','technician','shift'].includes(sort)
    || !['asc','desc'].includes(direction)) throw Error('invalid_input');
  for (const key of ['from','to']) if (filters[key] && !/^\d{4}-\d{2}-\d{2}$/.test(filters[key])) throw Error('invalid_input');
  if (filters.from && filters.to && filters.from>filters.to) throw Error('invalid_input');
  if (filters.minimum_scrap && (!Number.isFinite(Number(filters.minimum_scrap)) || Number(filters.minimum_scrap)<0)) throw Error('invalid_input');
  for(const key of ['request','product','unit','technician','shift','corrected']) if(filters[key] && (filters[key].length>3000 || filters[key].split(',').length>30)) throw Error('invalid_input');
  if (filters.order && (filters.request || filters.order.split(',').length>30 ||
    !filters.order.split(',').every(id=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))) throw Error('invalid_input');
  if(filters.measurement_unit && !['meter','piece','kg'].includes(filters.measurement_unit)) throw Error('invalid_input');
  if(filters.scrap_metric && !['quantity','percentage'].includes(filters.scrap_metric)) throw Error('invalid_input');
  if(filters.scrap_scope && !['row','shift'].includes(filters.scrap_scope)) throw Error('invalid_input');
  for(const key of ['good','scrap','unfinished']) if(filters[`${key}_op`]) {
    const op=filters[`${key}_op`],min=filters[`${key}_min`],max=filters[`${key}_max`];
    if(!['eq','gte','lte','between'].includes(op) || min==null || min==='' || !Number.isFinite(Number(min)) || Number(min)<0 || (op==='between' && (max==null || max==='' || !Number.isFinite(Number(max)) || Number(max)<Number(min)))) throw Error('invalid_input');
    if(!filters.measurement_unit) throw Error('history_unit_required');
  }
  return {filters,sort_key:sort,sort_direction:direction,page};
}
export function scrapPercentage(good,scrap,unfinished=0) {
  const total=Number(good)+Number(scrap)+Number(unfinished);
  return total>0?Number(scrap)*100/total:null;
}
export function selectedHistoryValues(previous, visible, selected) {
  const onPage=new Set(visible);
  return [...new Set([...previous.filter(value=>!onPage.has(value)),...selected])];
}

export function historyOrderSearch(search) {
  const value=search.trim().toLowerCase();
  return /^[a-z0-9-]{0,120}$/.test(value) ? value : null;
}

export function compareHistoryOrderMatches(search, left, right) {
  const rank = code => {
    const value=code.toLowerCase();
    return value===search ? 0 : value.startsWith(search) ? 1 : 2;
  };
  return rank(left.code)-rank(right.code)
    || (left.code===right.code ? 0 : left.code>right.code ? -1 : 1)
    || left.id.localeCompare(right.id);
}

// The legacy reader groups shift scrap before paginating. When the selected
// orders share a request, the group must be calculated on selected rows only.
export function scopeHistoryRows(rows, orderIds, shiftFilter) {
  const selected=rows.filter(row=>orderIds.has(String(row.order_id || row.item_id)));
  if (!shiftFilter) return selected;
  const groups=new Map();
  const key=row=>JSON.stringify([row.shift_id ?? null,row.unit]);
  const add=(a,b)=>decimalSubtract(a,decimalMultiply(String(b ?? 0),'-1'));
  for (const row of selected) {
    const id=key(row);
    const group=groups.get(id) || {scrap:'0',output:'0'};
    group.scrap=add(group.scrap,row.effective_scrap);
    group.output=add(add(add(group.output,row.effective_good),row.effective_scrap),row.effective_unfinished);
    groups.set(id,group);
  }
  return selected.filter(row=>{
    const {scrap,output}=groups.get(key(row));
    if (decimalCompare(output,'0')!==1) return false;
    const amount=decimalMultiply(scrap,'100');
    const minimum=decimalCompare(amount,decimalMultiply(output,shiftFilter.scrap_min));
    if (minimum===null) return false;
    if (shiftFilter.scrap_op==='eq') return minimum===0;
    if (shiftFilter.scrap_op==='gte') return minimum>=0;
    if (shiftFilter.scrap_op==='lte') return minimum<=0;
    const maximum=decimalCompare(amount,decimalMultiply(output,shiftFilter.scrap_max));
    return minimum>=0 && maximum!==null && maximum<=0;
  });
}

// Preserve authoritative numeric text before the installed client parses legacy History and its KG supplement.
// Integer navigation controls retain their existing types. Authentication, permissions and SQL are unchanged.
export function historyFetch(fetcher=globalThis.fetch){
 return async(input,init)=>{
  const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url),response=await fetcher(input,init);
  if(!response.ok||!['/rest/v1/rpc/production_history','/rest/v1/production_entries'].includes(url.pathname))return response;
  const integers=new Set(['total','page','page_size','records','count','correction_count','correction_revision','revision']);
  const body=JSON.parse(exactJsonNumbers(await response.text()),(key,value)=>{
   if(integers.has(key)&&typeof value==='string'&&/^\d+$/.test(value)){const n=Number(value);if(!Number.isSafeInteger(n))throw Error('history_invalid');return n;}return value;
  });
  const headers=new Headers(response.headers);headers.delete('content-length');headers.delete('content-encoding');
  return new Response(JSON.stringify(body),{status:response.status,statusText:response.statusText,headers});
 };
}
