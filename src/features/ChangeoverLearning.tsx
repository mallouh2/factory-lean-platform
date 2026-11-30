import {useRef,useState} from 'react';
import {Field,formatTime} from '@/components/ui';
import {useHistoryData} from '@/hooks/useHistoryData';
import type {FeatureProps} from './types';
import {changeoverContextLabel,type ChangeoverContext} from './ChangeoverAdvisory';

type Summary = {state:'incomplete'} | {state:'learning'|'unknown';observed:number;demo:number;revised:number;
  statistics:{mean:number}|null};
type Governance = {available:false} | {available:true;policyHeads:Record<'time'|'scrap',string>|null;
  standards:{id:string;revision:number;metric:'time'|'scrap';value:string;unit:'s'|'kg';effective_at:string}[]};

export default function ChangeoverLearning({factory,lang,t,canEditStandards,zone}:Pick<FeatureProps,'lang'|'t'> &
  {factory:string;canEditStandards:boolean;zone:string}) {
  const [open,setOpen]=useState(false);
  const [selected,setSelected]=useState('');
  const base='/api/aps-changeover/evidence?';
  const list=useHistoryData<{available:boolean;contexts?:ChangeoverContext[];moreContexts?:boolean}>(
    open?base+new URLSearchParams({factory}):null,'');
  const data=useHistoryData<{available:boolean;metrics?:Record<'time'|'scrap',Summary>}>(
    open&&selected&&list.data?.contexts?.some(context=>context.id===selected)?base+new URLSearchParams({factory,context:selected}):null,'');
  const metrics=data.data?.metrics;
  return <details className="lean-action lean-changeover" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{t('changeoverLearning')}</summary>
    {open&&<>
      {(list.loading||data.loading)&&<p role="status">{t('loading')}</p>}
      {(list.error||data.error)&&<p role="alert">{t(list.error||data.error)} <button type="button" onClick={list.error?list.reload:data.reload}>{t('refresh')}</button></p>}
      {list.data?.available===false&&<p>{t('changeoverEvidenceUnavailable')}</p>}
      {list.data?.available&&(!list.data.contexts?.length?<p>{t('changeoverNoEvidence')}</p>:<>
        <div className="lean-changeover-state"><Field label={t('changeoverTransition')}>
          <select dir="auto" value={selected} onChange={e=>setSelected(e.target.value)}>
            <option value="">{t('choose')}</option>
            {list.data.contexts.map(item=><option key={item.id} value={item.id}>{changeoverContextLabel(item,lang,t)}</option>)}
          </select>
        </Field></div>
        {list.data.moreContexts&&<small>{t('changeoverRecentEvidenceOnly')}</small>}
      </>)}
      {metrics&&<><dl className="lean-changeover-evidence">
        {(['time','scrap'] as const).map(metric=>{
          const summary=metrics[metric];
          return <div key={metric}><dt>{t(metric==='time'?'changeoverCaptureDerived':'changeoverScrapEvidence')}</dt>
            <dd>{summary.state==='incomplete'?t('changeoverEvidenceTooLarge'):
              summary.statistics?<><bdi>{summary.statistics.mean.toLocaleString(lang,{maximumFractionDigits:6})}</bdi> {t(metric==='time'?'changeoverSeconds':'lossKg')}
                {' · '}{t('changeoverObservedMean')}</>:t('changeoverNoVerifiedEvidence')}</dd>
            {summary.state!=='incomplete'&&(summary.demo>0||summary.revised>0)&&<dd>
              {summary.demo>0&&<><bdi>{summary.demo.toLocaleString(lang)}</bdi> {t('changeoverDemoEvidence')} </>}
              {summary.revised>0&&<><bdi>{summary.revised.toLocaleString(lang)}</bdi> {t('changeoverStaleEvidence')}</>}
            </dd>}
          </div>;
        })}
      </dl><small>{t('changeoverDescriptiveOnly')}</small></>}
    </>}
    {open&&selected&&canEditStandards&&list.data?.contexts?.some(context=>context.id===selected)&&<>
      <QualificationReadiness key={'qualification-'+selected} {...{factory,t,lang,zone}} context={selected}/>
      <GovernanceDetails key={'governance-'+selected} {...{factory,lang,t,zone}} context={selected}/>
    </>}
  </details>;
}

