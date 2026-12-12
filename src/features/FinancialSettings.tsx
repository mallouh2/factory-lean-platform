import {useEffect, useRef, useState} from 'react';
import {Field} from '@/components/ui';
import {financialAmount,financialPeriodStart} from '@/utils/financial-inputs.mjs';
import {FinanceCashFlow,type Liquidity} from './FinanceCashFlow';
import type {FeatureProps} from './types';
import './financial-settings.css';

type Amount=string|null;
const cashKeys=['cash','reserve','budget','ceiling'] as const;
const flowKeys=['inflows','supplier','operating'] as const;
type Period=Record<typeof flowKeys[number],Amount>&{start:string};
type Cost={kind:'material'|'product'|'wip';item:string;unit:string;value:string;basis:'estimated'|'actual';effective:string;source:string};
type Inputs=Record<typeof cashKeys[number],Amount>&{currency:string;effective:string;end:string;cadence:'weekly'|'monthly';
  transitionDays:number;ownedBalances:boolean;periods:Period[];obligations:{date:string;amount:string;label:string}[];costs:Cost[]};
type Revision={revision:number;input:Inputs;effective_date:string;period_end:string};
type Item={kind:'material'|'product';id:string;code:string;name:string;name_ar?:string;unit:string};
type Workspace={installed:boolean;canEdit:boolean;today:string;head:Revision|null;active:Revision|null;items:Item[];
  liquidity?:Liquidity;
  valuation?:{classification:'unknown'|'authorized-estimate';known:string|null;currency?:string;missing:string[];
    omitted?:{missingCost:number;unknownQuantity:number}}};

const empty=(today:string):Inputs=>({currency:'',cash:null,reserve:null,budget:null,ceiling:null,effective:today,end:'',
  cadence:'weekly',transitionDays:7,ownedBalances:false,periods:[],obligations:[],costs:[]});
const newCost=(effective:string):Cost=>({kind:'material',item:'',unit:'',value:'',basis:'estimated',effective,source:''});
const replace=<T,>(rows:T[],index:number,next:T)=>rows.map((row,i)=>i===index?next:row);
const remove=<T,>(rows:T[],index:number)=>rows.filter((_,i)=>i!==index);

