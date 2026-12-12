import {useEffect,useRef,useState} from 'react';
import {Field} from '@/components/ui';
import {financialAmount} from '@/utils/financial-inputs.mjs';
import './finance-advisory.css';

type Scope={kind:'purchase';factory:string;item:string;revision:string}|{kind:'planning';factory:string;item:string;line:string;start:string;finish:string};
type Outcome={lowest:string|null;reserveShortfall:string;fundingGap:string;budgetShortfall:string|null};
type Result=Partial<Outcome>&{state:string;basis?:string;reason?:string;currency?:string;today?:string;end?:string;hasBudget?:boolean;
  total?:string;incremental?:string|null;budget?:string|null;immediateAvailable?:string|null;paymentDate?:string;
  baselineReserveShortfall?:string;additionalReserveShortfall?:string;extraHeadroom?:string;
  inventory?:{state:string;ceiling:string|null;change:string|null;headroom:string|null};additionalAcquisition?:string|null;
  warehouse?:string;
  alternative?:Partial<Outcome>&{state:string;date?:string}};
type Props={scope:Scope;freshness?:unknown;t:(key:string)=>string;initialOpen?:boolean};
const endpoint='/api/finance/advisory';
const initial={total:'',date:'',inclusion:'unknown',additional:'',budgetTreatment:'unknown',alternative:''};

export default function FinancialAdvisory({initialOpen=false,...props}:Props){
  const [open,setOpen]=useState(initialOpen);
  const key=JSON.stringify(props.scope);
  return <details className="planning-support finance-advisory" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{props.t('finReview')}</summary>
    {open&&<AdvisoryCheck key={key} {...props}/>}
  </details>;
}

