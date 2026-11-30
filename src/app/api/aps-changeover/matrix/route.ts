import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize} from '@/services/authorization';
import {changeoverHeaders,changeoverRpcUnavailable} from '@/services/changeover-response';
import {historyError,historyUuid} from '@/services/history-response';

export async function GET(request:NextRequest) {
  try {
    const params=request.nextUrl.searchParams;
    const factory=historyUuid(params.get('factory'));
    const page=params.get('page')??'0';
    if(!/^[0-4]$/.test(page)) throw {code:'22023'};
    const session=await authenticatedClient();
    await authorize(factory,'orders','view',session);
    await authorize(factory,'lean','view',session);
    const {data,error}=await session.db.rpc('aps_changeover_matrix_read',{p_factory:factory,p_page:Number(page)});
    if(changeoverRpcUnavailable(error)) return NextResponse.json({available:false},{headers:changeoverHeaders});
    if(error) throw error;
    return NextResponse.json({available:true,...data},{headers:changeoverHeaders});
  } catch(error) {
    return historyError(error);
  }
}
