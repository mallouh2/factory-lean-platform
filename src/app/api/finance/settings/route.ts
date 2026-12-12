import {NextRequest, NextResponse} from 'next/server';
import {authenticatedClient, verifyOrigin} from '@/services/authorization';
import {estimateNativeInventory} from '@/services/aps3d-financial-settings.mjs';
import {projectLiquidity} from '@/services/aps3d-liquidity.mjs';
import {recordingFailure, recordingFetch} from '@/utils/production-recording-v3.mjs';

const headers={'Cache-Control':'private, no-store'};
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers});
const uuid=(id:unknown)=>typeof id==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id);
type Failure={code?:string;message?:string};
const missing=(e:Failure)=>['42883','PGRST202'].includes(e.code??'')||e.message==='Public RPC execution not granted';

function failure(error:unknown){
  const e=error as Failure;
  if(e.message==='invalid_origin') return json({error:'permissionError'},403);
  if(e.code==='42501') return json({error:'permissionError'},403);
  if(e.code==='40001'&&/^finance_[a-z_]+$/.test(e.message??'')) return json({error:e.message},409);
  if(e.code==='22023'&&/^finance_[a-z_]+$/.test(e.message??'')) return json({error:e.message},422);
  if(e instanceof SyntaxError||e.code==='22023') return json({error:'finance_invalid_settings'},422);
  const {status,...body}=recordingFailure(error);
  return json(body,status);
}

export async function GET(req:NextRequest){
  try{
    const factory=req.nextUrl.searchParams.get('factory');
    if(!uuid(factory)||req.nextUrl.searchParams.size!==1) throw {code:'22023'};
    const {db}=await authenticatedClient(recordingFetch());
    const {data,error}=await db.rpc('aps_finance_read',{factory});
    if(error){
      if(!missing(error)) throw error;
      const access=await db.rpc('can_access',{factory,module:'settings',action:'edit'});
      if(access.error||access.data!==true) return json({error:'permissionError'},403);
      return json({installed:false,canEdit:false});
    }
    const {positions,...settings}=data;
    const valuation=estimateNativeInventory(factory,{...settings,positions});
    return json({...settings,installed:true,valuation,liquidity:projectLiquidity(settings)});
  }catch(error){return failure(error);}
}

export async function POST(req:NextRequest){
  try{
    verifyOrigin(req);
    const body=await req.text();
    if(Buffer.byteLength(body)>92000) throw {code:'22023'};
    const input=JSON.parse(body);
    if(!input||Object.keys(input).length!==4||!uuid(input.factory)||!uuid(input.request)||!input.settings||
      !Number.isSafeInteger(input.expected)||input.expected<0||input.expected>=2147483646) throw {code:'22023'};
    const {db}=await authenticatedClient(recordingFetch());
    const {data,error}=await db.rpc('aps_finance_update',{factory:input.factory,expected:input.expected,request:input.request,settings:input.settings});
    if(error){
      if(missing(error)) return json({error:'finance_uninstalled'},503);
      throw error;
    }
    return json({revision:data.revision});
  }catch(error){return failure(error);}
}