function AdvisoryCheck({scope,freshness,t}:Props){
  const [draft,setDraft]=useState(initial);
  const [report,setReport]=useState<{value:Result;freshness:unknown}|null>(null);
  const [loaded,setLoaded]=useState<Result|null>(null);
  const [busy,setBusy]=useState(true);
  const pending=useRef<AbortController|null>(null);
  const previousBasis=useRef<string|undefined>(undefined);
  const rendered=report?.freshness===freshness?report?.value:null;
  const url=endpoint+'?'+new URLSearchParams(scope);

  function load(){
    pending.current?.abort();
    const controller=new AbortController(); pending.current=controller;
    setBusy(true);setReport(null);setLoaded(null);
    void fetch(url,{cache:'no-store',signal:controller.signal}).then(async response=>{
      const value=await response.json();
      if(!controller.signal.aborted){
        if(value.basis&&previousBasis.current&&previousBasis.current!==value.basis)
          setDraft(prev=>({...prev,inclusion:'unknown',additional:'',budgetTreatment:'unknown'}));
        if(value.basis) previousBasis.current=value.basis;
        setLoaded(value);
        if(value.state!=='ready') setReport({value,freshness});
      }
    }).catch(()=>{if(!controller.signal.aborted)setReport({value:{state:'unavailable'},freshness});})
      .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
  }
  useEffect(()=>{load();return()=>pending.current?.abort();},[url,freshness]);

  async function compare(){
    if(!loaded?.basis||busy) return;
    pending.current?.abort();
    const controller=new AbortController(); pending.current=controller;
    setBusy(true);setReport(null);
    try{
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',signal:controller.signal,
        body:JSON.stringify({scope,scenario:{...draft,basis:loaded.basis}})});
      const value=await response.json();
      if(!controller.signal.aborted){
        if(!response.ok) setLoaded(null);
        setReport({value,freshness});
      }
    }catch{
      if(!controller.signal.aborted){setLoaded(null);setReport({value:{state:'unavailable'},freshness});}
    }finally{if(!controller.signal.aborted)setBusy(false);}
  }

  const update=(key:keyof typeof initial,value:string)=>{setDraft(previous=>({...previous,[key]:value}));setReport(null);};
  const missing=(reason:string)=>t(`finReason_${reason}`);
  const label=(state:string)=>t(`finState_${state}`);
  const show=(amount?:string|null,currency=rendered?.currency)=>{
    const [whole,fraction]=amount?.split('.')??[];
    const display=whole?.replace(/\B(?=(\d{3})+$)/g,',')??'—';
    return <bdi dir="ltr">{display}{fraction?'.'+fraction:''}{amount!=null&&currency?' '+currency:''}</bdi>;
  };
  const field=(key:string,value?:string|null)=><div key={key}><dt>{t(key)}</dt><dd>{show(value)}</dd></div>;
  const dateField=(labelKey:string,key:'date'|'alternative')=><Field label={t(labelKey)}><input type="date" dir="ltr" lang="en"
    value={draft[key]} onChange={event=>update(key,event.target.value)}/></Field>;
  const amountField=(labelKey:string,key:'total'|'additional')=><Field label={t(labelKey)}><input type="text" inputMode="decimal"
    dir="ltr" maxLength={31} pattern={financialAmount.source} value={draft[key]} onChange={event=>update(key,event.target.value)}/></Field>;
  const purchasing=scope.kind==='purchase';
  const tone=rendered?.state==='shortfall'?'danger':rendered?.state==='within-cash-and-budget'?'fit':'caution';

  return <section className="finance-advisory-body" aria-label={t('finReview')}>
    {busy&&<p role="status">{t('finChecking')}</p>}
    {purchasing&&loaded?.state==='ready'&&<>
      {loaded.currency?<p className="muted">{t('finQuoteHint')} <bdi dir="ltr">{loaded.currency}</bdi></p>:<p>{missing('finance')}</p>}
      {loaded.currency&&<fieldset disabled={busy} className="finance-advisory-inputs">
        {amountField('finQuote','total')}
        {dateField('finPaymentDate','date')}
        <Field label={t('finInclusion')}><select value={draft.inclusion} onChange={event=>update('inclusion',event.target.value)}>
          <option value="unknown">{t('financeUnknown')}</option><option value="additional">{t('finAdditional')}</option>
          <option value="included">{t('finIncluded')}</option><option value="partial">{t('finPartial')}</option>
        </select></Field>
        {draft.inclusion==='partial'&&amountField('finIncremental','additional')}
        {loaded.hasBudget&&<Field label={t('finBudgetTreatment')}><select value={draft.budgetTreatment} onChange={event=>update('budgetTreatment',event.target.value)}>
          <option value="unknown">{t('financeUnknown')}</option><option value="additional">{t('finChargeBudget')}</option>
          <option value="included">{t('finBudgetIncluded')}</option>
        </select></Field>}
        {draft.inclusion==='additional'&&<details className="finance-advisory-option"><summary>{t('finAlternative')}</summary>{dateField('finLaterDate','alternative')}</details>}
      </fieldset>}
      {loaded.currency&&<button type="button" disabled={busy} onClick={()=>void compare()}>{t('finCheck')}</button>}
    </>}
    {rendered&&<div className="finance-advisory-result" data-tone={tone} aria-live="polite">
      <strong>{label(rendered.state)}</strong>
      {rendered.reason&&<p>{missing(rendered.reason)}</p>}
      {rendered.total!==undefined&&<dl className="finance-advisory-facts">
        {field('finAmount',rendered.total)}
        {field('finAvailable',rendered.immediateAvailable)}{field('finance_budget',rendered.budget)}
        {rendered.state==='shortfall'&&field('finExtraHeadroom',rendered.extraHeadroom)}
      </dl>}
      {rendered.baselineReserveShortfall&&rendered.baselineReserveShortfall!=='0'&&<p>{t('finBaselineShortfall')} {show(rendered.baselineReserveShortfall)}</p>}
      {rendered.state==='shortfall'&&<p>{t('finReviewTerms')}</p>}
      {rendered.budget===null&&rendered.total!==undefined&&<p>{t('cashFlowBudgetMissing')}</p>}
      {rendered.inventory&&(rendered.inventory.change!==null?<dl className="finance-advisory-facts">
        {field('finCapitalChange',rendered.inventory.change)}{field('finCapitalHeadroom',rendered.inventory.headroom)}
      </dl>:<p>{t(rendered.inventory.ceiling===null?'finCapitalUnconfigured':'finCapitalIncomplete')}</p>)}
      {rendered.additionalAcquisition!=null&&<p>{t('finAdditionalAcquisition')} {show(rendered.additionalAcquisition)}</p>}
      {!purchasing&&rendered.state==='incomplete'&&<p>{t('finOwnedMaterialRule')}</p>}
      {rendered.warehouse==='separate'&&<p>{t('finWarehouseSeparate')}</p>}
      {rendered.paymentDate&&<details className="finance-advisory-limits">
        <summary>{t('finConstraintDetails')}</summary>
        <dl className="finance-advisory-facts">
          {field('finIncremental',rendered.incremental)}{field('finProjectedLowest',rendered.lowest)}
          {field('finReserveGap',rendered.reserveShortfall)}{field('finBudgetGap',rendered.budgetShortfall)}{field('finFunding',rendered.fundingGap)}
        </dl>
        <p>{t('finPaymentOn')} <bdi dir="ltr">{rendered.paymentDate}</bdi> · {t('finThrough')} <bdi dir="ltr">{rendered.end}</bdi></p>
      </details>}
      {rendered.alternative&&<p>{t('finConditional')}{rendered.alternative.state==='conditional'?<>
        {' · '}<bdi dir="ltr">{rendered.alternative.date}</bdi>{' · '}{t('finReserveGap')} {show(rendered.alternative.reserveShortfall)}
      </>:' · '+t('finReason_payment-date')}</p>}
    </div>}
    {(!purchasing||!loaded?.basis)&&<button type="button" disabled={busy} onClick={load}>{t('finReload')}</button>}
  </section>;
}
