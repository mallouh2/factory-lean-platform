import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {compareRecovery,freezeRecoveryStudy} from './aps3e-recovery.mjs';
import {recoveryFixture,disposition,at} from './aps3e-recovery-fixture.mjs';
import {rankingFixture} from './aps3e-opportunity-fixture.mjs';
import {compareControlledOpportunity} from './aps3e-comparison.mjs';
import {formatExactDecimal,readExactDecimal,subtractExact} from './aps3d-capital.mjs';

export const reviewCases=['sequence','combine','recovery','rework','delivery','material','maintenance',
  'warehouse','budget','optional','unsupported-demand','expiry','shared','missing','stale'];
const run=promisify(execFile);
const row=(key,unit,reference,alternative)=>({key,unit,reference,alternative});
const number=value=>value==null?null:String(value);
const currency=(view,report)=>({...report,financialVisible:view,
  metrics:report.metrics.filter(metric=>view||metric.unit!=='QAR')});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const expectedRecord=(baseline,scope)=>({classification:'expected-hypothetical',baseline,scope,
  approved:null,observed:null,realizedCash:null});

function finish(id,result,financeView) {
  const {baselineIdentity,metrics,...data}=result;
  const evidence=digest([id,baselineIdentity,result]);
  return currency(financeView,{case:id,mode:'controlled',state:'comparable',...data,metrics,evidence,
    measurement:expectedRecord(baselineIdentity,id)});
}

export function matchesReviewEvidence(expected,actual) {
  return !expected||expected===actual;
}

export function liveIntegratedReview(coverage, {canFinance=false}={}) {
  const {outstanding,categories,net}=coverage;
  const {asOf,...source}=coverage;
  const evidence=digest(source);
  return {mode:'live',state:'incomplete',reason:'live-evidence',evidence,
    coverage:{outstanding:outstanding??null,physical:categories?.physical??null,incoming:categories?.incoming??null,
      unresolved:categories?.unresolved??null,net:net??null,unit:coverage.product?.unit??null},
    metrics:[],financialVisible:canFinance,measurement:expectedRecord(evidence,'confirmed-coverage')};
}

export function reviewDeltas(metrics) {
  return metrics.map(metric=>{
    const {reference,alternative,key}=metric;
    if(reference==null||alternative==null) return {...metric,delta:null};
    const a=readExactDecimal(reference),b=readExactDecimal(alternative);
    return {...metric,delta:formatExactDecimal(key==='onTime'||key==='covered'?
      subtractExact(b,a):subtractExact(a,b))};
  });
}

async function checkedScheduling(id) {
  const local=process.env.LOCALAPPDATA;
  const python=process.env.FACTORY_LEAN_APS2_PYTHON||
    (local?path.join(local,'Programs','Python','Python312','python.exe'):null);
  if(!python||!path.isAbsolute(python)) throw Error('local Planning checker unavailable');
  const repo=process.cwd();
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    ['systemroot','windir','path','temp','tmp'].includes(key.toLowerCase())));
  const {stdout}=await run(python,['-I','-B',path.join(repo,'tools','aps_phase2','planning_review.py'),id],
    {cwd:repo,windowsHide:true,timeout:6000,maxBuffer:100000,env});
  const {reference:a,alternative:b,scrapKind,checked}=JSON.parse(stdout);
  if(!checked||JSON.stringify(a.quantities)!==JSON.stringify(b.quantities))throw Error('unchecked Planning scope');
  const scrap=r=>r.scrapKg??null;
  return {baselineIdentity:digest([id,a]),schedule:{reference:a.bars,alternative:b.bars},primary:'span',
    metrics:reviewDeltas([
      row('span','minutes',number(a.duration),number(b.duration)),row('setup','minutes',number(a.setup),number(b.setup)),
      row('changeovers','count',number(a.changes),number(b.changes)),
      row(scrapKind==='startup'?'startupScrap':'transitionScrap','kg',scrap(a),scrap(b)),
      row('onTime','count',number(a.onTime),number(b.onTime))
    ]),reason:id==='combine'?'combined':'checked-schedule',checks:['independent','same-demand','fixed-work']};
}

