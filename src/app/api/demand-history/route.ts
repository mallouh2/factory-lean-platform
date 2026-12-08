import {NextRequest,NextResponse} from 'next/server';
import {createHash} from 'node:crypto';
import ExcelJS from 'exceljs';
import {authenticatedClient} from '@/services/authorization';
import {demandEvidenceScope} from '@/services/aps3b-analysis-evidence.mjs';
import {historyBrowse,historyScope,historyUuid} from '@/services/aps3b-native.mjs';
import {historyFields,historyPreview,maxHistoryFile,parseHistoryFile,suggestHistorySheet} from '@/services/aps3b-import.mjs';

export const runtime='nodejs';
const headers={'Cache-Control':'private, no-store'};
const response=(value:unknown,status=200)=>NextResponse.json(value,{status,headers});
const canonical=()=>process.env.APP_ENV==='development'&&!process.env.VERCEL_ENV&&
  process.env.SUPABASE_URL==='http://127.0.0.1:29720';
const errors=new Set(['historyFileInvalid','historyFileLimit','historyInvalidScope','historyMappingInvalid',
  'historyDecisionInvalid','historyReviewChanged','historyNativeOverlap','historyImportOverlap','historyRevisionConflict',
  'historyNothingToPublish','historyUnresolved','historyMigrationRequired','historySynthetic','historyDateInvalid',
  'historyIdentityInvalid','historyQuantityInvalid','historyStateInvalid','historyProductUnresolved','historyReconcileRequired',
  'demandCoverageInvalid']);

function errorReply(cause:unknown){
  const err=cause as {code?:string;message?:string};
  if(err.message==='unauthorized')return response({error:'signIn'},401);
  if(err.code==='42501'||err.message==='permission_denied')return response({error:'permissionError'},403);
  const key=err.message&&errors.has(err.message)?err.message:'historyUnavailable';
  return response({error:key},err.code==='40001'?409:key==='historyUnavailable'?503:400);
}

async function boundedBody(req:NextRequest,limit:number) {
  if(!req.body||Number(req.headers.get('content-length'))>limit)throw Error('historyFileLimit');
  const reader=req.body.getReader(), parts:Buffer[]=[];
  let size=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>limit){await reader.cancel();throw Error('historyFileLimit');}
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

type Db=Awaited<ReturnType<typeof authenticatedClient>>['db'];
type ImportSetup=Parameters<typeof historyPreview>[1];
async function capture(db:Db,factory:string,origin:string|null,source:string|null,browse?:ReturnType<typeof historyBrowse>){
  const {data,error}=await db.rpc('aps_phase3b_context',{factory,origin,source,...browse&&{browse}});
  if(error)throw error;
  const truncated=data.native.length>500||data.imported.length>500||data.importKeys.length>500;
  const evidenceRevision=truncated?null:createHash('sha256')
    .update(JSON.stringify([factory,data.native,data.imported])).digest('hex');
  return {...data,truncated,evidenceRevision};
}

async function template(format:string,sample:boolean){
  const filename=sample?'factory-lean-synthetic-demand': 'factory-lean-demand-template';
  const fields=[...historyFields,...sample?['factory_lean_synthetic']:[]];
  const entries=sample?[
    ['SYNTHETIC-1','APS1B-PIPE','2025-11-03','','45','meter','positive','1','','','','partial','Controlled example','yes'],
    ['SYNTHETIC-2','APS1B-PIPE','2025-11-10','','0','meter','zero','1','','','','complete','Complete source statement','yes'],
    ['SYNTHETIC-3','APS1B-PIPE','2025-11-17','','','meter','missing','1','','','','unknown','','yes'],
    ['SYNTHETIC-4','APS1B-PIPE','2025-11-24','','15','meter','censored','1','','','','partial','Known stockout','yes'],
    ['SYNTHETIC-5','EXTERNAL-PIPE','2025-12-01','','18','meter','positive','1','','','','partial','','yes'],
    ['SYNTHETIC-6','APS1B-PIPE','2025-12-08','','2','piece','positive','1','','','','partial','','yes'],
    ['SYNTHETIC-1','APS1B-PIPE','2025-11-03','','45','meter','positive','1','','','','partial','Controlled example','yes'],
    ['SYNTHETIC-7','APS1B-PIPE','2026-11-23','','30','meter','positive','1','','','','partial','','yes'],
  ]:[];
  let body:BodyInit;
  if(format==='xlsx'){
    const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('Demand');
    sheet.addRow(fields);
    sheet.addRows(entries);
    body=new Uint8Array(await workbook.xlsx.writeBuffer()) as BodyInit;
  }else if(format==='csv')body=[fields,...entries].map(row=>row.join(',')).join('\r\n')+'\r\n';
  else throw Error('historyFileInvalid');
  return new NextResponse(body,{headers:{...headers,
    'Content-Type':format==='xlsx'?'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'text/csv;charset=utf-8',
    'Content-Disposition':`attachment; filename="${filename}.${format}"`}});
}

