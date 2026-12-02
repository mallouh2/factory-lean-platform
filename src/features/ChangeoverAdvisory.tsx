import {useState} from 'react';
import Link from 'next/link';
import {Field} from '@/components/ui';
import {OperationalMetric} from '@/components/OperationalMetrics';
import {useHistoryData} from '@/hooks/useHistoryData';
import {formatChangeoverDuration} from '@/utils/production-flow.mjs';
import type {FeatureProps} from './types';

export type ChangeoverContext = {id:string;before_name:string|null;before_name_ar:string|null;after_name:string|null;after_name_ar:string|null;
  before_version:number|null;after_version:number|null;equipment_revision:string;epoch:string};

export function changeoverContextLabel(item:ChangeoverContext,lang:FeatureProps['lang'],t:FeatureProps['t']) {
  const name=(en:string|null,ar:string|null)=> (lang==='ar'?ar||en:en)||t('notAvailable');
  const version=(number:number|null)=>number==null?'':` (${t('changeoverRecipeVersion')} ${number.toLocaleString(lang,{numberingSystem:'latn'})})`;
  return `${name(item.before_name,item.before_name_ar)}${version(item.before_version)} ${lang==='ar'?'←':'→'} `+
    `${name(item.after_name,item.after_name_ar)}${version(item.after_version)} · ${item.equipment_revision} / ${item.epoch}`;
}

export type Advice = {state:'active';value:string;unit:'s'|'kg';review_due?:boolean;source?:'learned'|'engineering'}
  | {state:'withheld';reason:string};
type Metrics=Record<'time'|'scrap',Advice>;
const restartMetrics=['elapsed_to_stability','line_blocked','scrap'] as const;
type RestartMetric=typeof restartMetrics[number];
type RestartValue={value:string;source:'engineering'|'learned'};
export type RestartAdvice={state:string;line?:string;plannedStart?:string;capacitySource:'basic';basicSeconds?:string|null;
  metrics?:Partial<Record<RestartMetric,RestartValue>>;coverage?:Partial<Record<RestartMetric,string>>;
  readiness?:Partial<Record<RestartMetric,string>>;conflict?:{reason:string}|null;
  plannedGapSeconds?:string|null;predecessor?:string;stopDurationSeconds?:string|null};
export type PlanningAdvice={available:false}|{available:true;planningEnabled?:boolean|null;advisory:{
  state:string;line?:string;planned_start?:string;predecessor?:string;successor?:string;estimates?:Metrics};restart?:RestartAdvice};
type Result = {available:false}|{available:true;estimates:Record<'time'|'scrap',Advice>};
const reasons:Record<string,string>={
  disabled:'changeoverAdvisoryDisabled',baseline:'changeoverAdvisoryBaseline',engineeringStandard:'changeoverAdvisoryEngineering',
  policyChanged:'changeoverAdvisoryPolicyChanged',contextChanged:'changeoverAdvisoryContextChanged',
  invalidated:'changeoverAdvisoryInvalidated',reassessment:'changeoverScrapStale',evidenceChanged:'changeoverScrapStale',
  snapshotUnavailable:'changeoverEvidenceUnavailable',
  awaitingQualification:'changeoverAwaitingQualification',unknown:'changeoverValueUnknown',
};
const metrics=['time','scrap'] as const;
const metricLabel=(metric:'time'|'scrap')=>metric==='time'?'changeoverPlanningTime':'changeoverPlanningScrap';
const adviceSource=(advice:Extract<Advice,{state:'active'}>)=>advice.source==='engineering'?'changeoverSourceEngineering':'changeoverSourceLearned';
const adviceReason=(reason:string)=>reasons[reason]??'changeoverValueUnknown';

export type ChangeoverMatrixRow=ChangeoverContext & {advice:Metrics};
type ChangeoverMatrixResult={available:false}|{available:true;more:boolean;scopeLimited:boolean;
  rows:ChangeoverMatrixRow[]};

