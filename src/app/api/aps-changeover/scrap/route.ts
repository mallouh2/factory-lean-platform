import {NextRequest,NextResponse} from 'next/server';
import {authenticatedClient,authorize,verifyOrigin} from '@/services/authorization';
import {historyError,historyUuid} from '@/services/history-response';
import {changeoverError,changeoverHeaders,changeoverRpcUnavailable} from '@/services/changeover-response';

export async function GET(request:NextRequest) {
  try {
    const factory=historyUuid(request.nextUrl.searchParams.get('factory'));
    const entry=historyUuid(request.nextUrl.searchParams.get('entry'));
    const session=await authenticatedClient();
    await authorize(factory,'quality','view',session);
    await authorize(factory,'lean','view',session);
    const {data,error}=await session.db.rpc('aps_changeover_scrap_context',{p_factory:factory,p_entry:entry});
    if (changeoverRpcUnavailable(error)) return NextResponse.json({choices:[]},{headers:changeoverHeaders});
    if (error) throw error;
    return NextResponse.json({choices:data},{headers:changeoverHeaders});
  } catch(error) {return historyError(error);}
}

const decimal=(value:unknown)=>typeof value==='string'&&/^\d{1,30}(?:\.\d{1,24})?$/.test(value);
const uuid=(value:unknown)=>historyUuid(typeof value==='string'?value:null);
export async function POST(request:NextRequest) {
  try {
    verifyOrigin(request);
    const factory=historyUuid(request.nextUrl.searchParams.get('factory'));
    const entry=historyUuid(request.nextUrl.searchParams.get('entry'));
    const session=await authenticatedClient();
    await authorize(factory,'quality','edit',session);
    await authorize(factory,'lean','view',session);
    const body=await request.json().catch(()=>null);
    if (!body || !Number.isSafeInteger(body.revision) || body.revision<0
      || ![body.kg,body.precision,body.restart,body.regular].every(decimal)
      || typeof body.complete!=='boolean' || body.disjoint!==true
      || typeof body.ticket!=='string'||!body.ticket.trim()||body.ticket.trim().length>200
      || typeof body.note!=='string'||body.note.trim().length<3||body.note.trim().length>2000)
      return changeoverError('changeoverScrapCheck',400);
    const {error}=await session.db.rpc('aps_changeover_capture_scrap',{
      p_factory:factory,p_entry:entry,p_occurrence:uuid(body.occurrence),p_event:uuid(body.event),p_request:uuid(body.request),
      p_expected:body.revision,p_measurement_ref:body.ticket,p_kg:body.kg,p_resolution:body.precision,p_complete:body.complete,
      p_restart_kg:body.restart,p_regular_kg:body.regular,p_disjoint:body.disjoint,p_note:body.note,
    });
    if (error?.code==='40001'||error?.code==='23505') return changeoverError('changeoverCaptureConflict',409);
    if (error?.code==='22023'||error?.code==='23503') return changeoverError('changeoverScrapCheck',422);
    if (error) throw error;
    return NextResponse.json({ok:true},{headers:changeoverHeaders});
  } catch(error) {
    if (error instanceof Error&&error.message==='invalid_origin') return changeoverError('permissionError',403);
    return historyError(error);
  }
}
