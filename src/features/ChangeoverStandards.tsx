import {useRef, useState} from 'react';
import {Field, localName} from '@/components/ui';
import {useHistoryData} from '@/hooks/useHistoryData';
import type {FeatureProps} from './types';
import type {ChangeoverSettings, ChangeoverSettingsResponse} from '@/types/changeover-settings';
import ChangeoverLearning from './ChangeoverLearning';
import ChangeoverConfiguration from './ChangeoverConfiguration';
import {ChangeoverMatrix} from './ChangeoverAdvisory';

type Draft = {
  revision: number;
  line: string;
  mode: 'manual' | 'assisted';
  reviewDays: string;
};

function preferences(settings: ChangeoverSettings): Draft {
  return {revision:settings.revision,line:settings.line_id??'',
    mode:settings.adoption_mode==='assisted'?'assisted':'manual',reviewDays:String(settings.review_days)};
}

export default function ChangeoverStandards({snapshot,t,lang,can}: Pick<FeatureProps,'snapshot'|'t'|'lang'|'can'>) {
  const [open,setOpen] = useState(false);
  const [draft,setDraft] = useState<Draft|null>(null);
  const [saved,setSaved] = useState<ChangeoverSettings|null>(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [confirmed,setConfirmed] = useState(false);
  const request = useRef(false);
  const factory=String(snapshot.factory?.id||'');
  const endpoint='/api/aps-changeover?'+new URLSearchParams({factory});
  const source=useHistoryData<ChangeoverSettingsResponse>(open&&factory?endpoint:null,'');
  const latest = source.data?.available ? source.data.settings : null;
  const status = saved && latest && saved.revision > latest.revision ? saved : latest;
  const current = status ? draft ?? preferences(status) : null;
  const allowed = can('factory','edit') && can('lean_standards','edit');
  const editable = allowed && status && !status.planning_enabled && status.adoption_mode!=='automatic';
  const lines = (snapshot.tables.production_lines??[]).filter(line=>!line.archived);
  const line = lines.find(candidate=>candidate.id===status?.line_id);
  const modes = {manual:t('changeoverManual'),assisted:t('changeoverAssisted'),automatic:t('changeoverAutomatic')};
  const change = (patch: Partial<Draft>)=>{
    if (current) setDraft({...current,...patch});
    setConfirmed(false);
  };
  const reload = ()=>{
    setError('');
    setDraft(null);
    setSaved(null);
    setConfirmed(false);
    source.reload();
  };

  async function save() {
    if (request.current || !current) return;
    request.current=true;
    setBusy(true);
    setError('');
    setConfirmed(false);
    try {
      const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...current,reviewDays:Number(current.reviewDays)})});
      const body = await response.json();
      if (!response.ok) throw new Error(body.error||'dataWarning');
      setSaved(body.settings);
      setDraft(null);
      setConfirmed(true);
      source.reload();
    } catch (cause) {
      setError(cause instanceof Error?cause.message:'dataWarning');
    } finally {
      setBusy(false);
      request.current=false;
    }
  }

  return <details className="lean-action lean-changeover" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('changeoverStandards')}</summary>
    {open&&<>
      {source.loading&&<p role="status">{t('loading')}</p>}
      {source.error&&<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>}
      {source.data?.available===false&&<p role="status">{t('changeoverUnavailable')}</p>}
      {status&&<>
        <p className="lean-changeover-state"><strong>{t(status.planning_enabled?'changeoverAdvisoryEnabled':'changeoverPlanningCurrent')}</strong>
          {!status.planning_enabled&&<> · {t('changeoverPolicyPending')}</>}</p>
        {editable&&current?<form className="recording-form lean-changeover-settings" onSubmit={event=>{event.preventDefault();void save();}}>
          <fieldset disabled={busy} className="form-grid">
            <Field label={t('changeoverPilotLine')}><select required value={current.line} onChange={event=>change({line:event.target.value})}>
              <option value="">{t('choose')}</option>
              {lines.map(option=><option key={String(option.id)} value={String(option.id)}>{localName(option,lang)}</option>)}
            </select></Field>
            <Field label={t('changeoverAdoptionPreference')}><select value={current.mode} onChange={event=>change({mode:event.target.value==='assisted'?'assisted':'manual'})}>
              <option value="manual">{modes.manual}</option>
              <option value="assisted">{modes.assisted}</option>
            </select></Field>
            <Field label={t('changeoverReviewDays')}><input required type="number" min={1} max={2_147_483_647} step={1}
              value={current.reviewDays} onChange={event=>change({reviewDays:event.target.value})}/></Field>
          </fieldset>
          <button type="submit" className="primary" disabled={busy||!draft||!current.line||error==='changeoverSettingsStale'}>
            {busy?t('loading'):t('save')}
          </button>
          {confirmed&&<p role="status">{t('changeoverSettingsSaved')}</p>}
          {error&&<p role="alert">{t(error)} {error==='changeoverSettingsStale'&&
            <button type="button" onClick={reload}>{t('refresh')}</button>}</p>}
        </form>:<p><strong>{line?localName(line,lang):t('changeoverNoPilot')}</strong> · {modes[status.adoption_mode]} ·
          {' '}<bdi>{status.review_days.toLocaleString(lang)}</bdi> {t('planningDays')}</p>}
        {can('orders','view')&&can('lean_standards','edit')&&<ChangeoverConfiguration {...{snapshot,lang,t}}/>}
        {can('orders','view')&&can('downtime','view')&&<ChangeoverMatrix {...{factory,lang,t}} pilotConfigured={Boolean(status.line_id)}/>}
        {status.line_id&&can('downtime','view')&&<ChangeoverLearning key={status.line_id} {...{factory,lang,t}}
          canEditStandards={can('lean_standards','edit')} zone={String(snapshot.factory?.timezone||'UTC')}/>}
      </>}
    </>}
  </details>;
}
