import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize} from '@/services/authorization';
import {historyError,historyUuid} from '@/services/history-response';
import {changeoverHeaders,changeoverRpcUnavailable} from '@/services/changeover-response';
import {changeoverGovernanceResponse} from '@/utils/changeover-governance.mjs';

export async function GET(request:NextRequest) {
  try {
    const params=request.nextUrl.searchParams;
    const factory=historyUuid(params.get('factory'));
    const context=historyUuid(params.get('context'));
    const session=await authenticatedClient();
    await authorize(factory,'lean','view',session);
    await authorize(factory,'lean_standards','edit',session);
    const {data,error}=await session.db.rpc('aps_changeover_governance_read',{p_factory:factory,p_context:context});
    if(changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
    if(error) throw error;
    return NextResponse.json(changeoverGovernanceResponse(data),{headers:changeoverHeaders});
  } catch(error) {
    return historyError(error);
  }
}
