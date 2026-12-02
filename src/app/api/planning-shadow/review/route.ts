import {NextRequest, NextResponse} from 'next/server';
import {authenticatedClient, verifyOrigin} from '@/services/authorization';

const headers={'Cache-Control':'private, no-store'};
const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export async function POST(request:NextRequest) {
  try {
    if(process.env.APP_ENV!=='development'||process.env.VERCEL_ENV||
      process.env.SUPABASE_URL!=='http://127.0.0.1:29720')
      return NextResponse.json({error:'shadowUnavailable'},{status:404,headers});
    verifyOrigin(request);
    const {db}=await authenticatedClient();
    const raw=await request.text();
    if(raw.length>2000)throw {code:'22023'};
    const body=JSON.parse(raw);
    if(!body||typeof body!=='object'||Array.isArray(body))throw {code:'22023'};
    const {factory,recommendation,operation,expected,request:requestId,explanation}=body;
    const keys=Object.keys(body).sort().join();
    const read=operation==='read'&&keys==='factory,operation,recommendation';
    if(typeof factory!=='string'||!uuid.test(factory)||typeof recommendation!=='string'||!uuid.test(recommendation)||
      (!read&&(keys!=='expected,explanation,factory,operation,recommendation,request'||
        !['approve','reject','supersede'].includes(operation)||!Number.isInteger(expected)||expected<1||
        typeof requestId!=='string'||!uuid.test(requestId)||typeof explanation!=='string'||
        explanation.trim().length<3||explanation.length>240)))throw {code:'22023'};
    const {data,error}=await (read?db.rpc('aps_phase2_recommendation_read',{factory,recommendation}):
      db.rpc('aps_phase2_recommendation_review',{factory,recommendation,operation,expected,request:requestId,explanation}));
    if(error)throw error;
    return NextResponse.json(data,{headers});
  }catch(error){
    const issue=error as {code?:string;message?:string};
    const status=issue.message==='unauthorized'?401:issue.code==='42501'||issue.message==='invalid_origin'?403:
      issue.code==='40001'||issue.code==='55P03'?409:issue.code==='P0002'?404:
        issue.code==='22023'||error instanceof SyntaxError?400:503;
    return NextResponse.json({error:status===409?'apsDecisionChanged':status===403?'permissionError':
      status===400?'apsDecisionInvalid':'apsReviewUnavailable'},{status,headers});
  }
}
