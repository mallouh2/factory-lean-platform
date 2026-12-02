import {NextRequest, NextResponse} from 'next/server';
import {authenticatedClient,verifyOrigin} from '@/services/authorization';
import {shadowScope} from '@/services/aps2-local-read.mjs';

const headers={'Cache-Control':'private, no-store'};

export async function POST(request:NextRequest) {
  try {
    if(process.env.APP_ENV!=='development'||process.env.VERCEL_ENV||
      process.env.SUPABASE_URL!=='http://127.0.0.1:29720')
      return NextResponse.json({error:'shadowUnavailable'},{status:404,headers});
    verifyOrigin(request);
    const {db}=await authenticatedClient();
    const body=await request.text();
    if(body.length>10000) throw {code:'22023'};
    const scope=shadowScope(JSON.parse(body));
    const {data,error}=await db.rpc('aps_phase2_shadow',scope);
    if(error)throw error;
    return NextResponse.json(data,{headers});
  }catch(error){
    const issue=error as {code?:string;message?:string};
    const status=issue.message==='unauthorized'?401:issue.code==='42501'||issue.message==='invalid_origin'?403:
      issue.code==='22023'||error instanceof SyntaxError?400:503;
    return NextResponse.json({error:status===401?'signIn':status===403?'permissionError':
      status===400?'shadowScopeInvalid':'shadowUnavailable'},{status,headers});
  }
}
