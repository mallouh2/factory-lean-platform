'use client';

import {useEffect,useRef,useState} from 'react';
import type {FeatureProps} from './types';

const actions=['native_only','all_recorded','other_channels','withdrawn','interrupted','suspected','cleared'] as const;
type Action=typeof actions[number];
type Decision={revision:number;effective_on:string;through_on:string|null;incident_id:string|null;action:Action;reason:string};
type Journal={revision:string;decisions:Decision[];incidents:Decision[]};

export default function DemandCoverageGovernance({factory,t}:{factory:string;t:FeatureProps['t']}){
  const [open,setOpen]=useState(false),[journal,setJournal]=useState<Journal|null>(null),[refresh,setRefresh]=useState(0);
  const [action,setAction]=useState<Action>('native_only'),[from,setFrom]=useState(''),[through,setThrough]=useState('');
  const [reason,setReason]=useState(''),[incident,setIncident]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const request=useRef<{identity:string;id:string}|null>(null);
  const url=`/api/demand-history?factory=${factory}&coverage=1`;
  const isIncident=actions.indexOf(action)>=4;
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    fetch(url,{cache:'no-store',signal:controller.signal})
      .then(async result=>{if(!result.ok)throw Error((await result.json()).error);return result.json();})
      .then(data=>{if(!controller.signal.aborted)setJournal(data);})
      .catch(failure=>{if(!controller.signal.aborted)setError(failure.message||'historyUnavailable');});
    return ()=>controller.abort();
  },[open,refresh,url]);
  const incidents=journal?.incidents??[];
  async function save(){
    if(!journal||busy)return;
    const input={factory,kind:'coverage',expected:journal.revision,action,from,through:isIncident?through||null:null,
      incident:isIncident?incident||null:null,reason:reason.trim()};
    const identity=JSON.stringify(input);
    if(request.current?.identity!==identity)request.current={identity,id:crypto.randomUUID()};
    setBusy(true);setError('');
    try{
      const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...input,request:request.current.id})});
      const response=await result.json();
      if(!result.ok)throw Error(response.error);
      setReason('');setIncident('');request.current=null;setJournal(null);setRefresh(value=>value+1);
    }catch(failure){
      const message=failure instanceof Error?failure.message:'historyUnavailable';
      setError(message);
      if(message==='historyReviewChanged'){setJournal(null);setRefresh(value=>value+1);}
    }finally{setBusy(false);}
  }
  return <details className="history-native-detail" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('demandCoverageGovernance')}</summary>
    {open&&<>
      <p className="history-hint">{t('demandCoveragePolicyHint')}</p>
      {error&&<div className="history-warning"><p role="alert">{t(error)}</p>
        {!journal&&<button type="button" onClick={()=>{setError('');setRefresh(value=>value+1);}}>{t('historyRetry')}</button>}
      </div>}
      {!journal&&!error&&<p role="status">{t('loading')}</p>}
      {journal&&<>
        <form onSubmit={event=>{event.preventDefault();void save();}}>
          <fieldset disabled={busy} className="history-decision">
            <div className="history-form-grid">
              <label>{t('demandCoverageDecision')}<select value={action} onChange={event=>{setAction(event.target.value as Action);setIncident('');}}>
                {actions.map(value=><option value={value} key={value}>{t(`demandCoverage_${value}`)}</option>)}
              </select></label>
              <label>{t('historyFrom')}<input type="date" dir="ltr" required value={from} onChange={event=>setFrom(event.target.value)}/></label>
              {isIncident&&<label>{t('demandCoverageThrough')}<input type="date" dir="ltr" value={through}
                onChange={event=>setThrough(event.target.value)}/></label>}
              {isIncident&&<label>{t('demandCoverageIncident')}<select required={action==='cleared'} value={incident} onChange={event=>{
                const selected=incidents.find(row=>row.incident_id===event.target.value);
                setIncident(event.target.value);
                if(selected){setFrom(selected.effective_on);setThrough(selected.through_on??'');}
              }}>
                <option value="">{t('demandCoverageNewIncident')}</option>
                {incidents.map(row=><option value={row.incident_id!} key={row.incident_id}>{row.effective_on} · {row.reason}</option>)}
              </select></label>}
            </div>
            <label>{t('historyApprovalReason')}<input required maxLength={500} value={reason} onChange={event=>setReason(event.target.value)}/></label>
            <button type="submit" disabled={!from||!reason.trim()||action==='cleared'&&!incident}>{t('save')}</button>
          </fieldset>
        </form>
        {!!journal.decisions.length&&<details><summary>{t('demandCoverageRecentDecisions')}</summary>
          <ul>{journal.decisions.map(row=><li key={row.revision}><bdi dir="ltr">{row.effective_on}</bdi> · {t(`demandCoverage_${row.action}`)} · {row.reason}</li>)}</ul>
        </details>}
      </>}
    </>}
  </details>;
}
