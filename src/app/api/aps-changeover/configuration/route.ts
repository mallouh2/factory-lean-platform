import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize,verifyOrigin} from '@/services/authorization';
import {changeoverError,changeoverHeaders,changeoverRpcUnavailable} from '@/services/changeover-response';
import {historyError,historyUuid} from '@/services/history-response';

export async function GET(request:NextRequest) {
  try {
    const factory=historyUuid(request.nextUrl.searchParams.get('factory'));
    const item=historyUuid(request.nextUrl.searchParams.get('item'));
    const session=await authenticatedClient();
    await authorize(factory,'orders','view',session);
    await authorize(factory,'lean_standards','edit',session);
    const {data,error}=await session.db.rpc('aps_changeover_configuration_read',{p_factory:factory,p_item:item});
    if(changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
    if(error) throw error;
    let pinnedRecipeId:string|null=null;
    if(data?.recipes?.length===1) {
      // A sole recipe option on a standalone order is not evidence of a pin.
      const combined=await session.db.rpc('aps_combined_order_draft',{factory,parent:item});
      if(combined.error && combined.error.code!=='42501' && !changeoverRpcUnavailable(combined.error)) throw combined.error;
      if(combined.data?.confirmed_at && combined.data.recipe_id===data.recipes[0].id) pinnedRecipeId=combined.data.recipe_id;
    }
    return NextResponse.json({available:true,configuration:{...data,pinnedRecipeId}},{headers:changeoverHeaders});
  } catch(error) {
    return historyError(error);
  }
}

export async function POST(request:NextRequest) {
  try {
    verifyOrigin(request);
    const factory=historyUuid(request.nextUrl.searchParams.get('factory'));
    const session=await authenticatedClient();
    await authorize(factory,'orders','view',session);
    await authorize(factory,'lean_standards','edit',session);
    const body=await request.json().catch(()=>null);
    if(!body || !Number.isInteger(body.planRevision) || body.planRevision<0 || body.planRevision>2147483647
      || typeof body.expected!=='string' || !/^(0|[1-9]\d{0,18})$/.test(body.expected) || BigInt(body.expected)>9223372036854775807n
      || typeof body.equipmentRevision!=='string' || typeof body.epoch!=='string' || typeof body.reason!=='string')
      return changeoverError('changeoverEvidenceInvalid',400);
    const {data,error}=await session.db.rpc('aps_changeover_attest_configuration',{
      p_factory:factory,p_item:historyUuid(body.item),p_line:historyUuid(body.line),
      p_run:body.run===null?null:historyUuid(body.run),p_plan:body.planRevision,p_expected:body.expected,
      p_recipe:historyUuid(body.recipe),p_equipment:body.equipmentRevision,p_epoch:body.epoch,
      p_reason:body.reason,p_request:historyUuid(body.request),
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
