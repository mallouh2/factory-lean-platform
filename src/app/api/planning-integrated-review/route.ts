import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize} from '@/services/authorization';
import {demandCoverageScope} from '@/services/aps3a-coverage.mjs';
import {controlledIntegratedReview,liveIntegratedReview,matchesReviewEvidence,reviewCases} from '@/services/aps-integrated-review.mjs';

export const runtime='nodejs';
const headers={'Cache-Control':'private, no-store'};
const failure=(error:string,status:number)=>NextResponse.json({error},{status,headers});

export async function GET(request:NextRequest) {
  if(process.env.APP_ENV!=='development'||process.env.VERCEL_ENV||
     process.env.SUPABASE_URL!=='http://127.0.0.1:29720') return failure('smartReviewUnavailable',404);
  try {
    const auth=await authenticatedClient();
    const parameters=request.nextUrl.searchParams;
    const scenario=parameters.get('case')??'';
    const live=scenario==='live';
    const expected=parameters.get('expected');
    const keys=['case','factory',...(live?['product']:[]),...(expected!==null?['expected']:[])].sort();
    if([...parameters.keys()].sort().join()!==keys.join()||
       (!live&&!reviewCases.includes(scenario))||(expected!==null&&!/^[a-f0-9]{64}$/.test(expected))) {
      return failure('smartReviewInvalid',400);
    }
    const factory=parameters.get('factory');
    const scope=demandCoverageScope({factory,product:live?parameters.get('product'):factory});
    await Promise.all(['factory','orders','warehouse','sales_orders'].map(module=>authorize(scope.factory,module,'view',auth)));
    const finance=await auth.db.rpc('can_access',{factory:scope.factory,module:'finance',action:'view'});
    const canFinance=finance.data===true;
    if(scenario==='budget'&&!canFinance) return failure('permissionError',403);
    let result;
    if(live) {
      const {data,error}=await auth.db.rpc('aps_phase3a_demand_coverage',scope);
      if(error) throw error;
      if(data?.status==='notFound') return failure('demandCoverageNoProduct',404);
      if(!data) return failure('smartReviewUnavailable',503);
      result=liveIntegratedReview(data,{canFinance});
    } else {
      result=await controlledIntegratedReview(scenario,canFinance);
    }
    if(!matchesReviewEvidence(expected,result.evidence)) return failure('smartReviewStale',409);
    return NextResponse.json(result,{headers});
  } catch(error) {
    const issue=error as {code?:string;message?:string};
    if(issue.message==='unauthorized') return failure('signIn',401);
    if(issue.message==='permission_denied'||issue.code==='42501') return failure('permissionError',403);
    if(issue.code==='22023') return failure('smartReviewInvalid',400);
    return failure('smartReviewUnavailable',503);
  }
}
