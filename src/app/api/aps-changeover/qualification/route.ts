import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize,verifyOrigin} from '@/services/authorization';
import {historyError,historyUuid} from '@/services/history-response';
import {changeoverError,changeoverHeaders,changeoverRpcUnavailable} from '@/services/changeover-response';
import {evaluateFrozenChangeover,qualificationEvidenceStatus} from '@/utils/changeover-qualification.mjs';

export async function GET(request:NextRequest) {
  try {
    const params=request.nextUrl.searchParams;
    const factory=historyUuid(params.get('factory'));
    const context=historyUuid(params.get('context'));
    const metric=params.get('metric');
    const revision=params.get('revision');
    if(!['time','scrap'].includes(metric??'') || revision!==null
      && (!/^[1-9]\d{0,18}$/.test(revision)||BigInt(revision)>9223372036854775807n)) throw {code:'22023'};
    const session=await authenticatedClient();
    await authorize(factory,'lean','view',session);
    await authorize(factory,'lean_standards','edit',session);
    const {data,error}=await session.db.rpc('aps_changeover_qualification_read',{
      p_factory:factory,p_context:context,p_metric:metric,p_revision:revision,
    });
    if(changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
    if(error) throw error;
    const live=await session.db.rpc('aps_changeover_learning_read',{p_factory:factory,p_context:context});
    let currentEvidence=qualificationEvidenceStatus(data,live.error?null:live.data);
    if(currentEvidence.state==='current') {
      const governance=await session.db.rpc('aps_changeover_governance_read',{p_factory:factory,p_context:context});
      const latest=governance.data?.policy_heads?.[metric!];
      if(governance.error||latest && latest!==String(data.protocol.policy_version))
        currentEvidence={state:'reassessment',reason:governance.error?'evidenceUnavailable':'policyChanged'};
    }
    return NextResponse.json({available:true,qualification:data,evaluation:evaluateFrozenChangeover(data),
      currentEvidence},{headers:changeoverHeaders});
  } catch(error) {
    return historyError(error);
  }
}

export async function POST(request:NextRequest) {
  try {
    verifyOrigin(request);
    const params=request.nextUrl.searchParams;
    const factory=historyUuid(params.get('factory'));
    const context=historyUuid(params.get('context'));
    const metric=params.get('metric');
    const revision=params.get('revision');
    if(!['time','scrap'].includes(metric??'') || !revision || !/^[1-9]\d{0,18}$/.test(revision)
      || BigInt(revision)>9223372036854775807n) throw {code:'22023'};
    const input=await request.json().catch(()=>null);
    if(!input || !['seal','evaluate'].includes(input.action)) return changeoverError('changeoverEvidenceInvalid',400);
    const id=historyUuid(typeof input.request==='string'?input.request:null);
    const session=await authenticatedClient();
    await authorize(factory,'lean','view',session);
    await authorize(factory,'lean_standards','edit',session);
    if(input.action==='seal') {
      await authorize(factory,'lean','approve',session);
      const {error}=await session.db.rpc('aps_changeover_qualification_seal',{
        p_factory:factory,p_context:context,p_metric:metric,p_request:id,p_revision:revision,p_review:input.review,
      });
      if(error?.code==='40001') return changeoverError('changeoverCaptureConflict',409);
      if(error) throw error;
    }
    const {data,error}=await session.db.functions.invoke('aps-changeover-estimate',{
      body:{factory,context,metric,revision,request:id},
    });
    if(error) {
      const status=error.context instanceof Response?error.context.status:503;
      if(input.action==='seal') return NextResponse.json({sealed:true,publicationPending:true},{status:202,headers:changeoverHeaders});
      return changeoverError(status===409?'changeoverCaptureConflict':'changeoverUnavailable',status);
    }
    return NextResponse.json({sealed:input.action==='seal',...data},{headers:changeoverHeaders});
  } catch(error) {
    if(error instanceof Error && error.message==='invalid_origin') return changeoverError('permissionError',403);
    return historyError(error);
  }
}