export async function GET(req:NextRequest){
  if(!canonical())return response({error:'historyUnavailable'},404);
  try{
    const {db}=await authenticatedClient();
    const params=req.nextUrl.searchParams;
    const scope=historyScope(params.get('factory'),params.get('origin'));
    if(params.get('coverage')==='1'){
      if(scope.origin)throw Error('historyInvalidScope');
      const {data,error}=await db.rpc('aps_demand_coverage_read',{p_factory:scope.factory});
      if(error)throw error;
      return response(data);
    }
    if(params.get('descriptive')==='1'){
      const product=params.get('product');
      if(scope.origin||product!==null&&!historyUuid.test(product))throw Error('historyInvalidScope');
      const {data,error}=await db.rpc('aps_demand_analysis_read',{p_factory:scope.factory,p_product:product});
      if(error)throw error;
      return response(data,data===null?404:200);
    }
    if(params.get('analysis')==='1'){
      const evidence=demandEvidenceScope({...scope,product:params.get('product'),from:params.get('from'),
        to:params.get('to'),source:params.get('source')??'combined',namespace:params.get('namespace')});
      const {data,error}=await db.rpc('aps_phase3b_evidence',evidence);
      if(error)throw error;
      return response(data);
    }
    const browse=params.has('page')&&!params.has('batch')&&!params.has('template')?historyBrowse({
      product:params.get('product')??'',from:params.get('from')??'',to:params.get('to')??'',
      search:params.get('search')??'',page:Number(params.get('page')),unresolved:params.get('unresolved')==='1',
    }):null;
    const context=await capture(db,scope.factory,scope.origin,null,browse);
    if(params.has('template')){
      if(!context.canEdit)throw Error('permission_denied');
      return template(params.get('template')??'',params.get('sample')==='1');
    }
    const batch=params.get('batch');
    if(batch){
      if(!historyUuid.test(batch))throw Error('historyInvalidScope');
      if(!context.installed)throw Error('historyMigrationRequired');
      const {data,error}=await db.rpc('aps_demand_import_read',{p_factory:scope.factory,p_origin:scope.origin,p_source:null,p_batch:batch});
      if(error)throw error;
      return response(data);
    }
    return response(context);
  }catch(error){return errorReply(error);}
}

export async function POST(req:NextRequest){
  if(!canonical())return response({error:'historyUnavailable'},404);
  if(req.headers.get('origin')!=='http://127.0.0.1:29721')return response({error:'permissionError'},403);
  try{
    const {db}=await authenticatedClient();
    const content=req.headers.get('content-type')??'';
    if(content.startsWith('application/json')){
      const input=JSON.parse((await boundedBody(req,4096)).toString('utf8'));
      const scope=historyScope(input.factory,null);
      if(input.kind==='coverage'){
        const {data,error}=await db.rpc('aps_demand_coverage_decide',{p_factory:scope.factory,p_request:input.request,
          p_expected:input.expected,p_action:input.action,p_effective:input.from,p_through:input.through??null,
          p_incident:input.incident??null,p_reason:input.reason});
        if(error)throw error;
        return response(data);
      }
      const context=await capture(db,scope.factory,null,null);
      if(!context.canApprove)throw Error('permission_denied');
      if(!context.installed)throw Error('historyMigrationRequired');
      if(!historyUuid.test(input.batch)||!/^([a-f0-9]{64})$/.test(input.token)||
         !['approved','invalidated'].includes(input.decision)||typeof input.reason!=='string'||!input.reason.trim())
        throw Error('historyDecisionInvalid');
      const {data,error}=await db.rpc('aps_demand_import_decide',{p_factory:scope.factory,p_batch:input.batch,
        p_token:input.token,p_decision:input.decision,p_reason:input.reason});
      if(error)throw error;
      return response(data);
    }
    if(!content.startsWith('multipart/form-data'))throw Error('historyFileInvalid');
    const form=await new Response(new Uint8Array(await boundedBody(req,maxHistoryFile+32768)),{
      headers:{'Content-Type':content}}).formData();
    const scope=historyScope(form.get('factory'),null);
    const file=form.get('file'), action=form.get('action');
    if(!(file instanceof File)||!['inspect','preview','stage'].includes(String(action)))throw Error('historyFileInvalid');
    let setup:ImportSetup|null=null;
    if(action!=='inspect'){
      try{setup=JSON.parse(String(form.get('setup')));}catch{throw Error('historyMappingInvalid');}
      if(!setup||typeof setup.source!=='string'||setup.source.length>100)throw Error('historyMappingInvalid');
    }
    const context=await capture(db,scope.factory,null,setup?.source??null);
    if(!context.canEdit)throw Error('permission_denied');
    const bytes=Buffer.from(await file.arrayBuffer()), parsed=await parseHistoryFile(file.name,bytes);
    if(!parsed.sheets)throw Error('historyFileInvalid');
    if(action==='inspect')return response({sheets:parsed.sheets.map(sheet=>suggestHistorySheet(sheet,context.products)),
      sample:parsed.sample});
    if(!setup)throw Error('historyMappingInvalid');
    const preview=historyPreview(parsed,setup,{...context,otherCoverage:context.imported});
    if(action==='preview')return response(preview);
    if(!context.installed)throw Error('historyMigrationRequired');
    if(preview.sample)throw Error('historySynthetic');
    if(preview.token!==form.get('token'))throw Error('historyReviewChanged');
    if(!preview.ready)throw Error('historyUnresolved');
    if(form.get('attested')!=='yes')throw Error('historyReconcileRequired');
    const {data,error}=await db.rpc('aps_demand_import_stage',{p_factory:scope.factory,p_name:file.name,
      p_file:bytes.toString('base64'),p_setup:{...setup,attested:true,gaps:preview.gaps,totals:preview.totals},p_review:preview.rows});
    if(error)throw error;
    return response(data);
  }catch(error){return errorReply(error);}
}
