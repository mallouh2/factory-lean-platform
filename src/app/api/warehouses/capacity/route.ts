import {NextRequest, NextResponse} from 'next/server';
import {authenticatedClient, verifyOrigin} from '@/services/authorization';
import {reviewCapacityEvidence} from '@/services/aps3c-capacity-evidence.mjs';
import {recordingFailure, recordingFetch} from '@/utils/production-recording-v3.mjs';

const headers = {'Cache-Control': 'private, no-store'};
const uuid = (value: unknown) => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
type Failure = {code?: string; message?: string};
const unavailable = (error: Failure) => ['42883','PGRST202'].includes(error.code ?? '') || error.message === 'Public RPC execution not granted';
const json = (body: unknown, status = 200) => NextResponse.json(body, {status, headers});

function failure(error: unknown) {
  const e = error as Failure;
  if (e.message === 'invalid_origin') return json({error: 'permissionError'}, 403);
  if (['P0001','40001'].includes(e.code ?? '') && /^capacity_[a-z_]+$/.test(e.message ?? '')) {
    return json({error: e.message}, ['capacity_revision','capacity_request_conflict'].includes(e.message!) ? 409 : 422);
  }
  const {status, ...body} = recordingFailure(error);
  return json(body, status);
}

export async function GET(req: NextRequest) {
  try {
    const p = req.nextUrl.searchParams;
    const factory = p.get('factory'), warehouse = p.get('warehouse');
    if (!uuid(factory) || !uuid(warehouse) || [...p.keys()].length !== 2) throw {code:'22023'};
    const {db} = await authenticatedClient(recordingFetch());
    const {data, error} = await db.rpc('aps_capacity_read', {factory, warehouse});
    if (error) {
      if (!unavailable(error)) throw error;
      const existing = await db.rpc('factory_warehouses_read', {factory});
      if (existing.error) throw existing.error;
      if (!existing.data.rows.some((row: {id: string; active: boolean}) => row.id === warehouse && row.active)) throw {code:'42501'};
      const view = await db.rpc('can_access', {factory, module:'warehouse', action:'view'});
      if (view.error || view.data !== true) throw {code:'42501'};
      return json({installed:false, canEdit:existing.data.can_manage, canApprove:false, head:null, approved:null, movements:[]});
    }
    let review;
    try {
      review = reviewCapacityEvidence({factory, warehouse, ...data});
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      review = {state:'incomplete', opening:null, projection:null, knownBreach:null, missing:['verify-physical-evidence']};
    }
    return json({...data, installed:true, review, movements:data.movements.slice(0,300)});
  } catch (error) { return failure(error); }
}

export async function POST(req: NextRequest) {
  try {
    verifyOrigin(req);
    const body = await req.text();
    if (body.length > 67000) throw {code:'22023'};
    const a = JSON.parse(body);
    if (!uuid(a?.factory) || !uuid(a.warehouse) || !uuid(a.request) ||
      !Number.isSafeInteger(a.expected) || a.expected < 0 || a.expected >= 2147483647) throw {code:'22023'};
    const {db} = await authenticatedClient(recordingFetch());
    const keys = a.operation === 'attribute' ?
      ['factory','warehouse','operation','ledger','movement','expected','evidence','request'] :
      ['factory','warehouse','operation','expected','effective','evidence','reason','request'];
    if (!['draft','approve','attribute'].includes(a.operation) || Object.keys(a).length !== keys.length ||
      !Object.keys(a).every(key => keys.includes(key))) throw {code:'22023'};
    if (a.operation === 'attribute' && (!uuid(a.movement) || !['finished','raw'].includes(a.ledger))) throw {code:'22023'};
    const {operation, ...parameters} = a;
    const {data, error} = operation === 'attribute' ? await db.rpc('aps_capacity_attribute', parameters) :
      await db.rpc('aps_capacity_configure', {...parameters, operation});
    if (error) {
      if (unavailable(error)) return json({error:'capacity_uninstalled'}, 503);
      throw error;
    }
    return json({data});
  } catch (error) { return failure(error); }
}