export function ChangeoverMatrixPanel({rows,t,lang,pilotConfigured,showDemo=false}:Pick<FeatureProps,'t'|'lang'>&
  {rows:ChangeoverMatrixRow[];pilotConfigured:boolean;showDemo?:boolean}) {
  if(!rows.length) return <div className="changeover-empty">
    <strong>{t(pilotConfigured?'changeoverMatrixNoDirections':'changeoverMatrixNoPilot')}</strong>
    <p>{t(pilotConfigured?'changeoverMatrixEvidenceHelp':'changeoverMatrixPilotHelp')}</p>
    {showDemo&&<Link href={`/aps-changeover-demo?view=matrix&lang=${lang}`}>{t('changeoverOpenDemo')}</Link>}
  </div>;
  const name=(en:string|null,ar:string|null)=>(lang==='ar'?ar||en:en)||t('changeoverValueUnknown');
  return <ul className="lean-changeover-matrix" aria-label={t('changeoverMatrix')}>
    {rows.map(row=><li key={row.id}>
      <div className="changeover-matrix-row">
        <strong className="changeover-direction"><bdi>{name(row.before_name,row.before_name_ar)}</bdi>
          <span aria-hidden="true">{lang==='ar'?'←':'→'}</span><span className="sr-only">{t('changeoverDirectionTo')}</span>
          <bdi>{name(row.after_name,row.after_name_ar)}</bdi></strong>
        {metrics.map(metric=><dl className="changeover-metric" key={metric}>
          <dt>{t(metricLabel(metric))}</dt><dd><MetricValue advice={row.advice[metric]} {...{t,lang}}/></dd>
        </dl>)}
      </div>
      <details className="changeover-row-details">
        <summary>{t('changeoverTransitionDetails')}</summary>
        <p dir="auto">{changeoverContextLabel(row,lang,t)}</p>
        {metrics.some(metric=>{const advice=row.advice[metric];return advice.state==='active'&&advice.review_due;})&&<p>{t('changeoverReviewDue')}</p>}
      </details>
    </li>)}
  </ul>;
}

function MetricValue({advice,t,lang}:Pick<FeatureProps,'t'|'lang'>&{advice:Advice}) {
  if(advice.state==='withheld') return <small className="changeover-chip" data-tone={advice.reason==='invalidated'||advice.reason==='evidenceChanged'?'review':'neutral'}>{t(adviceReason(advice.reason))}</small>;
  const value=advice.unit==='s'?formatChangeoverDuration(advice.value,lang):`${advice.value} ${t('lossKg')}`;
  return <>
    <strong><bdi dir={value?'ltr':'auto'}>{value??t('changeoverValueUnknown')}</bdi></strong>
    <small className="changeover-chip" data-tone={advice.source==='engineering'?'neutral':'ready'}>{t(adviceSource(advice))}</small>
  </>;
}

export function ChangeoverMatrix({factory,lang,t,pilotConfigured}:Pick<FeatureProps,'lang'|'t'>&{factory:string;pilotConfigured:boolean}) {
  const [open,setOpen]=useState(false);
  const [page,setPage]=useState(0);
  const query=new URLSearchParams({factory,page:String(page)});
  const source=useHistoryData<ChangeoverMatrixResult>(open?'/api/aps-changeover/matrix?'+query:null,'');
  const matrix=source.data?.available?source.data:null;
  return <details className="lean-action lean-changeover" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('changeoverMatrix')}</summary>
    {source.loading&&<p role="status">{t('loading')}</p>}
    {source.error&&<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>}
    {source.data?.available===false&&<p>{t('changeoverUnavailable')}</p>}
    {matrix&&<>
      <ChangeoverMatrixPanel rows={matrix.rows} {...{t,lang,pilotConfigured}} showDemo={process.env.NODE_ENV==='development'}/>
      {matrix.scopeLimited&&<small>{t('changeoverRecentEvidenceOnly')}</small>}
      {(page>0||matrix.more)&&<div className="lean-changeover-state">
        <button type="button" disabled={page===0} onClick={()=>setPage(page-1)}>{t('previous')}</button>
        <bdi dir="ltr">{(page+1).toLocaleString(lang,{numberingSystem:'latn'})}</bdi>
        <button type="button" disabled={!matrix.more} onClick={()=>setPage(page+1)}>{t('next')}</button>
      </div>}
    </>}
  </details>;
}

