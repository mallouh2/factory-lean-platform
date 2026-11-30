import {useId,useRef,useState} from 'react';
import {Field,formatTime,localName} from '@/components/ui';
import {useHistoryData} from '@/hooks/useHistoryData';
import type {FeatureProps} from './types';

type Configuration={
  revision:string;pinnedRecipeId:string|null;plan:{revision:number;line:string;start:string}|null;
  runs:{id:string;line:string;started:string;state:string}[];
  recipes:{id:string;version:number;created_at:string}[];
  history:{revision:string;plan_revision:number;run_id:string|null;recipe_id:string;equipment_revision:string;epoch:string;marked_at:string;reason:string}[];
};
type ConfigurationResponse={available:false}|{available:true;configuration:Configuration};

export default function ChangeoverConfiguration({snapshot,lang,t}:Pick<FeatureProps,'snapshot'|'lang'|'t'>) {
  const [open,setOpen]=useState(false);
  const [item,setItem]=useState('');
  const [filter,setFilter]=useState('');
  const orders=(snapshot.tables.production_orders??[]).filter(order=>order.start_time||order.actual_start);
  const productList=snapshot.tables.products??[];
  const visible=orders.filter(order=>String(order.code).toLowerCase().includes(filter.trim().toLowerCase())).slice(0,40);
  const selected=orders.find(order=>order.id===item);
  const options=selected&&!visible.includes(selected)?[selected,...visible]:visible;
  const factory=String(snapshot.factory?.id??'');
  const base='/api/aps-changeover/configuration?'+new URLSearchParams({factory});
  const source=useHistoryData<ConfigurationResponse>(open&&selected?base+'&'+new URLSearchParams({item}):null,'');
  const configuration=source.data?.available?source.data.configuration:null;
  return <details className="lean-action lean-changeover" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{t('changeoverVerifyConfiguration')}</summary>
    {open&&<>
      <div className="form-grid">
        <Field label={t('search')}><input value={filter} onChange={event=>setFilter(event.target.value)}/></Field>
        <Field label={t('productionOrder')}><select value={item} onChange={event=>setItem(event.target.value)}>
          <option value="">{t('choose')}</option>
          {options.map(order=><option key={String(order.id)} value={String(order.id)}>{String(order.code)}</option>)}
        </select></Field>
      </div>
      {selected&&<p dir="auto">{localName(productList.find(product=>product.id===selected.product_id),lang)}</p>}
      {source.loading&&<p role="status">{t('loading')}</p>}
      {source.error&&<p role="alert">{t(source.error)} <button type="button" onClick={source.reload}>{t('refresh')}</button></p>}
      {source.data?.available===false&&<p>{t('changeoverUnavailable')}</p>}
      {!source.loading&&configuration&&<ConfigurationForm key={item+':'+configuration.revision} {...{configuration,item,base,snapshot,lang,t}}
        reload={source.reload}/>}
    </>}
  </details>;
}

function ConfigurationForm({configuration,item,base,snapshot,lang,t,reload}:Pick<FeatureProps,'snapshot'|'lang'|'t'> &
  {configuration:Configuration;item:string;base:string;reload:()=>void}) {
  const [run,setRun]=useState(configuration.plan?'':configuration.runs[0]?.id??'');
  const zone=String(snapshot.factory?.timezone||'UTC');
  const lineName=(id:string)=>localName((snapshot.tables.production_lines??[]).find(candidate=>candidate.id===id),lang);
  if(!configuration.plan&&!configuration.runs.length) return <p>{t('changeoverConfigurationUnverified')}</p>;
  return <>
    <Field label={t('changeoverConfigurationTarget')}><select value={run} onChange={event=>setRun(event.target.value)}>
      {configuration.plan&&<option value="">{t('changeoverApprovedPlan')} · {lineName(configuration.plan.line)}</option>}
      {configuration.runs.map(entry=><option key={entry.id} value={entry.id}>
        {lineName(entry.line)} · {formatTime(entry.started,lang,zone)}
      </option>)}
    </select></Field>
    <ConfigurationApproval key={run} {...{configuration,item,base,lang,t,reload,run}}/>
    {configuration.history.length>0&&<details>
      <summary>{t('changeoverGovernanceHistory')}</summary>
      <ul>{configuration.history.map(entry=><li key={entry.revision}><bdi>{entry.revision}</bdi> · <bdi>{entry.equipment_revision}</bdi> · {' '}
        {formatTime(entry.marked_at,lang,zone)} · {entry.reason}</li>)}</ul>
    </details>}
  </>;
}

