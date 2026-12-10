import {NextRequest, NextResponse} from 'next/server';
import {authenticatedClient} from '@/services/authorization';
import {warehouseAdvisoryScope} from '@/services/aps3c-advisory.mjs';

const response=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{'Cache-Control':'private, no-store'}});

export async function GET(request:NextRequest) {
  if (process.env.APP_ENV!=='development' || process.env.VERCEL_ENV ||
      process.env.SUPABASE_URL!=='http://127.0.0.1:29720') return response({state:'unavailable'},404);
  try {
    const {db}=await authenticatedClient();
    const params=request.nextUrl.searchParams;
    if (new Set(params.keys()).size!==[...params.keys()].length ||
        [...params.keys()].some(key=>!['factory','warehouse','item','line','start','finish','expected'].includes(key)))
      return response({state:'invalid-scope'},400);
    warehouseAdvisoryScope(Object.fromEntries(params));
    const {data,error}=await db.rpc('aps_phase3c_warehouse_advisory',Object.fromEntries(params));
    if(error) throw error;
    return response(data,data?.state==='unauthorized-scope'?403:data?.state==='stale'?409:200);
  } catch(error) {
    const issue=error as {code?:string;message?:string};
    if(issue.message==='unauthorized') return response({state:'unauthorized-scope'},401);
    if(issue.code==='42501') return response({state:'unauthorized-scope'},403);
    if(issue.code==='22023') return response({state:'invalid-scope'},400);
    return response({state:'unavailable'},503);
  }
}