function recoveryReview(id) {
  const data=recoveryFixture(id==='delivery'?{required:'60',available:'60',recoveryStart:9,due:8,plans:['recovery','replacement']}:
    id==='warehouse'?{capacity:'90'}:id==='budget'?{payments:{recovery:'0',replacement:'5500',combined:'5500'}}:{});
  if(id==='rework') data.source=disposition(data.source,'rejected');
  if(id==='maintenance') data.planning.maintenance.push({id:'controlled-hold',factory:'f',line:'line',start:at(2),finish:at(3)});
  if(id==='material'||id==='shared') data.material.pools[0].supply[0].quantity=id==='shared'?'85':'9';
  if(id==='missing') data.routes=[];
  const study=freezeRecoveryStudy(data);
  const result=compareRecovery(study,{scope:study.scope,currentSnapshot:study.id});
  const a=result.alternatives.find(item=>item.kind==='replacement');
  const selected=result.alternatives.find(item=>item.kind===result.preferred);
  const b=result.alternatives.find(item=>item.kind===(id==='delivery'?'recovery':'combined'));
  const compare=a?.state==='feasible'&&b?.state==='feasible';
  const measures=[
    ['work','minutes',a?.productiveAndSetupMs==null?null:a.productiveAndSetupMs/60000,b?.productiveAndSetupMs==null?null:b.productiveAndSetupMs/60000],
    ['material','kg',a?.newMaterials?.kg,b?.newMaterials?.kg],
    ['covered','meter',a?.onTimeCoverage,b?.onTimeCoverage],
    ['cost','QAR',a?.estimatedCost,b?.estimatedCost],
    ['capital','QAR',a?.finance?.capitalChange,b?.finance?.capitalChange],
    ['budgetUsed','QAR',a?.finance?.payment?.budgetCharge,b?.finance?.payment?.budgetCharge],
    ['cash','QAR',a?.finance?.payment?.incrementalCash,b?.finance?.payment?.incrementalCash],
    ['space','positions',a?.physical?.reports?.[0]?.measurements?.[0]?.peak?.occupancy,b?.physical?.reports?.[0]?.measurements?.[0]?.peak?.occupancy],
  ].map(([key,unit,before,after])=>row(key,unit,number(before),number(after)));
  return {baselineIdentity:study.id,primary:id==='delivery'?'covered':'work',state:compare?'comparable':id==='missing'?'incomplete':'blocked',
    metrics:compare?reviewDeltas(measures):measures.map(metric=>({...metric,delta:null})),
    reason:id==='delivery'?'delivery-priority':id==='rework'?'authorized-rework':
      id==='recovery'?'recovery-plus-replacement':id,preferred:selected?.kind??null,
    recovered:selected?.conditionalRecovery??null,replacement:selected?.replacementInput??null,
    checks:['stock-first','quality','receipt','deduplicated','separate-finance'],
    blockers:[...new Set(result.alternatives.flatMap(item=>[item.reason,...item.blockers??[],...item.gaps??[]]).filter(Boolean))]};
}

function opportunityReview(id) {
  const f=rankingFixture();
  if(id==='unsupported-demand') f.data.demand.kind='experimental';
  const capture=f.capture(id==='expiry'?{events:[f.run.event('shutdown',6)]}:
    id==='stale'?{currentSnapshot:'expired-source-revision'}:{});
  const result=compareControlledOpportunity(f.run.opportunity,capture);
  const chosen=result.alternatives.find(row=>row.quantity===result.preferred);
  return {baselineIdentity:capture.reassessment.id,state:chosen?'comparable':id==='stale'?'stale':id==='expiry'?'blocked':'incomplete',
    reason:id,primary:'setup',preferredQuantity:result.preferred,maxQuantity:result.maxSupportedTestedQuantity,
    checks:['continuity','qualified-demand-gate','same-baseline','independent-dimensions'],
    metrics:chosen?reviewDeltas([
      row('setup','minutes',chosen.benefit.setupMinutesAvoided,'0'),
      row('startupScrap','kg',chosen.benefit.startupScrapKgAvoided,'0'),
      row('changeovers','count',chosen.benefit.changeoversAvoided,'0'),
      row('covered','meter','0',chosen.demandCovered),
      row('capital','QAR','0',chosen.capitalExposure)
    ]):[],blockers:chosen?[]:[result.reason]};
}

export async function controlledIntegratedReview(id, financeView=false) {
  if(!reviewCases.includes(id)) throw new RangeError('unknown controlled review');
  const report=['sequence','combine'].includes(id)?await checkedScheduling(id):
    ['optional','unsupported-demand','expiry','stale'].includes(id)?opportunityReview(id):recoveryReview(id);
  return finish(id,report,financeView);
}
