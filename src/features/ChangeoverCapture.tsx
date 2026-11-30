import {useRef,useState} from 'react';
import {Field,formatTime} from '@/components/ui';
import {useHistoryData} from '@/hooks/useHistoryData';
import {recordingNumber} from '@/utils/production-recording-intent.mjs';
import type {FeatureProps} from './types';

type Run = {id:string;order:string;product:string;productAr?:string;at:string;recipes:{id:string;version:number}[]};
type Capture = {occurrence:string;revision:number;seconds:string|null;reassessment_required:boolean;site_evidence:string};
type CaptureContext = {available:boolean;reason?:string;capture?:Capture|null;readOnly?:boolean;
  runs?:{predecessor:Run;successor:Run};sources?:{id:string;equipment:string;equipmentAr?:string;startedAt:string;endedAt:string}[];
  equipmentRevision?:string;epoch?:string};
type Props = Pick<FeatureProps,'t'|'lang'> & {factory:string;event:string;zone:string};

export default function ChangeoverCapture({factory,event,zone,t,lang}: Props) {
  const [open,setOpen]=useState(false);
  const url='/api/aps-changeover/evidence?'+new URLSearchParams({factory,event});
  const source=useHistoryData<CaptureContext>(open?url:null,'');
  const result=source.data;
  return <details className="lean-action lean-changeover" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{t('changeoverCaptureTiming')}</summary>
    {open&&<>
      {source.loading&&<p role="status">{t('loading')}</p>}
      {source.error&&<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>}
      {result?.available===false&&<p role="status">{t('changeoverEvidenceUnavailable')}</p>}
      {result?.capture&&<div className="lean-changeover-state">
        <strong>{t(result.capture.reassessment_required?'changeoverCaptureHistorical':'changeoverCaptureDerived')}</strong>
        {' '}{result.capture.seconds===null?t('notAvailable'):<><bdi>{result.capture.seconds}</bdi> {t('changeoverSeconds')}</>}
        {result.capture.site_evidence==='demonstration'&&<> · {t('changeoverDemoEvidence')}</>}
      </div>}
      {result?.reason&&<p role="status">{t(result.reason)}</p>}
      {result?.readOnly&&<p>{t('changeoverEventOtherLine')}</p>}
      {result?.runs&&result.sources&&!result.readOnly&&(!result.capture||result.capture.reassessment_required)&&
        <CaptureForm key={result.capture?.revision??0} {...{event,zone,t,lang,url}} data={result}
          runs={result.runs} events={result.sources} reload={source.reload}/>}
    </>}
  </details>;
}

function CaptureForm({event,zone,t,lang,url,data,runs,events,reload}: Omit<Props,'factory'> & {
  url:string;data:CaptureContext;runs:NonNullable<CaptureContext['runs']>;
  events:NonNullable<CaptureContext['sources']>;reload:()=>void;
}) {
  const [predecessorRecipe,setPredecessorRecipe]=useState(runs.predecessor.recipes.length===1?runs.predecessor.recipes[0].id:'');
  const [successorRecipe,setSuccessorRecipe]=useState(runs.successor.recipes.length===1?runs.successor.recipes[0].id:'');
  const [equipmentRevision,setEquipmentRevision]=useState(data.equipmentRevision??'');
  const [epoch,setEpoch]=useState(data.epoch??'');
  const [precision,setPrecision]=useState('');
  const [reason,setReason]=useState('');
  const [selected,setSelected]=useState<string[]>(data.capture?events.map(value=>value.id):[event]);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const submission=useRef<{body:string;request:string}|null>(null);
  const pending=useRef(false);
  const occurrence=useRef(data.capture?.occurrence??'');

  async function save() {
    if (pending.current||!predecessorRecipe||!successorRecipe) return;
    pending.current=true;
    setBusy(true);
    setError('');
    try {
      let exactPrecision:string;
      try { exactPrecision=recordingNumber(precision); }
      catch { throw new Error('changeoverEvidenceInvalid'); }
      if (!occurrence.current) occurrence.current=crypto.randomUUID();
      const payload={occurrence:occurrence.current,revision:data.capture?.revision??0,
        predecessor:runs.predecessor.id,successor:runs.successor.id,
        predecessorRecipe,successorRecipe,events:[...selected].sort(),equipmentRevision,epoch,precision:exactPrecision,reason};
      const body=JSON.stringify(payload);
      if (submission.current?.body!==body) submission.current={body,request:crypto.randomUUID()};
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...payload,request:submission.current.request})});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||'dataWarning');
      reload();
    } catch(cause) {
      setError(cause instanceof Error?cause.message:'dataWarning');
    } finally {
      pending.current=false;
      setBusy(false);
    }
  }

  const runField=(run:Run,recipe:string,select:(id:string)=>void,label:string)=>
    <div><strong>{label} · <bdi>{run.order}</bdi></strong>
      <p><bdi>{lang==='ar'?run.productAr||run.product:run.product}</bdi> · {formatTime(run.at,lang,zone)}</p>
      <Field label={t('changeoverRecipeRevision')}><select required value={recipe} onChange={e=>select(e.target.value)}>
        <option value="">{t('choose')}</option>
        {run.recipes.map(version=><option key={version.id} value={version.id}>{t('changeoverRecipeVersion')} {version.version}</option>)}
      </select></Field>
    </div>;
  return <form className="recording-form lean-changeover-settings" onSubmit={e=>{e.preventDefault();void save();}}>
    <fieldset className="form-grid" disabled={busy}>
      {runField(runs.predecessor,predecessorRecipe,setPredecessorRecipe,t('changeoverPreviousWork'))}
      {runField(runs.successor,successorRecipe,setSuccessorRecipe,t('changeoverNextWork'))}
    </fieldset>
    <fieldset disabled={busy||!!data.capture}>
      <legend>{t('changeoverSourceIntervals')}</legend>
      {events.map(source=><label key={source.id} className="lean-changeover-source">
        <input type="checkbox" disabled={source.id===event} checked={selected.includes(source.id)}
          onChange={e=>setSelected(current=>e.target.checked?[...current,source.id]:current.filter(id=>id!==source.id))}/>
        <span>{lang==='ar'?source.equipmentAr||source.equipment:source.equipment}
          {' · '}{formatTime(source.startedAt,lang,zone)} – {formatTime(source.endedAt,lang,zone)}</span>
      </label>)}
    </fieldset>
    <fieldset className="form-grid" disabled={busy}>
      <Field label={t('changeoverEquipmentRevision')}><input required maxLength={200} readOnly={!!data.capture}
        value={equipmentRevision} onChange={e=>setEquipmentRevision(e.target.value)}/></Field>
      <Field label={t('changeoverProcessRevision')}><input required maxLength={200} readOnly={!!data.capture}
        value={epoch} onChange={e=>setEpoch(e.target.value)}/></Field>
      <Field label={t('changeoverTimingPrecision')}><input required inputMode="decimal" maxLength={17}
        value={precision} onChange={e=>setPrecision(e.target.value)}/></Field>
    </fieldset>
    <Field label={t('changeoverConfirmationNote')}><input required minLength={3} maxLength={2000} disabled={busy}
      value={reason} onChange={e=>setReason(e.target.value)}/></Field>
    <button type="submit" className="primary" disabled={busy||error==='changeoverCaptureConflict'}>
      {busy?t('loading'):t('changeoverCaptureTiming')}
    </button>
    {error&&<p role="alert">{t(error)} {error==='changeoverCaptureConflict'&&<button type="button" onClick={reload}>{t('refresh')}</button>}</p>}
  </form>;
}