export function PlanningChangeoverAdvice({factory,item,line,start,baseline,showChangeover=true,t,lang}:Pick<FeatureProps,'t'|'lang'> &
  {factory:string;item:string;line:string;start:string|null;baseline:number|null;showChangeover?:boolean}) {
  const query=new URLSearchParams({factory,item});
  if(line&&start){query.set('restart','1');query.set('line',line);query.set('start',start);}
  const source=useHistoryData<PlanningAdvice>('/api/aps-changeover/estimate?'+query,'');
  return <PlanningChangeoverAdvisoryPanel data={source.data} loading={source.loading} error={source.error} reload={source.reload}
    {...{line,start,baseline,showChangeover,t,lang}}/>;
}

const restartStates:Record<string,string>={
  observedRestart:'restartObserved',confirmedStartup:'restartStartupObserved',continuousCurrentRun:'restartContinuous',
  verifiedFutureContextRequired:'restartFutureUnknown',restartEvidenceIncomplete:'restartEvidenceIncomplete',
  maintenanceHold:'restartMaintenanceHold',physicalStopOpen:'restartPhysicalStopOpen',
  physicalEvidenceUnavailable:'restartEvidenceIncomplete',outsidePilot:'changeoverOutsidePilot',
  sequenceAmbiguous:'changeoverPredecessorUnknown',planUnverified:'changeoverPlanChanged',planChanged:'changeoverPlanChanged',
};
const restartLabels:Record<RestartMetric,string>={elapsed_to_stability:'restartElapsed',line_blocked:'restartBlocked',scrap:'restartScrap'};
const restartReadiness:Record<string,string>={verifiedEvidenceRequired:'restartEvidenceIncomplete',approvedPolicyRequired:'restartPolicyRequired',
  comparableBaselineRequired:'restartBaselineRequired',engineeringStandard:'changeoverAdvisoryEngineering',
  qualifiedEstimateRequired:'changeoverNoQualifiedEvidence',readyForEngineeringReview:'restartReadyForReview',
  reassessmentRequired:'changeoverReviewDue'};

export function RestartPlanningSummary({advice,t,lang}:Pick<FeatureProps,'t'|'lang'>&{advice:RestartAdvice}) {
  const relevant=restartMetrics.filter(metric=>advice.readiness?.[metric]);
  const blocked=advice.conflict?.reason==='blockedExceedsElapsed';
  const duration=(value:string|null|undefined)=>value==null?null:formatChangeoverDuration(value,lang,true);
  const basic=duration(advice.basicSeconds);
  return <section className="planning-support changeover-advice restart-planning-advice" aria-label={t('restartPlanningTitle')}>
    <div className="changeover-advice-heading">
      <h3>{t('restartPlanningTitle')}</h3>
      <small className="changeover-chip" data-tone={blocked?'review':'neutral'}>{t(restartStates[advice.state]??'restartFutureUnknown')}</small>
    </div>
    <small className="changeover-advice-fallback">{t('changeoverBasicInUse')} {basic!==null&&<bdi dir="ltr">{basic}</bdi>}</small>
    {blocked&&<p role="status">{t('restartTimeConflict')}</p>}
    <dl className="fl-operational-metrics">
      {restartMetrics.map(metric=>{
        const reading=advice.metrics?.[metric];
        const state=advice.readiness?.[metric];
        const coverage=advice.coverage?.[metric];
        const value=reading&&(metric==='scrap'?`${reading.value} ${t('lossKg')}`:duration(reading.value));
        const invalidated=state==='reassessmentRequired'||coverage==='invalidated';
        const zero=!!value&&/^0(?:\.0+)?$/.test(reading?.value??'');
        return <OperationalMetric key={metric} label={t(restartLabels[metric])} value={value||t('changeoverValueUnknown')}
          unknown={!value} tone={invalidated?'warning':reading?.source==='learned'?'success':reading?'info':'neutral'}
          detail={<>
            {reading&&<span>{t(reading.source==='engineering'?'changeoverSourceEngineering':'changeoverSourceLearned')}</span>}
            {zero&&<span>· {t('restartApprovedZero')}</span>}
            {invalidated&&<span>{t('changeoverAdvisoryInvalidated')}</span>}
            {!reading&&!invalidated&&state&&<span>{t(restartReadiness[state]??'changeoverValueUnknown')}</span>}
            {reading&&state==='readyForEngineeringReview'&&<span>· {t('restartReadyForReview')}</span>}
          </>}/>;
      })}
    </dl>
    <details>
      <summary>{t('changeoverAdvisoryDetails')}</summary>
      <div className="changeover-advice-body">
        <p>{t('restartCapacityScope')}</p>
        {advice.predecessor&&<small>{t('restartPreviousOrder')} <bdi>{advice.predecessor}</bdi></small>}
        {advice.plannedGapSeconds!=null&&<small>{t('restartPlannedGap')} <bdi>{duration(advice.plannedGapSeconds)}</bdi></small>}
        {advice.stopDurationSeconds!=null&&<small>{t('restartObservedStop')} <bdi>{duration(advice.stopDurationSeconds)}</bdi></small>}
        {relevant.map(metric=><small key={metric}>{t(restartLabels[metric])} · {t(restartReadiness[advice.readiness?.[metric]??'']??'changeoverValueUnknown')}</small>)}
      </div>
    </details>
  </section>;
}

