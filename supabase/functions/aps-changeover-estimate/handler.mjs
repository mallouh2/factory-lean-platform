import {evaluateFrozenChangeover} from '../../../src/utils/changeover-qualification.mjs';

const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const revision=value=>typeof value==='string'&&/^[1-9]\d{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;

export function createChangeoverEstimateHandler({url,key,service,fetch:transport=globalThis.fetch}) {
  return async request=>{
    if(request.method!=='POST') return Response.json({error:'method_not_allowed'},{status:405});
    if(!url||!key||!service) return Response.json({error:'changeoverUnavailable'},{status:503});
    const input=await request.json().catch(()=>null);
    if(!input || Object.keys(input).sort().join(',')!=='context,factory,metric,request,revision'
      || ![input.factory,input.context,input.request].every(uuid)||!revision(input.revision)||!['time','scrap'].includes(input.metric))
      return Response.json({error:'changeoverEvidenceInvalid'},{status:400});
    const bearer=request.headers.get('authorization');
    if(!bearer) return Response.json({error:'unauthorized'},{status:401});
    async function read(path,body,privileged=false) {
      const response=await transport(url+path,{method:body===undefined?'GET':'POST',headers:{
        apikey:privileged?service:key,authorization:privileged?`Bearer ${service}`:bearer,'content-type':'application/json',
      },...(body===undefined?{}:{body:JSON.stringify(body)})});
      const data=await response.json();
      if(!response.ok) throw Object.assign(Error('changeoverRequestFailed'),{status:response.status,code:data.code,message:data.message});
      return data;
    }
    try {
      const actor=await read('/auth/v1/user');
      if(!uuid(actor.id)||!actor.email_confirmed_at) return Response.json({error:'unauthorized'},{status:401});
      const scope={p_factory:input.factory,p_context:input.context,p_metric:input.metric,p_revision:input.revision};
      const snapshot=await read('/rest/v1/rpc/aps_changeover_qualification_read',scope);
      const evaluation=evaluateFrozenChangeover(snapshot);
      if(evaluation.state!=='qualified') return Response.json({evaluation,publication:null});
      const publication=await read('/rest/v1/rpc/aps_changeover_estimate_publish',{
        ...scope,p_actor:actor.id,p_request:input.request,p_evaluation:evaluation,
      },true);
      return Response.json({evaluation,publication});
    } catch(error) {
      const status=error.code==='PGRST202'||error.message==='Public RPC execution not granted'?503
        :error.code==='40001'||error.status===409?409:[401,403,404].includes(error.status)?error.status:503;
      return Response.json({error:status===409?'changeoverCaptureConflict':status===403?'permissionError':'changeoverUnavailable'},{status});
    }
  };
}
