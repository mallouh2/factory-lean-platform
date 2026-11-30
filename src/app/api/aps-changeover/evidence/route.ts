import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize,verifyOrigin} from '@/services/authorization';
import {historyError,historyUuid} from '@/services/history-response';
import {changeoverError,changeoverHeaders,changeoverRpcUnavailable} from '@/services/changeover-response';
import {describeChangeoverEvidence} from '@/utils/changeover-learning.mjs';

export async function GET(request:NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const factory = historyUuid(params.get('factory'));
    const event = params.has('event')?historyUuid(params.get('event')):null;
    const context = params.has('context')?historyUuid(params.get('context')):null;
    if (event && context) return changeoverError('changeoverEvidenceInvalid',400);
    const session = await authenticatedClient();
    await authorize(factory,'factory','view',session);
    await authorize(factory,'lean','view',session);
    await authorize(factory,'downtime','view',session);
    const {data,error} = event
      ? await session.db.rpc('aps_changeover_capture_context',{p_factory:factory,p_event:event})
      : await session.db.rpc('aps_changeover_learning_read',{p_factory:factory,p_context:context});
    if (changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
    if (error) throw error;
    const result=context?{metrics:describeChangeoverEvidence(data)}:data;
    return NextResponse.json({available:true,...result},{headers:changeoverHeaders});
  } catch (error) {
    return historyError(error);
  }
}

export async function POST(request:NextRequest) {
  try {
    verifyOrigin(request);
    const factory = historyUuid(request.nextUrl.searchParams.get('factory'));
    const event = historyUuid(request.nextUrl.searchParams.get('event')).toLowerCase();
    const session = await authenticatedClient();
    await authorize(factory,'factory','view',session);
    await authorize(factory,'lean_standards','edit',session);
    await authorize(factory,'downtime','view',session);
    await authorize(factory,'downtime','approve',session);
    const body=await request.json().catch(()=>null);
    if (!body || !Array.isArray(body.events) || !Number.isSafeInteger(body.revision) || body.revision<0
      || typeof body.precision!=='string' || !/^\d{1,10}(?:\.\d{1,6})?$/.test(body.precision)
      || !positiveText(body.equipmentRevision,1,200) || !positiveText(body.epoch,1,200) || !positiveText(body.reason,3,2000)) {
      return changeoverError('changeoverEvidenceInvalid',400);
    }
    const ids=(body.events as unknown[]).map(value=>inputUuid(value));
    if (!ids.includes(event)) return changeoverError('changeoverEvidenceInvalid',400);
    const {data,error}=await session.db.rpc('aps_changeover_capture_time',{
      p_factory:factory,p_occurrence:inputUuid(body.occurrence),p_request:inputUuid(body.request),p_expected:body.revision,
      p_before_run:inputUuid(body.predecessor),p_after_run:inputUuid(body.successor),
      p_before_recipe:inputUuid(body.predecessorRecipe),p_after_recipe:inputUuid(body.successorRecipe),p_events:ids,
      p_equipment_revision:body.equipmentRevision,p_epoch:body.epoch,p_precision_seconds:body.precision,p_reason:body.reason,
    });
    if (error?.code==='40001'||error?.code==='23505') return changeoverError('changeoverCaptureConflict',409);
    if (error?.code==='22023'||error?.code==='23503') return changeoverError('changeoverCaptureReview',422);
    if (error) throw error;
    return NextResponse.json(data,{headers:changeoverHeaders});
  } catch (error) {
    if(error instanceof Error && error.message==='invalid_origin') return changeoverError('permissionError',403);
    return historyError(error);
  }
}

function inputUuid(value:unknown) {
  return historyUuid(typeof value==='string'?value:null).toLowerCase();
}

function positiveText(value:unknown,min:number,max:number) {
  return typeof value==='string' && value.trim().length>=min && value.trim().length<=max;
}