export function PlanningChangeoverAdvisoryPanel({data,loading=false,error='',reload,line,start,baseline,showChangeover=true,t,lang}:
  Pick<FeatureProps,'t'|'lang'> & {data:PlanningAdvice|null;loading?:boolean;error?:string;reload?:()=>void;
    line:string;start:string|null;baseline:number|null;showChangeover?:boolean}) {
  const result=!loading&&data?.available?data.advisory:null;
  const scopeChanged=result?.state==='resolved'&&(result.line!==line||Date.parse(result.planned_start??'')!==Date.parse(start??''));
  const resolution=scopeChanged?'planChanged':result?.state;
  const fallback:Record<string,string>={planChanged:'changeoverPlanChanged',planUnverified:'changeoverPlanChanged',
    outsidePilot:'changeoverOutsidePilot',continuous:'changeoverContinuous',executionUncertain:'changeoverPredecessorUnknown',
    sequenceAmbiguous:'changeoverPredecessorUnknown',predecessorUnknown:'changeoverPredecessorUnknown',
    configurationUnverified:'changeoverConfigurationUnverified',transitionUnknown:'changeoverConfigurationUnverified'};
  const off=data?.available&&data.planningEnabled===false&&!loading;
  const estimates=!off&&resolution==='resolved'?result?.estimates:undefined;
  const available=metrics.filter(metric=>estimates?.[metric].state==='active');
  const awaiting=metrics.some(metric=>{const evidence=estimates?.[metric];return evidence?.state==='withheld'
    && (evidence.reason==='awaitingQualification'||evidence.reason==='snapshotUnavailable');});
  const status=loading?'loading':off?'changeoverAdvisoryDisabled':
    available.length===2?'changeoverBothMetrics':available.length===1?'changeoverPartialMetrics':
    awaiting?'changeoverNoQualifiedEvidence':resolution==='resolved'?'changeoverQualifiedAdviceUnavailable':
    fallback[resolution??'']??'changeoverBasicInUse';
  const usesBasic=available.length<2;
  const basicTime=!loading&&!available.includes('time')&&baseline!==null?formatChangeoverDuration(baseline,lang):null;
  const restart=data?.available&&!loading?data.restart:undefined;
  const matchingRestart=restart&&(!restart.line||restart.line===line)&&(!restart.plannedStart||
    Date.parse(restart.plannedStart)===Date.parse(start??''));
  return <>{showChangeover&&<section className="planning-support changeover-advice" aria-label={t('changeoverAdvisoryTitle')}>
    <div className="changeover-advice-heading">
      <strong>{t('changeoverAdvisoryTitle')}</strong>{' '}
      <small className="changeover-chip" data-tone={available.length?'ready':'neutral'} role="status">{t(status)}</small>
    </div>
    {usesBasic&&!loading&&status!=='changeoverBasicInUse'&&<small className="changeover-advice-fallback">
      {t(available.length?'changeoverBasicForUncovered':'changeoverBasicInUse')}</small>}
      {error&&<p role="alert">{t(error)} {reload&&<button type="button" onClick={reload}>{t('refresh')}</button>}</p>}
      {data?.available===false&&<p>{t('changeoverUnavailable')}</p>}
      {!loading&&<dl className="changeover-advice-metrics">
        {metrics.map(metric=>{
          const advice=estimates?.[metric];
          return <div className="changeover-metric" key={metric}><dt>{t(metricLabel(metric))}</dt><dd>
            {advice?<MetricValue advice={advice} {...{t,lang}}/>:<small>{t('changeoverValueUnknown')}</small>}
            {advice?.state==='active'&&advice.review_due&&<small>{t('changeoverReviewDue')}</small>}
          </dd></div>;
        })}
      </dl>}
      {basicTime&&<p className="changeover-basic-amount">{t('changeoverStaticSetup')} <bdi>{basicTime}</bdi></p>}
    {!loading&&<details>
      <summary>{t('changeoverAdvisoryDetails')}</summary>
      <div className="changeover-advice-body">
        {resolution&&fallback[resolution]&&<p>{t(fallback[resolution])}</p>}
        {result&&resolution==='resolved'&&<p><bdi>{result.predecessor}</bdi> {lang==='ar'?'←':'→'} <bdi>{result.successor}</bdi></p>}
        <small>{t('changeoverAdvisoryScope')}</small> {resolution==='resolved'&&reload&&<button type="button" onClick={reload}>{t('refresh')}</button>}
      </div>
    </details>}
  </section>}{matchingRestart&&<RestartPlanningSummary advice={restart} {...{t,lang}}/>}</>;
}

