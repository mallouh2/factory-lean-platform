'use client';

import {useEffect,useId,useState} from 'react';
import type {FeatureProps} from './types';
import DemandHistoryChart,{type DemandWeek as Week} from './DemandHistoryChart';

type State='collecting'|'insufficient'|'pending'|'stale'|'incomplete'|'available';
type ProductStatus={id:string;state:State;has_gaps:boolean};
type Flag='partial'|'missing'|'censored'|'unresolved'|'exceptional'|'interrupted';
type RevisionWeek={start:string;confirmed:string;increased:string;decreased:string;cancelled:string};
type Result={version:string;unit:string;zone:string;evidence:'native'|'imported'|'combined'|null;
  period:{from:string|null;to:string|null};coverage:{verified:number;closed:number};buckets:Week[];
  months:{date:string;end:string;quantity:string|null;state:string;source:string}[];undated:number;unitMismatch:number;
  metrics:Record<string,number|string|null>;
  basis?:'registered_then_confirmed';sourceState?:string|null;unwitnessed?:number;
  delivery?:{dated:[string,string][];undated:string;undatedCount:number;unresolved:number};
  revisions?:{net:[string,string][];events:RevisionWeek[];unresolved:number};
  imports?:{unresolved:number|null;registrations:{coverage:{verified:number;closed:number};metrics:Result['metrics'];
    buckets:Week[];months:Result['months']}|null};
};
type Detail={id:string;state:State;unit:string;zone:string;analysis:Result|{reason:string}|null;
  evidence_changed_at:string|null;last_successful_at:string|null;captured_at:string|null;source_digest:string|null};
type Props=Pick<FeatureProps,'t'|'lang'>&{factory:string;initialProduct:string;
  products:{id:string;code:string;unit:string;label?:string}[]};
const weekPage=12;
const statusFilters=['all','insufficient','incomplete','pending','available'] as const;
const flagOrder:Flag[]=['interrupted','censored','unresolved','missing','partial','exceptional'];
const bdi=(value:string|number)=><bdi dir="ltr">{value}</bdi>;

function chartMark(week:Week){
  if(week.observed==='0'&&week.verified)return 'zero';
  if(week.observed!==null&&week.verified)return 'observed';
  return flagOrder.find(flag=>week.flags.includes(flag))??'missing';
}

