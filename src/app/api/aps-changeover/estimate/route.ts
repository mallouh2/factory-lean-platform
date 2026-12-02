import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize,verifyOrigin} from '@/services/authorization';
import {historyError,historyUuid} from '@/services/history-response';
import {changeoverError,changeoverHeaders,changeoverRpcUnavailable} from '@/services/changeover-response';

export async function GET(request:NextRequest) {
  try {
    const factory=historyUuid(request.nextUrl.searchParams.get('factory'));
    const item=request.nextUrl.searchParams.get('item');
    const session=await authenticatedClient();
    if(item!==null) {
      await authorize(factory,'factory','view',session);
      await authorize(factory,'orders','view',session);
      const revision=request.nextUrl.searchParams.get('revision');
      if(revision!==null&&(!/^\d{1,10}$/.test(revision)||Number(revision)>2147483647)) throw {code:'22023'};
      const id=historyUuid(item);
      const checkRestart=request.nextUrl.searchParams.get('restart')==='1';
      const line=checkRestart?request.nextUrl.searchParams.get('line'):null;
      const start=checkRestart?request.nextUrl.searchParams.get('start'):null;
      if((line===null)!==(start===null) || (start!==null &&
        (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(start)||!Number.isFinite(Date.parse(start)))))
        throw {code:'22023'};
      const [{data,error},settings,restart]=await Promise.all([
        session.db.rpc('aps_changeover_plan_advisory',{
          p_factory:factory,p_item:id,p_expected:revision===null?null:Number(revision),
        }),
        session.db.rpc('aps_changeover_settings_read',{p_factory:factory}),
        checkRestart?session.db.rpc('aps_restart_plan_advisory',{
          p_factory:factory,p_item:id,p_expected:revision===null?null:Number(revision),
          p_proposed_line:line===null?null:historyUuid(line),p_proposed_start:start,
        }):null,
      ]);
      if(changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
      if(error) throw error;
      const planningEnabled=typeof settings.data?.planning_enabled==='boolean' ? settings.data.planning_enabled : null;
      return NextResponse.json({available:true,advisory:data,planningEnabled,
        restart:restart?.error?changeoverRpcUnavailable(restart.error)?undefined:
          {state:'physicalEvidenceUnavailable',capacitySource:'basic',line,plannedStart:start}:restart?.data},{headers:changeoverHeaders});
    }
    const context=historyUuid(request.nextUrl.searchParams.get('context'));
    const metric=request.nextUrl.searchParams.get('metric');
    if(metric!==null) {
      if(!['time','scrap'].includes(metric)) throw {code:'22023'};
      await authorize(factory,'lean','view',session);
      await authorize(factory,'lean_standards','edit',session);
      const {data,error}=await session.db.rpc('aps_changeover_estimate_history',{p_factory:factory,p_context:context,p_metric:metric});
      if(changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
      if(error) throw error;
      return NextResponse.json({available:true,history:data},{headers:changeoverHeaders});
    }
    await authorize(factory,'factory','view',session);
    await authorize(factory,'orders','view',session);
    const {data,error}=await session.db.rpc('aps_changeover_estimate_advisory',{p_factory:factory,p_context:context});
    if(changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
    if(error) throw error;
    return NextResponse.json({available:true,estimates:data},{headers:changeoverHeaders});
  } catch(error) {
    return historyError(error);
  }
}

export async function POST(request:NextRequest) {
  try {
    verifyOrigin(request);
    const factory=historyUuid(request.nextUrl.searchParams.get('factory'));
    const context=historyUuid(request.nextUrl.searchParams.get('context'));
    const session=await authenticatedClient();
    await authorize(factory,'lean','view',session);
    await authorize(factory,'lean_standards','edit',session);
    await authorize(factory,'lean','approve',session);
    const body=await request.json().catch(()=>null);
    if(!body || !['time','scrap'].includes(body.metric) || !['adopt','reassess','invalidate','rollback'].includes(body.action)
      || typeof body.expected!=='string' || !/^(0|[1-9]\d{0,18})$/.test(body.expected) || BigInt(body.expected)>9223372036854775807n
      || body.key!==null && (typeof body.key!=='string'||!/^[a-f0-9]{64}$/.test(body.key))
      || typeof body.reason!=='string') return changeoverError('changeoverEvidenceInvalid',400);
    const {data,error}=await session.db.rpc('aps_changeover_estimate_decide',{
      p_factory:factory,p_context:context,p_metric:body.metric,p_expected:body.expected,
      p_request:historyUuid(typeof body.request==='string'?body.request:null),p_action:body.action,p_key:body.key,p_reason:body.reason,
    });
    if(changeoverRpcUnavailable(error)) return changeoverError('changeoverUnavailable',503);
    if(error?.code==='40001') return changeoverError('changeoverCaptureConflict',409);
    if(error) throw error;
    return NextResponse.json(data,{headers:changeoverHeaders});
  } catch(error) {
    if(error instanceof Error && error.message==='invalid_origin') return changeoverError('permissionError',403);
    return historyError(error);
  }
}
