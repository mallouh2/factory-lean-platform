import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize,verifyOrigin} from '@/services/authorization';
import {advisoryContext,planningFinancialAdvisory,purchasingAdvisory} from '@/services/aps3d-financial-advisory.mjs';
import {exactJsonNumbers} from '@/utils/exact-json.mjs';

const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{'Cache-Control':'private, no-store'}});
const uuid=(value:unknown)=>typeof value==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const instant=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const digest=(value:unknown)=>typeof value==='string'&&/^[\da-f]{64}$/.test(value);
const activePurchase=(status:string)=>['REQUESTED','UNDER_REVIEW','NEEDS_CLARIFICATION','ORDERED','READY_FOR_RECEIPT'].includes(status);
const reject=(code:string)=>{throw {code};};

// Preserve source quantities and revisions as exact strings in the candidate
// identity. The finance reader keeps its existing JSON shape.
const readExactCandidate:typeof fetch=async(input,init)=>{
  const response=await fetch(input,init);
  const path=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url).pathname;
  if(!response.ok||!['/rest/v1/rpc/supply_page','/rest/v1/production_orders','/rest/v1/production_plan_revisions'].includes(path))return response;
  const headers=new Headers(response.headers);
  headers.delete('content-length');headers.delete('content-encoding');
  return new Response(exactJsonNumbers(await response.text()),{status:response.status,headers});
};

type Scope={kind:'purchase'|'planning';factory:string;item:string;revision?:string;line?:string;start?:string;finish?:string};
function scope(data:Record<string,unknown>):Scope{
  const purchasing=data.kind==='purchase';
  const keys=purchasing?['kind','factory','item','revision']:['kind','factory','item','line','start','finish'];
  if(Object.keys(data).length!==keys.length||Object.keys(data).some(key=>!keys.includes(key))||!uuid(data.factory)||!uuid(data.item)||
    (purchasing?typeof data.revision!=='string'||!/^\d{1,10}$/.test(data.revision):
      data.kind!=='planning'||!uuid(data.line)||!instant(data.start)||!instant(data.finish)||String(data.start)>=String(data.finish)))
    reject('22023');
  return data as Scope;
}

async function load(query:Scope){
  const {factory,item}=query;
  const context=await authenticatedClient(readExactCandidate);
  // The RPC additionally checks effective finance-view membership. A platform
  // role or general operational access cannot substitute for that policy.
  await authorize(factory,query.kind==='purchase'?'purchasing':'orders','view',context);
  const {db}=context;
  const saved=await db.rpc('aps_finance_read',{factory});
  if(saved.error) throw saved.error;
  let candidate;
  if(query.kind==='purchase'){
    const {data,error}=await db.rpc('supply_page',{factory,mode:'purchases',page:1,filters:{},selected:item});
    if(error) throw error;
    const row=data?.selected;
    if(!row||row.id!==item) reject('42501');
    if(String(row.revision)!==query.revision||!activePurchase(row.status)) reject('40001');
    candidate={id:item,revision:String(row.revision),status:row.status,quantity:row.quantity,unit:row.unit,
      material:row.material_id,product:row.product_id,supplier:row.supplier_id??row.supplier_text};
  }else{
    const [order,line,revision]=await Promise.all([
      db.from('production_orders').select('id,product_id,request_id,status,target_quantity,unit,line_id,start_time,expected_finish')
        .eq('factory_id',factory).eq('id',item).maybeSingle(),
      db.from('production_lines').select('id,archived').eq('factory_id',factory).eq('id',query.line!).maybeSingle(),
      db.from('production_plan_revisions').select('revision_no').eq('factory_id',factory).eq('item_id',item)
        .order('revision_no',{ascending:false}).limit(1),
    ]);
    if(order.error||line.error||revision.error) throw order.error||line.error||revision.error;
    if(!order.data||!line.data) reject('42501');
    if(line.data?.archived||order.data?.status!=='planned') reject('40001');
    candidate={...order.data,id:item,revision:String(revision.data?.[0]?.revision_no??'0'),proposal:{line:query.line,start:query.start,finish:query.finish}};
  }
  return {snapshot:saved.data,candidate};
}

function failure(error:unknown){
  const e=error as {message?:string;code?:string};
  if(e?.message==='unauthorized') return json({state:'restricted'},401);
  if(e?.code==='42501'||['permission_denied','invalid_origin'].includes(e?.message??'')) return json({state:'restricted'},403);
  if(e?.code==='40001') return json({state:'changed'},409);
  if(e?.code==='22023'||e instanceof SyntaxError) return json({state:'invalid'},422);
  return json({state:'unavailable'},503);
}

export async function GET(req:NextRequest){
  try{
    const params=req.nextUrl.searchParams;
    if(new Set(params.keys()).size!==params.size) reject('22023');
    const query=scope(Object.fromEntries(params)),{candidate,snapshot}=await load(query);
    return json(query.kind==='purchase'?{state:'ready',...advisoryContext(query.factory,candidate,snapshot)}:
      planningFinancialAdvisory(query.factory,candidate,snapshot));
  }catch(error){return failure(error);}
}

export async function POST(req:NextRequest){
  try{
    verifyOrigin(req);
    const raw=await req.text();
    if(Buffer.byteLength(raw)>2400) reject('22023');
    const data=JSON.parse(raw);
    if(!data||Object.keys(data).length!==2||!data.scope||!data.scenario) reject('22023');
    const query=scope(data.scope),scenario=data.scenario;
    const inputs=['basis','total','date','inclusion','additional','budgetTreatment','alternative'];
    if(query.kind!=='purchase'||Object.keys(scenario).length!==inputs.length||Object.keys(scenario).some(key=>!inputs.includes(key))||
      !digest(scenario.basis)||inputs.some(key=>typeof scenario[key]!=='string'||scenario[key].length>80)) reject('22023');
    const {candidate,snapshot}=await load(query);
    const report=purchasingAdvisory(query.factory,candidate,snapshot,scenario);
    return json(report,report.state==='changed'?409:200);
  }catch(error){return failure(error);}
}