type QualificationResult={available:false}|{available:true;qualification:{protocol:{revision:number};policy:{version:number};snapshot:object|null};
  evaluation:{state:string;reason?:string;statistics?:{mean:number;n:number};mae?:number;coverage?:{total:number}};
  currentEvidence:{state:string}};
type EstimateHistoryResponse={available:false}|{available:true;history:{unit:'s'|'kg';estimates:{
  estimate:string;adoption_key:string;qualification_revision:number;policy_version:number;model_version:string;
  recorded_at:string;invalidation:{reason:string}|null;evidence:unknown[];
}[]}};

function QualificationReadiness({factory,context,t,lang,zone}:Pick<FeatureProps,'t'|'lang'>&{factory:string;context:string;zone:string}) {
  const [open,setOpen]=useState(false);
  const [metric,setMetric]=useState('time');
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState<{message:string;error:boolean}|null>(null);
  const retry=useRef<{key:string;id:string}|null>(null);
  const flight=useRef(false);
  const endpoint='/api/aps-changeover/qualification?'+new URLSearchParams({factory,context,metric});
  const source=useHistoryData<QualificationResult>(open?endpoint:null,'');
  const result=source.data?.available?source.data:null;
  const candidate=result?.evaluation.statistics;
  const ready=result?.evaluation.state==='qualified'&&result.currentEvidence.state==='current';
  const status=result?.currentEvidence.state==='reassessment'?'changeoverQualificationReassessment'
    :ready?'changeoverReadyForPilot'
    :result?.qualification.snapshot?'changeoverQualificationMoreEvidence':'changeoverQualificationAwaiting';

  async function publish() {
    if(flight.current||!result||!ready) return;
    const key=endpoint+'&revision='+result.qualification.protocol.revision;
    if(retry.current?.key!==key) retry.current={key,id:crypto.randomUUID()};
    flight.current=true;
    setBusy(true);
    setFeedback(null);
    try {
      const response=await fetch(key,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'evaluate',request:retry.current.id})});
      const body=await response.json();
      if(!response.ok) throw new Error(body.error||'dataWarning');
      setFeedback({message:body.publication?'changeoverEstimateRecorded':'changeoverQualificationMoreEvidence',error:false});
      retry.current=null;
    } catch(error) {
      setFeedback({message:error instanceof Error?error.message:'dataWarning',error:true});
    } finally {
      flight.current=false;
      setBusy(false);
      source.reload();
    }
  }
  return <details className="lean-action lean-changeover" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{t('changeoverQualificationReadiness')}</summary>
    {open&&<>
      <Field label={t('changeoverQualificationMetric')}><select value={metric} disabled={busy} onChange={e=>{setMetric(e.target.value);setFeedback(null);}}>
        <option value="time">{t('changeoverPlanningTime')}</option><option value="scrap">{t('changeoverPlanningScrap')}</option>
      </select></Field>
      {source.loading&&<p role="status">{t('loading')}</p>}
      {source.error==='noResults'&&<p>{t('changeoverQualificationNoProtocol')}</p>}
      {source.error&&source.error!=='noResults'&&<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>}
      {source.data?.available===false&&<p>{t('changeoverUnavailable')}</p>}
      {result&&<p role="status">{t(status)} · {t('changeoverQualificationPolicy')} <bdi>{result.qualification.policy.version}</bdi></p>}
      {candidate&&Number.isFinite(candidate.mean)&&<dl className="lean-changeover-evidence">
        <div><dt>{t('changeoverCandidateEstimate')}</dt><dd><bdi>{candidate.mean.toLocaleString(lang,{maximumFractionDigits:6})}
          {' '}{t(metric==='scrap'?'lossKg':'changeoverSeconds')}</bdi></dd></div>
        <div><dt>{t('changeoverTrainingEvidence')}</dt><dd><bdi>{candidate.n.toLocaleString(lang)}</bdi></dd></div>
        {result?.evaluation.coverage&&<div><dt>{t('changeoverHoldoutEvidence')}</dt><dd><bdi>{result.evaluation.coverage.total.toLocaleString(lang)}</bdi></dd></div>}
      </dl>}
      {ready&&<button type="button" disabled={busy||source.loading} onClick={()=>void publish()}>
        {t(busy?'loading':'changeoverRecordEstimate')}</button>}
      {feedback&&<p role={feedback.error?'alert':'status'}>{t(feedback.message)}</p>}
      <EstimateHistory key={metric} {...{factory,context,metric,t,lang,zone}} revision={String(feedback?.message==='changeoverEstimateRecorded')}/>
    </>}
  </details>;
}

