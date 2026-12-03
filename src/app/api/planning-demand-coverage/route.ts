import {NextRequest, NextResponse} from 'next/server';
import {authenticatedClient} from '@/services/authorization';
import {demandCoverageScope} from '@/services/aps3a-coverage.mjs';

const headers = {'Cache-Control':'private, no-store'};

export async function GET(request:NextRequest) {
  try {
    if (process.env.APP_ENV!=='development' || process.env.VERCEL_ENV ||
        process.env.SUPABASE_URL!=='http://127.0.0.1:29720')
      return NextResponse.json({error:'demandCoverageUnavailable'},{status:404,headers});
    const {db}=await authenticatedClient();
    const params=request.nextUrl.searchParams;
    if ([...params.keys()].sort().join()!=='factory,product') throw {code:'22023'};
    const scope=demandCoverageScope({factory:params.get('factory'),product:params.get('product')});
    const {data,error}=await db.rpc('aps_phase3a_demand_coverage',scope);
    if(error) throw error;
    if(data?.status==='notFound') return NextResponse.json({error:'demandCoverageNoProduct'},{status:404,headers});
    return NextResponse.json(data,{headers});
  } catch(error) {
    const issue=error as {code?:string;message?:string};
    const status=issue.message==='unauthorized'?401:issue.code==='42501'?403:issue.code==='22023'?400:503;
    return NextResponse.json({error:status===401?'signIn':status===403?'permissionError':
      status===400?'demandCoverageNoProduct':'demandCoverageUnavailable'},{status,headers});
  }
}