export default function DemandAnalysis({factory,initialProduct,products,t,lang}:Props){
  const heading=useId();
  const [filter,setFilter]=useState<typeof statusFilters[number]>('all');
  const [product,setProduct]=useState(initialProduct);
  const [statuses,setStatuses]=useState<Record<string,ProductStatus>>({});
  const [details,setDetails]=useState<Detail|null>(null);
  const [page,setPage]=useState(0);
  const [deliveryPage,setDeliveryPage]=useState(0);
  const [revisionPage,setRevisionPage]=useState(0);
  const [error,setError]=useState(false),[retry,setRetry]=useState(0);
  const api=`/api/demand-history?factory=${factory}&descriptive=1`;
  useEffect(()=>{
    const controller=new AbortController();
    const get=async(url:string)=>{
      const response=await fetch(url,{cache:'no-store',signal:controller.signal});
      if(!response.ok)throw Error('Demand analysis request failed');
      return response.json();
    };
    let running=false;
    const refresh=async()=>{
      if(running)return;
      running=true;
      try{
        const [list,detail]=await Promise.all([get(api),product?get(`${api}&product=${product}`):null]);
        if(controller.signal.aborted)return;
        setStatuses(Object.fromEntries(list.products.map((item:ProductStatus)=>[item.id,item])));
        setDetails(detail);
        setError(false);
      }catch{
        if(!controller.signal.aborted){setDetails(null);setError(true);}
      }finally{running=false;}
    };
    void refresh();
    const timer=window.setInterval(()=>void refresh(),8000);
    return ()=>{controller.abort();window.clearInterval(timer);};
  },[api,product,retry]);

  const number=new Intl.NumberFormat(lang,{numberingSystem:'latn',maximumFractionDigits:3});
  const smallNumber=new Intl.NumberFormat(lang,{numberingSystem:'latn',maximumSignificantDigits:3});
  const amount=(raw:number|string|null|undefined)=>{
    const value=Number(raw);
    if(raw==null||!Number.isFinite(value))return '—';
    return (value!==0&&Math.abs(value)<0.001?smallNumber:number).format(value);
  };
  const selected=details?.id===product?details:null;
  const result=selected?.analysis&&'buckets' in selected.analysis?selected.analysis:null;
  const recordedBasis=result?.basis==='registered_then_confirmed';
  const sourceReview=recordedBasis&&result.sourceState!=='native_only'&&result.sourceState!=='all_recorded';
  const markLabel=(mark:string)=>t(recordedBasis&&mark==='zero'?'demandRecordedZero':
    recordedBasis&&mark==='observed'?'demandEligibleObserved':`demandMark_${mark}`);
  const deliveryDates=result?.delivery?.dated??[];
  const deliveryOffset=Math.min(deliveryPage,Math.max(0,Math.ceil(deliveryDates.length/weekPage)-1));
  const revised=result?.revisions;
  const net=new Map(revised?.net);
  const events=new Map(revised?.events.map(week=>[week.start,week]));
  const revisionWeeks=[...new Set([...net.keys(),...events.keys()])].sort().reverse();
  const revisionOffset=Math.min(revisionPage,Math.max(0,Math.ceil(revisionWeeks.length/weekPage)-1));
  const imported=result?.imports;
  const reason=selected?.analysis&&'reason' in selected.analysis?selected.analysis.reason:null;
  const matches=(status:ProductStatus|undefined)=>filter==='all'||filter===status?.state||filter==='pending'&&status?.state==='stale'||
    filter==='insufficient'&&status?.state==='collecting'||filter==='incomplete'&&status?.has_gaps;
  const candidates=products.filter(item=>matches(statuses[item.id]));
  const selectedProduct=products.find(item=>item.id===product);
  const count=result?.buckets.length??0;
  const offset=Math.min(page,Math.max(0,Math.ceil(count/weekPage)-1));
  const end=count-offset*weekPage;
  const visible=result?.buckets.slice(Math.max(0,end-weekPage),end)??[];
  const dateTime=(raw:string)=>{
    const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:selected?.zone??result?.zone??'UTC',
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const parts=Object.fromEntries(formatter.formatToParts(new Date(raw)).map(({type,value})=>[type,value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  };
  const metricLabel=(key:string)=>t(`demandMetric_${key}`);

  return <section className="demand-analysis" aria-labelledby={heading}>
    <header className="history-overview-header history-actions"><h3 id={heading}>{t('demandAnalysisTitle')}</h3></header>
    <div className="demand-product-controls history-filters">
      <label>{t('product')}<select aria-label={t('product')} value={product} onChange={event=>{setProduct(event.target.value);setPage(0);setDeliveryPage(0);setRevisionPage(0);}}>
        <option value="">{t('demandSelectProduct')}</option>
        {selectedProduct&&!candidates.some(item=>item.id===product)&&<option value={product}>{selectedProduct.label??selectedProduct.code}</option>}
        {candidates.map(item=><option key={item.id} value={item.id}>{item.label??item.code} · {t(item.unit)}</option>)}
      </select></label>
    </div>
    {error&&<div className="history-warning"><p role="alert">{t('historyUnavailable')}</p>{' '}
      <button type="button" onClick={()=>{setError(false);setRetry(value=>value+1);}}>{t('historyRetry')}</button></div>}
    {!error&&!product&&<p>{t(candidates.length?'demandSelectProductMessage':'historyNoRecords')}</p>}
    {!error&&product&&!selected&&<p role="status">{t('loading')}</p>}
    {selected&&<>
      <div className="demand-status history-actions" role="status" data-attention={selected.state==='incomplete'}>
        <strong>{t(`demandState_${selected.state}`)}</strong>
        {selected.last_successful_at&&<small>{t('demandLastAnalysis')} {bdi(dateTime(selected.last_successful_at))}</small>}
      </div>
      {!result&&<p className="history-hint">{t(reason?`demandReason_${reason}`:`demandHint_${selected.state}`)}</p>}
      {result&&<>
        {result.evidence!=='imported'&&result.evidence!=='combined'&&<p className="history-hint">{
          t(sourceReview?'demandNativeCoverageNeeded':'demandNativeContinues')}</p>}
        {(result.undated>0||result.unitMismatch>0)&&<p className="history-warning">{t('demandUnassignedEvidence')}{' '}
          {bdi(result.undated+result.unitMismatch)}</p>}
        {!!result.unwitnessed&&<p className="history-warning">{t('demandUnwitnessed')}{' '}{bdi(result.unwitnessed)}</p>}
        {!!result.delivery?.undatedCount&&<p className="history-hint">{t('demandUndatedDeliveryNotice')} · {bdi(result.delivery.undatedCount)}</p>}
        <DemandHistoryChart key={product} weeks={result.buckets} capturedAt={selected.captured_at} through={result.period.to}
          unit={result.unit} zone={result.zone} lang={lang} t={t}/>
        {recordedBasis&&<p className="history-hint">{t('demandRegistrationBasis')}</p>}
        {!!result.months.length&&<details><summary>{t('demandMonthlyHistory')}</summary><ul>{result.months.map((month,index)=><li key={`${month.source}-${month.date}-${index}`}>
          {bdi(month.date)} · {bdi(month.quantity??'—')} · {t(`historyState_${month.state}`)} · {bdi(month.source)}
        </li>)}</ul></details>}
        {result.delivery&&<details><summary>{t('demandDeliveryRequirements')}</summary>
          <p className="history-hint">{t('demandDeliveryBasis')}</p>
          {!!result.delivery.undatedCount&&<p>{t('demandUndatedDelivery')} · {bdi(result.delivery.undated)} {t(result.unit)} ({bdi(result.delivery.undatedCount)})</p>}
          {!!result.delivery.unresolved&&<p>{t('historyUnresolvedTitle')} · {bdi(result.delivery.unresolved)}</p>}
          <ul>{deliveryDates.slice(deliveryOffset*weekPage,(deliveryOffset+1)*weekPage)
            .map(([date,quantity])=><li key={date}>{bdi(date)} · {bdi(quantity)} {t(result.unit)}</li>)}</ul>
          {deliveryDates.length>weekPage&&<nav className="fulfillment-pagination" aria-label={t('demandDeliveryRequirements')}>
            <button type="button" disabled={!deliveryOffset} onClick={()=>setDeliveryPage(deliveryOffset-1)}>{t('previous')}</button>
            <button type="button" disabled={(deliveryOffset+1)*weekPage>=deliveryDates.length}
              onClick={()=>setDeliveryPage(deliveryOffset+1)}>{t('next')}</button>
          </nav>}
        </details>}
        {!!(revisionWeeks.length||revised?.unresolved)&&<details><summary>{t('demandRevisionHistory')}</summary>
          <p className="history-hint">{t('demandRevisionBasis')} · {t(result.unit)}</p>
          {!!revised?.unresolved&&<p>{t('historyUnresolvedTitle')} · {bdi(revised.unresolved)}</p>}
          <ul>{revisionWeeks.slice(revisionOffset*weekPage,(revisionOffset+1)*weekPage).map(week=>{
            const change=events.get(week);
            return <li key={week}>{bdi(week)}{net.has(week)&&<> · {t('demandNetRegistered')} {bdi(net.get(week)!)}</>}
              {change&&(['confirmed','increased','decreased','cancelled'] as const).filter(key=>change[key]!=='0').map(key=>
                <span key={key}> · {t(`demandRevision_${key}`)} {bdi(`${key==='confirmed'||key==='increased'?'+':'−'}${change[key]}`)}</span>)}</li>;
          })}</ul>
          {revisionWeeks.length>weekPage&&<nav className="fulfillment-pagination" aria-label={t('demandRevisionHistory')}>
            <button type="button" disabled={!revisionOffset} onClick={()=>setRevisionPage(revisionOffset-1)}>{t('previous')}</button>
            <button type="button" disabled={(revisionOffset+1)*weekPage>=revisionWeeks.length} onClick={()=>setRevisionPage(revisionOffset+1)}>{t('next')}</button>
          </nav>}
        </details>}
        {imported&&(imported.registrations||imported.unresolved!==0)&&<details><summary>{t('historyImported')}</summary>
          {imported.unresolved===null?<p>{t('historyUnavailable')}</p>:!!imported.unresolved&&
            <p>{t('demandImportOtherBasis')} · {bdi(imported.unresolved)}</p>}
          {imported.registrations&&<><p>{t('historyImportBasis_registration')} · {t(result.unit)}</p>
            <p>{t('demandEligibleCoverage')} {bdi(`${imported.registrations.coverage.verified} / ${imported.registrations.coverage.closed}`)} · {t('demandEligibleAverage')} {bdi(amount(imported.registrations.metrics.average))}</p>
            <ul>{imported.registrations.buckets.slice(-weekPage).map(week=><li key={week.start}>
              {bdi(week.start)} · {bdi(week.observed??'—')} · {markLabel(chartMark(week))}</li>)}</ul>
            {!!imported.registrations.months.length&&<p>{t('demandMonthlyHistory')} · {bdi(imported.registrations.months.length)}</p>}
          </>}
        </details>}
      </>}
    </>}
    <details className="demand-technical"><summary>{t('demandAnalysisDetails')}</summary>
      <label>{t('demandAnalysisFilter')}<select aria-label={t('demandAnalysisFilter')} value={filter} onChange={event=>{
        setFilter(event.target.value as typeof filter);setProduct('');setPage(0);setDeliveryPage(0);setRevisionPage(0);
      }}>{statusFilters.map(key=><option key={key} value={key}>{t(key==='all'?'historyAllProducts':`demandState_${key}`)}</option>)}</select></label>
      {result&&selected&&<>
        <p className="history-hint">{t('demandDetailsExplanation')}</p>
        {result.evidence&&<p>{t(`demandSource_${result.evidence}`)}</p>}
        {recordedBasis&&<p>{t('demandCoverageScopeDetails')} {t(`demandCoverage_${result.sourceState??'undeclared'}`)}</p>}
        <dl className="demand-statistics">
          <div><dt>{t(recordedBasis?'demandEligibleCoverage':'demandVerifiedCoverage')}</dt>
            <dd>{bdi(result.coverage.closed?`${result.coverage.verified} / ${result.coverage.closed}`:'—')}</dd>
            <small>{t('demandCoverageDenominator')}</small></div>
          {['average','recordedPositiveAverage','positiveAverage','occurrence','standardDeviation','positiveSd','adi','cv','cvSquared',
            'slope','seasonalCorrelation','longestZero','trailingVerifiedZero']
            .map(key=><div key={key}><dt>{metricLabel(key)}</dt><dd>{bdi(amount(result.metrics[key]))}</dd></div>)}</dl>
        {typeof result.metrics.candidate==='string'&&<p>{t('demandCandidate')} · {t(`demandPattern_${result.metrics.candidate}`)}</p>}
        {selected.evidence_changed_at&&<p>{t('demandEvidenceChanged')} {bdi(dateTime(selected.evidence_changed_at))}</p>}
        <p>{t('demandMethod')} · {bdi(result.version)}</p>
        {!!visible.length&&<details><summary>{t('demandWeeklyValues')}</summary><ul>{visible.map(week=><li key={week.start}>
          {bdi(week.start)} · {bdi(week.observed??'—')} · {markLabel(chartMark(week))}
          {week.open&&<span> · {t('demandMark_open')}</span>}
          {week.flags.filter(flag=>flag!==chartMark(week)).map(flag=><span key={flag}> · {t(`demandMark_${flag}`)}</span>)}
        </li>)}</ul>
          {count>weekPage&&<nav className="fulfillment-pagination" aria-label={t('demandWeeklyHistory')}>
            <button type="button" disabled={end<=weekPage} onClick={()=>setPage(offset+1)}>{t('demandEarlier')}</button>
            <button type="button" disabled={offset===0} onClick={()=>setPage(offset-1)}>{t('demandLater')}</button>
          </nav>}
        </details>}
      </>}
    </details>
  </section>;
}