function EstimateHistory({factory,context,metric,t,lang,zone,revision}:Pick<FeatureProps,'t'|'lang'>&
  {factory:string;context:string;metric:string;zone:string;revision:string}) {
  const [open,setOpen]=useState(false);
  const url='/api/aps-changeover/estimate?'+new URLSearchParams({factory,context,metric});
  const source=useHistoryData<EstimateHistoryResponse>(open?url:null,revision);
  const history=source.data?.available?source.data.history:null;
  return <details onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('changeoverEstimateHistory')}</summary>
    {source.loading&&<p role="status">{t('loading')}</p>}
    {source.error&&<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>}
    {source.data?.available===false&&<p>{t('changeoverUnavailable')}</p>}
    {history&&(history.estimates.length?<ul className="lean-changeover-matrix">{history.estimates.map(estimate=><li key={estimate.adoption_key}>
      <strong><bdi>{estimate.estimate} {t(history.unit==='kg'?'lossKg':'changeoverSeconds')}</bdi></strong>
      {' · '}{formatTime(estimate.recorded_at,lang,zone)}
      {estimate.invalidation&&<p>{t('changeoverAdvisoryInvalidated')} · {estimate.invalidation.reason}</p>}
      <dl className="lean-changeover-evidence">
        <div><dt>{t('changeoverQualificationPolicy')}</dt><dd><bdi>{estimate.policy_version}</bdi></dd></div>
        <div><dt>{t('changeoverSealedRevision')}</dt><dd><bdi>{estimate.qualification_revision}</bdi></dd></div>
        <div><dt>{t('changeoverModelVersion')}</dt><dd><bdi>{estimate.model_version}</bdi></dd></div>
        <div><dt>{t('changeoverSupportingEvidence')}</dt><dd><bdi>{estimate.evidence.length.toLocaleString(lang)}</bdi></dd></div>
      </dl>
    </li>)}</ul>:<p>{t('noResults')}</p>)}
  </details>;
}

function GovernanceDetails({factory,context,lang,t,zone}:Pick<FeatureProps,'lang'|'t'> & {factory:string;context:string;zone:string}) {
  const [open,setOpen]=useState(false);
  const source=useHistoryData<Governance>(open?'/api/aps-changeover/governance?'+new URLSearchParams({factory,context}):null,'');
  return <details className="lean-action lean-changeover" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{t('changeoverGovernanceHistory')}</summary>
    {open&&source.loading&&<p role="status">{t('loading')}</p>}
    {open&&source.error&&<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>}
    {open&&source.data?.available===false&&<p role="status">{t('changeoverUnavailable')}</p>}
    {open&&source.data?.available&&<>
      {source.data.policyHeads&&<p>{t('changeoverPolicyRevisions')} · {t('changeoverCaptureDerived')}{' '}
        <bdi>{source.data.policyHeads.time==='0'?t('notAvailable'):source.data.policyHeads.time}</bdi> · {t('changeoverScrapEvidence')}{' '}
        <bdi>{source.data.policyHeads.scrap==='0'?t('notAvailable'):source.data.policyHeads.scrap}</bdi></p>}
      {source.data.standards.length?<ul>{source.data.standards.map(rule=><li key={rule.id+':'+rule.revision}>
        <bdi>{rule.value} {t(rule.unit==='kg'?'lossKg':'changeoverSeconds')}</bdi> · {formatTime(rule.effective_at,lang,zone)}
      </li>)}</ul>:<p>{t('noResults')}</p>}
    </>}
  </details>;
}