function ConfigurationApproval({configuration,item,base,lang,t,reload,run}:Pick<FeatureProps,'lang'|'t'> &
  {configuration:Configuration;item:string;base:string;reload:()=>void;run:string}) {
  const actual=configuration.runs.find(candidate=>candidate.id===run);
  const line=actual?.line??configuration.plan?.line;
  const last=configuration.history.find(entry=>actual?entry.run_id===actual.id:
    entry.run_id===null&&entry.plan_revision===configuration.plan?.revision);
  const recipes=configuration.recipes.filter(recipe=>!actual||Date.parse(recipe.created_at)<=Date.parse(actual.started));
  const pinned=recipes.find(candidate=>candidate.id===configuration.pinnedRecipeId);
  const [equipment,setEquipment]=useState(last?.equipment_revision??'');
  const [epoch,setEpoch]=useState(last?.epoch??'');
  const [recipe,setRecipe]=useState(pinned?.id??recipes.find(candidate=>candidate.id===last?.recipe_id)?.id??'');
  const [reason,setReason]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [saved,setSaved]=useState('');
  const pending=useRef<{payload:string;key:string}|null>(null);
  const flight=useRef(false);
  const hint=useId();
  const valid=Boolean(line&&recipes.some(candidate=>candidate.id===recipe)&&equipment.trim()&&epoch.trim()&&reason.trim().length>=3);
  const provenance=(value:string,verified?:string)=>t(!value.trim()?'changeoverSetupMissing':
    value===verified?'changeoverSetupVerified':'changeoverSetupEntered');

  async function submit() {
    if(flight.current||!valid||saved) return;
    flight.current=true;
    setBusy(true);
    setError('');
    const body={item,line,run:actual?.id??null,planRevision:actual?0:configuration.plan?.revision,
      expected:configuration.revision,recipe,equipmentRevision:equipment,epoch,reason};
    const payload=JSON.stringify(body);
    if(pending.current?.payload!==payload) pending.current={payload,key:crypto.randomUUID()};
    try {
      const response=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...body,request:pending.current.key})});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error||'dataWarning');
      setSaved(result.revision);
    } catch(cause) {
      setError(cause instanceof Error?cause.message:'dataWarning');
    } finally {
      setBusy(false);
      flight.current=false;
    }
  }

  if(!recipes.length) return <p className="changeover-empty">{t('changeoverNoRecipeForScope')}</p>;
  return <form className="recording-form lean-changeover-settings changeover-approval" onSubmit={event=>{event.preventDefault();void submit();}}>
        <fieldset className="form-grid" disabled={busy||Boolean(saved)}>
          {pinned?<div className="field"><span>{t('changeoverVerifiedRecipeRevision')}</span>
            <strong data-changeover-pinned-recipe><bdi>{pinned.version.toLocaleString(lang)}</bdi> · {t('changeoverRecipePinned')}</strong>
          </div>:<div><Field label={t('changeoverVerifiedRecipeRevision')}><select required value={recipe}
            aria-describedby={hint+'-recipe'} onChange={event=>setRecipe(event.target.value)}>
              <option value="">{t('changeoverChooseRecipe')}</option>
              {recipes.map(entry=><option key={entry.id} value={entry.id}>{entry.version.toLocaleString(lang)}</option>)}
            </select></Field><small id={hint+'-recipe'}>{provenance(recipe,last?.recipe_id)}</small></div>}
          <div><Field label={t('changeoverEquipmentRevision')}><input required maxLength={200} value={equipment}
            aria-describedby={hint+'-tooling'} placeholder={t('changeoverToolingExample')} onChange={event=>setEquipment(event.target.value)}/>
          </Field><small id={hint+'-tooling'}>{provenance(equipment,last?.equipment_revision)}</small></div>
          <div><Field label={t('changeoverConfigurationEpoch')}><input required maxLength={200} value={epoch}
            aria-describedby={hint+'-process'} placeholder={t('changeoverProcessExample')} onChange={event=>setEpoch(event.target.value)}/>
          </Field><small id={hint+'-process'}>{provenance(epoch,last?.epoch)}</small></div>
          <Field label={t('changeoverApprovalNote')}><input required minLength={3} maxLength={2000} value={reason}
            placeholder={t('changeoverApprovalExample')} onChange={event=>setReason(event.target.value)}/></Field>
        </fieldset>
        <button className="primary" type="submit" disabled={!valid||busy||Boolean(saved)}>{t(busy?'loading':'changeoverApproveSetup')}</button>
        {saved&&<p role="status">{t('changeoverConfigurationSaved')} <bdi>{saved}</bdi> <button type="button" onClick={reload}>{t('refresh')}</button></p>}
        {error&&<p role="alert">{t(error)}{' '}<button type="button" onClick={reload}>{t('refresh')}</button></p>}
      </form>;
}
