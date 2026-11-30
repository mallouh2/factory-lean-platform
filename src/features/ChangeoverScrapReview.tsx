import {useRef,useState} from 'react';
import {Field,formatTime} from '@/components/ui';
import {useHistoryData} from '@/hooks/useHistoryData';
import {recordingNumber} from '@/utils/production-recording-intent.mjs';
import type {FeatureProps} from './types';

type Review={state:'unknown'|'measured'|'reassessment';revision?:number;kg?:string|null;historical_kg?:string|null;
  weighed_kg?:string;precision?:string;restart_kg?:string;regular_kg?:string;unclassified_kg?:string;
  measurement_ref?:string;note?:string;complete?:boolean};
type Choice={occurrence:string;event:string;predecessor:string;successor:string;finished_at:string;
  total_kg:string;startup_kg:string;restart_floor_kg:string|null;review:Review};

export default function ChangeoverScrapReview({entry,props}: {entry:string;props:FeatureProps}) {
  const {can,t,lang,snapshot}=props;
  const factory=String(snapshot.factory?.id||'');
  const url='/api/aps-changeover/scrap?'+new URLSearchParams({factory,entry});
  const source=useHistoryData<{choices:Choice[]}>(factory&&entry&&can('quality','view')&&can('lean','view')?url:null,'');
  const [selected,setSelected]=useState('');
  const choices=source.data?.choices??[];
  const choice=choices.find(row=>row.occurrence===selected)??choices[0];
  if(!choice) return source.error?<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>:null;
  return <details className="lean-action lean-changeover">
    <summary>{t('changeoverScrapEvidence')}</summary>
    <p><bdi>{choice.predecessor}</bdi> {lang==='ar'?'←':'→'} <bdi>{choice.successor}</bdi> ·
      {' '}{formatTime(choice.finished_at,lang,String(snapshot.factory?.timezone||'UTC'))}</p>
    {choices.length>1&&<Field label={t('changeoverTransition')}><select value={choice.occurrence} onChange={e=>setSelected(e.target.value)}>
      {choices.map(row=><option key={row.occurrence} value={row.occurrence}>{row.predecessor} → {row.successor} · {formatTime(row.finished_at,lang,String(snapshot.factory?.timezone||'UTC'))}</option>)}
    </select></Field>}
    <p>{t('changeoverScrapPosted')} <bdi>{choice.total_kg} {t('lossKg')}</bdi> · {t('changeoverScrapStartup')} <bdi>{choice.startup_kg} {t('lossKg')}</bdi></p>
    <p role="status">{choice.review.state==='reassessment'?t('changeoverScrapStale'):choice.review.state==='unknown'?t('changeoverScrapUnknown')
      :<><bdi>{choice.review.kg}</bdi> {t('lossKg')} · {t('changeoverScrapApproved')}</>}</p>
    {choice.review.unclassified_kg!=null&&<p>{t('changeoverScrapUnclassified')} <bdi>{choice.review.unclassified_kg} {t('lossKg')}</bdi></p>}
    {can('quality','edit')&&choice.restart_floor_kg!==null&&
      <ReviewForm key={choice.occurrence+':'+(choice.review.revision??0)} {...{choice,t,url}} reload={source.reload}/>}
  </details>;
}

function ReviewForm({choice,t,url,reload}:{choice:Choice;t:FeatureProps['t'];url:string;reload:()=>void}) {
  const prior=choice.review;
  const [values,setValues]=useState({kg:prior.weighed_kg??'',precision:prior.precision??'',ticket:prior.measurement_ref??'',
    restart:prior.restart_kg??choice.restart_floor_kg??'0',regular:prior.regular_kg??'0',note:prior.note??''});
  const [complete,setComplete]=useState(false),[disjoint,setDisjoint]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const retry=useRef<{key:string;request:string}|null>(null), pending=useRef(false);
  async function save() {
    if (pending.current) return;
    pending.current=true;setBusy(true);setError('');
    try {
      let numbers;
      try {numbers={kg:recordingNumber(values.kg),precision:recordingNumber(values.precision),restart:recordingNumber(values.restart),regular:recordingNumber(values.regular)};}
      catch {throw new Error('changeoverScrapCheck');}
      const payload={...values,...numbers,occurrence:choice.occurrence,event:choice.event,revision:prior.revision??0,complete,disjoint};
      const key=JSON.stringify(payload);
      if(retry.current?.key!==key) retry.current={key,request:crypto.randomUUID()};
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,request:retry.current.request})});
      const body=await response.json();
      if(!response.ok) throw new Error(body.error||'dataWarning');
      reload();
    } catch(cause) {setError(cause instanceof Error?cause.message:'dataWarning');}
    finally {pending.current=false;setBusy(false);}
  }
  const change=(key:keyof typeof values,value:string)=>setValues(prev=>({...prev,[key]:value}));
  const numeric=(key:'kg'|'precision'|'restart'|'regular',label:string)=><Field label={t(label)}>
    <input required inputMode="decimal" maxLength={55} value={values[key]} onChange={e=>change(key,e.target.value)}/>
  </Field>;
  return <form className="recording-form lean-changeover-settings" onSubmit={event=>{event.preventDefault();void save();}}>
    <fieldset disabled={busy}>
      <div className="form-grid">
        {numeric('kg','changeoverScrapWeighed')}{numeric('precision','changeoverScrapResolution')}
        <Field label={t('changeoverScrapTicket')}><input required maxLength={200} readOnly={!!prior.revision} value={values.ticket} onChange={e=>change('ticket',e.target.value)}/></Field>
      </div>
      <details open={Number(choice.restart_floor_kg)>0||undefined}><summary>{t('changeoverScrapOther')}</summary>
        <div className="form-grid">{numeric('restart','changeoverScrapRestart')}{numeric('regular','changeoverScrapRegular')}</div>
      </details>
      <Field label={t('changeoverConfirmationNote')}><input required minLength={3} maxLength={2000} value={values.note} onChange={e=>change('note',e.target.value)}/></Field>
      <label className="lean-changeover-source"><input type="checkbox" checked={complete} onChange={e=>setComplete(e.target.checked)}/>{t('changeoverScrapComplete')}</label>
      <label className="lean-changeover-source"><input required type="checkbox" checked={disjoint} onChange={e=>setDisjoint(e.target.checked)}/>{t('changeoverScrapDisjoint')}</label>
      <button type="submit" className="primary">{busy?t('loading'):t('changeoverScrapApprove')}</button>
    </fieldset>
    {error&&<p role="alert">{t(error)} {error==='changeoverCaptureConflict'&&<button type="button" onClick={reload}>{t('refresh')}</button>}</p>}
  </form>;
}
