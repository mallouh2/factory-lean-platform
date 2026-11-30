import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Field, localName, formatTime } from '@/components/ui';
import { useHistoryData } from '@/hooks/useHistoryData';
import HistoryQueryState from '@/components/HistoryQueryState';
import ChangeoverStandards from './ChangeoverStandards';
import type { FeatureProps } from './types';
import type { LeanRow } from './LeanAnalysis';
const libraryTabs = ['standards', 'causes', 'templates', 'review'] as const;
type LibraryTab = typeof libraryTabs[number];

export default function LeanLibraries({onBack,...props}:FeatureProps & {onBack:()=>void}){
 const {snapshot:s,t,lang,can,command}=props,factory=String(s.factory?.id||'');
 const [tab,setTab]=useState<LibraryTab>('standards'),[page,setPage]=useState(1),[revision,setRevision]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const tabsId = useId();
 const [cause,setCause]=useState<LeanRow>({id:crypto.randomUUID(),name:'',name_ar:''});
 const [standard,setStandard]=useState<LeanRow>({id:crypto.randomUUID(),line_id:'',product_id:'',running_percent:'',startup_kg:'',expected_revision:0});
 const [template,setTemplate]=useState<LeanRow>({id:crypto.randomUUID(),cause_id:'',title:'',name_ar:'',description:'',action_type:'PROCESS',due_days:'7',archived:false,expected_revision:0});
 const request=useRef(crypto.randomUUID());
 const data=useHistoryData<LeanRow>('/api/lean?'+new URLSearchParams({factory,mode:'library',page:String(page)}),String(s.fetchedAt)+':'+revision);
 const pending=useHistoryData<{rows:LeanRow[];total:number}>(can('lean','edit')?'/api/lean?'+new URLSearchParams({factory,mode:'pending',page:String(page)}):null,String(s.fetchedAt)+':'+revision);
 const name=(table:string,id:string)=>localName(s.tables[table]?.find(x=>x.id===id),lang)||t('notAvailable');
 async function save(op:string,payload:LeanRow){setBusy(true);setError('');try{await command('lean_command',{factory,request_id:request.current,operation:op,payload});request.current=crypto.randomUUID();setRevision(x=>x+1);return true;}catch(e){setError(e instanceof Error?e.message:'error');return false;}finally{setBusy(false);}}
 const q=(v:unknown)=>v==null?'—':Number(v).toLocaleString(lang,{maximumFractionDigits:2});
 function selectTab(next: LibraryTab) {
  setTab(next); setPage(1); request.current = crypto.randomUUID();
 }
 function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
  const current = libraryTabs.indexOf(tab);
  const direction = lang === 'ar' ? -1 : 1;
  const offsets: Record<string, number> = { ArrowRight: direction, ArrowLeft: -direction };
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? libraryTabs.length - 1
   : (current + (offsets[event.key] ?? 0) + libraryTabs.length) % libraryTabs.length;
  if (event.key !== 'Home' && event.key !== 'End' && !offsets[event.key]) return;
  event.preventDefault();
  selectTab(libraryTabs[index]);
  event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
 }
 return <section className="lean-page" dir={lang==='ar'?'rtl':'ltr'}><header className="lean-header"><div><button onClick={onBack}>← {t('lean')}</button><h2>{t('leanLibraries')}</h2></div></header>
  <div className="lean-controls lean-library-tabs" role="tablist" aria-label={t('leanLibraries')} onKeyDown={navigateTabs}>
   {libraryTabs.map(key => <button key={key} type="button" role="tab" id={tabsId+'-tab-'+key}
    aria-controls={tabsId+'-panel-'+key} aria-selected={tab===key} tabIndex={tab===key?0:-1}
    onClick={()=>selectTab(key)}>{t('leanTab_'+key)}</button>)}
  </div>
  {libraryTabs.filter(key=>key!==tab).map(key=><div key={key} role="tabpanel" id={tabsId+'-panel-'+key}
   aria-labelledby={tabsId+'-tab-'+key} hidden />)}
  <div role="tabpanel" id={tabsId+'-panel-'+tab} aria-labelledby={tabsId+'-tab-'+tab} tabIndex={0}>
  <HistoryQueryState {...data} t={t}/>{error&&<p role="alert">{t(error)}</p>}
  {tab==='standards'&&<><p>{t('leanStandardsHelp')}</p>{can('lean_standards','edit')&&<form className="recording-form" onSubmit={async e=>{e.preventDefault();if(await save('standard',{...standard,running_percent:standard.running_percent===''?null:Number(standard.running_percent),startup_kg:standard.startup_kg===''?null:Number(standard.startup_kg)}))setStandard({id:crypto.randomUUID(),line_id:'',product_id:'',running_percent:'',startup_kg:'',expected_revision:0});}}><div className="form-grid">
   <Field label={t('line')}><select required value={standard.line_id} onChange={e=>setStandard({...standard,line_id:e.target.value})}><option value="">{t('choose')}</option>{(s.tables.production_lines||[]).filter(x=>!x.archived).map(x=><option key={String(x.id)} value={String(x.id)}>{localName(x,lang)}</option>)}</select></Field><Field label={t('product')}><select required value={standard.product_id} onChange={e=>setStandard({...standard,product_id:e.target.value})}><option value="">{t('choose')}</option>{(s.tables.products||[]).filter(x=>!x.archived).map(x=><option key={String(x.id)} value={String(x.id)}>{localName(x,lang)}</option>)}</select></Field>
   <Field label={t('leanRunningStandard')}><input type="number" min="0" step="any" value={standard.running_percent} onChange={e=>setStandard({...standard,running_percent:e.target.value})}/></Field><Field label={t('leanStartupStandard')}><input type="number" min="0" step="any" value={standard.startup_kg} onChange={e=>setStandard({...standard,startup_kg:e.target.value})}/></Field></div><button className="primary" disabled={busy}>{t('leanApproveStandard')}</button></form>}
   <div className="table-wrap"><table><caption>{t('leanApprovedStandards')}</caption><thead><tr><th>{t('line')}</th><th>{t('product')}</th><th>{t('leanRunningStandard')}</th><th>{t('leanStartupStandard')}</th><th>{t('action')}</th></tr></thead><tbody>{data.data?.standards?.map((x:LeanRow)=><tr key={x.id}><td>{name('production_lines',x.line_id)}</td><td>{name('products',x.product_id)}</td><td>{q(x.running_percent)}%</td><td>{q(x.startup_kg)} kg</td><td>{can('lean_standards','edit')&&<button onClick={()=>{setStandard({id:x.id,line_id:x.line_id,product_id:x.product_id,running_percent:x.running_percent??'',startup_kg:x.startup_kg??'',expected_revision:x.revision});request.current=crypto.randomUUID();}}>{t('edit')}</button>}</td></tr>)}</tbody></table></div>
   <h3>{t('leanObservedStartup')}</h3><p>{t('leanObservedHelp')}</p>{data.data?.observed_startup?.map((x:LeanRow)=>{const approved=data.data?.standards?.find((v:LeanRow)=>v.line_id===x.line_id&&v.product_id===x.product_id);return <article className="lean-action" key={x.line_id+x.product_id+x.observed_month}><strong>{name('production_lines',x.line_id)} · {name('products',x.product_id)} · {String(x.observed_month).slice(0,7)}</strong><p>{t('leanObservedStartup')}: {q(x.observed_kg)} kg · {q(x.startups)} {t('leanStartups')} · {t('leanStartupStandard')}: {q(approved?.startup_kg)} kg</p>{can('lean_standards','edit')&&<button onClick={()=>{setStandard({id:approved?.id||crypto.randomUUID(),line_id:x.line_id,product_id:x.product_id,running_percent:approved?.running_percent??'',startup_kg:x.observed_kg,proposal_month:String(x.observed_month).slice(0,10),expected_revision:approved?.revision||0});request.current=crypto.randomUUID();}}>{t('leanReviewObservedProposal')}</button>}</article>;})}
   {can('lean','view')&&<ChangeoverStandards key={factory} snapshot={s} t={t} lang={lang} can={can}/>}
  </>}
  {tab==='causes'&&<><p>{t('leanCauseHelp')}</p>{can('lean','edit')&&<form className="form-grid" onSubmit={async e=>{e.preventDefault();if(await save('cause',cause))setCause({id:crypto.randomUUID(),name:'',name_ar:''});}}><Field label={t('name')}><input required minLength={1} maxLength={120} value={cause.name} onChange={e=>setCause({...cause,name:e.target.value})}/></Field><Field label={t('name_ar')}><input maxLength={120} dir="rtl" value={cause.name_ar} onChange={e=>setCause({...cause,name_ar:e.target.value})}/></Field><button className="primary" disabled={busy}>{t('save')}</button></form>}
   {data.data?.causes?.map((x:LeanRow)=><article className="lean-library-row" key={x.id}><span dir="auto">{lang==='ar'?x.name_ar||x.name:x.name}</span>{can('lean','edit')&&<button onClick={()=>{setCause({id:x.id,name:x.name,name_ar:x.name_ar||'',parent_id:x.parent_id});request.current=crypto.randomUUID();}}>{t('edit')}</button>}</article>)}
  </>}
  {tab==='templates'&&<><p>{t('leanSuggestionsHelp')}</p>{can('lean','edit')&&<form className="recording-form" onSubmit={async e=>{e.preventDefault();if(await save('template',{...template,cause_id:template.cause_id||null,due_days:template.due_days===''?null:Number(template.due_days)}))setTemplate({id:crypto.randomUUID(),cause_id:'',title:'',name_ar:'',description:'',action_type:'PROCESS',due_days:'7',archived:false,expected_revision:0});}}><div className="form-grid"><Field label={t('leanApprovedCause')}><select value={template.cause_id} onChange={e=>setTemplate({...template,cause_id:e.target.value})}><option value="">{t('all')}</option>{data.data?.causes?.map((x:LeanRow)=><option key={x.id} value={x.id}>{lang==='ar'?x.name_ar||x.name:x.name}</option>)}</select></Field><Field label={t('title')}><input required minLength={3} maxLength={200} value={template.title} onChange={e=>setTemplate({...template,title:e.target.value})}/></Field><Field label={t('name_ar')}><input value={template.name_ar} onChange={e=>setTemplate({...template,name_ar:e.target.value})}/></Field><Field label={t('description')}><textarea maxLength={2000} value={template.description} onChange={e=>setTemplate({...template,description:e.target.value})}/></Field><Field label={t('leanActionType')}><select value={template.action_type} onChange={e=>setTemplate({...template,action_type:e.target.value})}>{['MAINTENANCE','PROCESS','QUALITY','MATERIAL','TRAINING','SETUP','OTHER'].map(k=><option key={k} value={k}>{t('leanActionType_'+k)}</option>)}</select></Field><Field label={t('leanDueDays')}><input type="number" min="1" max="3650" value={template.due_days} onChange={e=>setTemplate({...template,due_days:e.target.value})}/></Field><label><input type="checkbox" checked={template.archived} onChange={e=>setTemplate({...template,archived:e.target.checked})}/>{t('archived')}</label></div><button className="primary" disabled={busy}>{t('save')}</button></form>}
   {data.data?.templates?.map((x:LeanRow)=><article className="lean-library-row" key={x.id}><span>{lang==='ar'?x.name_ar||x.title:x.title} · {t('leanActionType_'+x.action_type)} · {q(x.due_days)} {t('planningDays')}{x.archived?' · '+t('archived'):''}</span>{can('lean','edit')&&<button onClick={()=>{setTemplate({id:x.id,cause_id:x.cause_id||'',title:x.title,name_ar:x.name_ar||'',description:x.description,action_type:x.action_type,due_days:x.due_days??'',archived:x.archived,expected_revision:x.revision});request.current=crypto.randomUUID();}}>{t('edit')}</button>}</article>)}
  </>}
  {tab==='review'&&<><HistoryQueryState {...pending} t={t}/><p>{t('leanEngineerReviewHelp')}</p>{pending.data?.rows.map(x=><ScrapApproval key={x.id} {...props} event={x} causes={data.data?.causes||[]} onSave={async payload=>{await save('scrap_review',payload);}}/>)}{!pending.data?.rows.length&&<p>{t('noResults')}</p>}</>}
  <nav className="history-pagination"><button disabled={page<=1||busy} onClick={()=>setPage(p=>p-1)}>{t('previous')}</button><span>{page}</span><button disabled={busy||![data.data?.causes,data.data?.templates,data.data?.standards,data.data?.observed_startup,pending.data?.rows].some(x=>x?.length===100)} onClick={()=>setPage(p=>p+1)}>{t('next')}</button></nav>
  </div>
 </section>;
}
function ScrapApproval({event:e,causes,onSave,...props}:FeatureProps & {event:LeanRow;causes:LeanRow[];onSave:(payload:LeanRow)=>Promise<void>}){
 const {t,lang,snapshot:s}=props,[cause,setCause]=useState(e.preliminary_cause_id||''),[note,setNote]=useState(''),[busy,setBusy]=useState(false);
 return <article className="lean-action"><strong>{formatTime(e.occurred_at,lang,String(s.factory?.timezone||'UTC'))} · {e.effective_scrap_kg} kg</strong><p>{t('leanOriginalObservation')}: {e.observation}</p><p>{t('leanResponse')}: {e.response}</p><form className="form-grid" onSubmit={async event=>{event.preventDefault();setBusy(true);try{await onSave({id:e.id,approved_cause_id:cause,note,expected_revision:e.revision});}finally{setBusy(false);}}}><Field label={t('leanApprovedCause')}><select required value={cause} onChange={e=>setCause(e.target.value)}><option value="">{t('choose')}</option>{causes.map(x=><option key={x.id} value={x.id}>{lang==='ar'?x.name_ar||x.name:x.name}</option>)}</select></Field><Field label={t('leanEngineerNote')}><textarea maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/></Field><button className="primary" disabled={busy}>{t('approve')}</button></form></article>;
}