export default function ChangeoverAdvisory({factory,t,lang}:Pick<FeatureProps,'t'|'lang'> & {factory:string}) {
  const [open,setOpen]=useState(false);
  const [context,setContext]=useState('');
  const transitions=useHistoryData<{available:boolean;contexts?:ChangeoverContext[];moreContexts?:boolean}>(
    open?'/api/aps-changeover/evidence?'+new URLSearchParams({factory}):null,'');
  const selected=transitions.data?.contexts?.some(item=>item.id===context)?context:'';
  const advice=useHistoryData<Result>(open&&selected?'/api/aps-changeover/estimate?'+new URLSearchParams({factory,context:selected}):null,'');
  const result=advice.data?.available?advice.data.estimates:null;
  return <details className="lean-action lean-changeover" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{t('changeoverAdvisoryTitle')}</summary>
    {open&&<>
      {(transitions.loading||advice.loading)&&<p role="status">{t('loading')}</p>}
      {(transitions.error||advice.error)&&<p role="alert">{t(transitions.error||advice.error)}{' '}
        <button type="button" onClick={transitions.error?transitions.reload:advice.reload}>{t('refresh')}</button></p>}
      {(transitions.data?.available===false||advice.data?.available===false)&&<p>{t('changeoverUnavailable')}</p>}
      {transitions.data?.available&&(transitions.data.contexts?.length?<div className="form-grid">
        <Field label={t('changeoverTransition')}><select value={selected} dir="auto" onChange={e=>setContext(e.target.value)}>
          <option value="">{t('choose')}</option>
          {transitions.data.contexts.map(item=><option key={item.id} value={item.id}>{changeoverContextLabel(item,lang,t)}</option>)}
        </select></Field>
      </div>:<p>{t('changeoverNoEvidence')}</p>)}
      {transitions.data?.moreContexts&&<small>{t('changeoverRecentEvidenceOnly')}</small>}
      {result&&<><dl className="lean-changeover-evidence">{(['time','scrap'] as const).map(metric=>{
        const estimate=result[metric];
        return <div key={metric}><dt>{t(metric==='time'?'changeoverPlanningTime':'changeoverPlanningScrap')}</dt><dd>
          <MetricValue advice={estimate} {...{t,lang}}/>
          {estimate.state==='active'&&estimate.review_due&&<> · {t('changeoverReviewDue')}</>}
        </dd></div>;
      })}</dl><small>{t('changeoverAdvisoryScope')}</small>{' '}
        <button type="button" disabled={advice.loading} onClick={advice.reload}>{t('refresh')}</button></>}
    </>}
  </details>;
}