export default function FinancialSettings({snapshot,lang,t,can}:FeatureProps){
  const factory=String(snapshot.factory?.id??'');
  const url='/api/finance/settings?'+new URLSearchParams({factory});
  const [workspace,setWorkspace]=useState<Workspace|null>(null);
  const [draft,setDraft]=useState<Inputs|null>(null);
  const [search,setSearch]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [loading,setLoading]=useState(true);
  const request=useRef<{signature:string;id:string}|null>(null);
  const effectiveInput=useRef<HTMLInputElement>(null);

  async function load(signal?:AbortSignal){
    setLoading(true);
    try{
      const response=await fetch(url,{cache:'no-store',signal});
      const body=await response.json();
      if(!response.ok) throw new Error(body.error);
      setWorkspace(body);
      setDraft(body.installed?body.head?.input??empty(body.today):null);
      return true;
    }catch(error){
      if(!signal?.aborted) setNotice(error instanceof Error&&error.message==='permissionError'?'permissionError':'financeLoadFailed');
      return false;
    }finally{if(!signal?.aborted)setLoading(false);}
  }

  useEffect(()=>{const controller=new AbortController(); void load(controller.signal); return()=>controller.abort();},[factory]);

  const change=(fields:Partial<Inputs>)=>setDraft(prev=>prev&&({...prev,...fields}));
  const enabled=Boolean(workspace?.installed&&workspace.canEdit&&can('finance','edit'));
  const candidateStart=draft?financialPeriodStart(draft.effective,draft.cadence,draft.periods.length):'';
  const changeDates=(fields:Partial<Inputs>)=>{
    if(!draft) return;
    if((draft.periods.length||draft.obligations.length)&&!window.confirm(t('financeReperiodConfirm'))) return;
    change({...fields,periods:[],obligations:[]});
  };

  async function save(event:React.FormEvent){
    event.preventDefault();
    if(!draft||!workspace||busy||!enabled) return;
    setBusy(true);setNotice('');
    const intent={factory,expected:workspace.head?.revision??0,settings:draft};
    const signature=JSON.stringify(intent);
    if(request.current?.signature!==signature) request.current={signature,id:crypto.randomUUID()};
    try{
      const response=await fetch('/api/finance/settings',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...intent,request:request.current.id})});
      const body=await response.json();
      if(!response.ok){setNotice(String(body.error??'financeSaveFailed'));return;}
      request.current=null;
      if(await load()) setNotice('financeSaved');
    }catch{setNotice('financeSaveFailed');}
    finally{setBusy(false);}
  }

  const amount=(label:string,value:Amount,set:(next:Amount)=>void,required=false)=>
    <Field key={label} label={t(label)}><input dir="ltr" inputMode="decimal" pattern={financialAmount.source}
      placeholder={required?undefined:t('financeUnknown')} required={required} value={value??''}
      onChange={event=>set(event.target.value===''?null:event.target.value)}/></Field>;
  const date=(label:string,value:string,onChange:(next:string)=>void,required=true)=>
    <Field label={t(label)}><input dir="ltr" lang="en" type="date" value={value} required={required}
      onChange={event=>onChange(event.target.value)}/></Field>;
  const valuation=workspace?.valuation;
  const [whole,fraction]=valuation?.known?.split('.')??[];
  const knownAmount=(whole??'').replace(/\B(?=(\d{3})+$)/g,lang==='ar'?'٬':',')+(fraction?'.'+fraction:'');
  const monetaryInputExists=draft&&([...cashKeys].some(key=>draft[key]!==null)||draft.periods.length||draft.obligations.length||draft.costs.length);
  const catalog=workspace?.items??[];
  const itemLabel=(item:Item)=>`${lang==='ar'?item.name_ar||item.name:item.name} · ${item.code} · ${t(item.unit)}`;
  const updateCost=(i:number,row:Cost)=>draft&&change({costs:replace(draft.costs,i,row)});

  return <section className="panel financial-settings" aria-labelledby="finance-heading">
    <h2 id="finance-heading" className="finance-accessible-heading">{t('finance')}</h2>
    {loading&&!draft&&<p role="status">{t('loading')}</p>}
    {workspace?.installed===false&&<p role="status" className="muted">{t('finance_uninstalled')}</p>}
    {notice&&<p role={notice==='financeSaved'?'status':'alert'} className="finance-notice">{t(notice)}</p>}
    {workspace&&draft&&<>
      {workspace.liquidity&&<FinanceCashFlow result={workspace.liquidity} t={t} lang={lang} onRefresh={enabled&&!busy?()=>effectiveInput.current?.focus():undefined}/>}
      <div className="finance-summary">
        <div><span>{t('financeStatus')}</span><strong>{t(workspace.active?'financeActive':workspace.head?'financeInactive':'financeUnconfigured')}</strong></div>
        <div><span>{t('financeValuation')}</span><strong>{valuation?.known!=null?<bdi dir="ltr">{knownAmount} {valuation.currency}</bdi>:t('financeUnknown')}</strong>
          {valuation?.known!=null&&<small>{t('financePartialEstimate')}</small>}</div>
      </div>
      {!!valuation?.missing.length&&<p className="muted finance-evidence">{valuation.missing.map(key=>t('financeGap_'+key)).join(' · ')}</p>}
      <form onSubmit={event=>void save(event)}>
        <fieldset className="finance-editor" disabled={busy||!enabled}>
          <legend className="finance-section-heading">{t('financeOpening')}</legend>
          <div className="finance-fields">
            {cashKeys.map(key=>amount('finance_'+key,draft[key],value=>change({[key]:value})))}
            <Field label={t('financeCurrency')}><input dir="ltr" autoComplete="off" pattern="[A-Z]{3}" maxLength={3} required value={draft.currency}
              readOnly={Boolean(workspace.head&&monetaryInputExists)} onChange={event=>change({currency:event.target.value.toUpperCase()})}/></Field>
            <Field label={t('financeEffective')}><input ref={effectiveInput} dir="ltr" lang="en" type="date" value={draft.effective} required
              onChange={event=>changeDates({effective:event.target.value})}/></Field>
            {date('financeEnd',draft.end,end=>change({end}))}
          </div>
          <details className="finance-section">
            <summary>{t('financeExpectations')} <bdi>{draft.periods.length}</bdi></summary>
            <p className="muted">{t('financeTimingHint')}</p>
            <Field label={t('financeCadence')}><select value={draft.cadence} onChange={event=>changeDates({cadence:event.target.value as Inputs['cadence']})}>
              <option value="weekly">{t('financeWeekly')}</option><option value="monthly">{t('financeMonthly')}</option></select></Field>
            {draft.periods.map((row,index)=><div className="finance-row" key={index}>
              <div className="finance-row-head"><strong><bdi dir="ltr">{row.start||'—'}</bdi></strong>
                {index===draft.periods.length-1&&<button type="button" onClick={()=>change({periods:remove(draft.periods,index)})}>{t('financeRemovePeriod')}</button>}</div>
              <div className="finance-fields">{flowKeys.map(key=>amount('finance_'+key,row[key],value=>change({periods:replace(draft.periods,index,{...row,[key]:value})})))}</div>
            </div>)}
            <button type="button" disabled={draft.periods.length>=12||!candidateStart||!draft.end||candidateStart>=draft.end}
              onClick={()=>change({periods:[...draft.periods,{start:candidateStart,inflows:null,supplier:null,operating:null}]})}>{t('financeAddPeriod')}</button>
            <details className="finance-section"><summary>{t('financeObligations')} <bdi>{draft.obligations.length}</bdi></summary>
              <p className="muted">{t('financeObligationHint')}</p>
              {draft.obligations.map((row,index)=>{
                const edit=(fields:Partial<typeof row>)=>change({obligations:replace(draft.obligations,index,{...row,...fields})});
                return <div className="finance-row" key={index}>
                  <div className="finance-fields">{date('financeDue',row.date,value=>edit({date:value}))}
                    <Field label={t('financeDescription')}><input required maxLength={100} value={row.label} onChange={event=>edit({label:event.target.value})}/></Field>
                    {amount('financeAmount',row.amount,value=>edit({amount:value??''}),true)}</div>
                  <button type="button" onClick={()=>change({obligations:remove(draft.obligations,index)})}>{t('financeRemoveObligation')}</button>
                </div>;
              })}
              <button type="button" disabled={draft.obligations.length>=20} onClick={()=>change({obligations:[...draft.obligations,{date:'',amount:'',label:''}]})}>{t('financeAddObligation')}</button>
            </details>
          </details>
          <details className="finance-section"><summary>{t('financeCosts')} <bdi>{draft.costs.length}</bdi></summary>
            {catalog.length>300&&<p role="status">{t('financeCatalogBound')}</p>}
            {draft.costs.length>0&&<Field label={t('financeFindItem')}><input type="search" value={search} onChange={event=>setSearch(event.target.value)}/></Field>}
            {draft.costs.map((row,index)=>{
              const edit=(fields:Partial<Cost>)=>updateCost(index,{...row,...fields});
              const options=catalog.filter(item=>item.kind===(row.kind==='wip'?'product':row.kind)&&
                (item.id===row.item||itemLabel(item).toLowerCase().includes(search.trim().toLowerCase()))).slice(0,300);
              return <div className="finance-row" key={index}>
                <div className="finance-fields">
                  <Field label={t('financeCostKind')}><select value={row.kind} onChange={event=>edit({kind:event.target.value as Cost['kind'],item:'',unit:''})}>
                    {['material','product','wip'].map(kind=><option key={kind} value={kind}>{t('financeKind_'+kind)}</option>)}</select></Field>
                  <Field label={t('financeItem')}><select value={row.item} required onChange={event=>{
                    const item=options.find(item=>item.id===event.target.value);
                    edit({item:item?.id??'',unit:item?.unit??''});
                  }}><option value="">{t('financeSelectItem')}</option>
                    {row.item&&!options.some(item=>item.id===row.item)&&<option value={row.item}>{t('financeUnavailableItem')}</option>}
                    {options.map(item=><option key={item.id} value={item.id}>{itemLabel(item)}</option>)}</select></Field>
                  {amount('financeUnitCost',row.value,value=>edit({value:value??''}),true)}
                  <Field label={t('financeBasis')}><select value={row.basis} onChange={event=>edit({basis:event.target.value as Cost['basis']})}>
                    <option value="estimated">{t('financeEstimated')}</option><option value="actual">{t('financeActualUnitCost')}</option></select></Field>
                  {date('financeCostEffective',row.effective,effective=>edit({effective}))}
                  <Field label={t('financeSource')}><input value={row.source} required maxLength={140} onChange={event=>edit({source:event.target.value})}/></Field>
                </div>
                <button type="button" onClick={()=>change({costs:remove(draft.costs,index)})}>{t('financeRemoveCost')}</button>
              </div>;
            })}
            <button type="button" disabled={draft.costs.length>=250||catalog.length===0}
              onClick={()=>change({costs:[...draft.costs,newCost(draft.effective)]})}>{t('financeAddCost')}</button>
          </details>
          <details className="finance-section"><summary>{t('financeEvidenceOptions')}</summary>
            <label className="finance-checkbox"><input type="checkbox" checked={draft.ownedBalances}
              onChange={event=>change({ownedBalances:event.target.checked})}/>{t('financeOwnership')}</label>
            <Field label={t('financeTransition')}><input dir="ltr" type="number" min={0} max={365} required value={Number.isNaN(draft.transitionDays)?'':draft.transitionDays}
              onChange={event=>change({transitionDays:event.target.valueAsNumber})}/></Field>
            {!!workspace.head&&Boolean(monetaryInputExists)&&<button type="button" onClick={()=>{
              if(window.confirm(t('financeClearConfirm'))) change({cash:null,reserve:null,budget:null,ceiling:null,periods:[],obligations:[],costs:[]});
            }}>{t('financeClearAmounts')}</button>}
          </details>
        </fieldset>
        <div className="finance-actions">
          {enabled&&<button className="primary" type="submit" disabled={busy}>{t(busy?'financeSaving':'financeSave')}</button>}
          {workspace.head&&<span className="muted">{t('financeRevision')} <bdi dir="ltr">{workspace.head.revision}</bdi></span>}
          {notice==='finance_revision'&&<button type="button" onClick={()=>void load()}>{t('financeReload')}</button>}
        </div>
      </form>
    </>}
  </section>;
}
