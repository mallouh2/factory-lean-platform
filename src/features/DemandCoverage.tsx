'use client';

import {Fragment,useEffect,useId,useState} from 'react';
import EntityCombobox from '@/components/EntityCombobox';
import {OperationalMetric} from '@/components/OperationalMetrics';
import {formatTime,localName} from '@/components/ui';
import {decimalCompare,decimalSubtract} from '@/utils/quality-quantities.mjs';
import type {Row,Translate} from '@/types';
import type {FeatureProps} from './types';
import './demand-coverage.css';

const categories=['physical','incoming','other','uncovered','unresolved'] as const;
type Category=typeof categories[number];
const categoryLabel:Record<Category,string>={
  physical:'demandCoveragePhysical',incoming:'demandCoverageIncoming',other:'demandCoverageOther',
  uncovered:'demandCoverageUncovered',unresolved:'demandCoverageUnresolved'
};
const names:Record<string,string>={
  active:'demandCoverageActive',scheduled:'demandCoverageScheduled',unscheduled:'demandCoverageUnscheduled',
  completed:'demandCoverageCompleted',held:'demandCoverageHeld',awaitingReceipt:'demandCoverageAwaitingReceipt',awaitingQuality:'demandCoverageAwaitingQuality',
  unresolved:'demandCoverageUnverified',production_receipt:'demandCoverageFinishedReceipt',wip_receipt:'demandCoverageWipReceipt',
  external_receipt:'demandCoverageActualReceipt',opening_balance:'demandCoverageOpening',dispatch:'demandCoverageActualDispatch'
};
type Link={item:string;reference:string|null;quantity:string;received:string;released:string;original:string|null;sharedUnresolved:boolean};
type Order={id:string;reference:string;outstanding:string;physical:string;reserved:string;requested:string|null;partialRelease:boolean;links:Link[]};
type Movement={id:string;kind:string;at:string;quantity:string;production:string|null;sales:string|null;
  warehouse:string|null;warehouse_ar:string|null};
type OrderRecord={target:string;originalTarget:string|null;originalAt:string|null;finished:string|null;
  unfinished:string|null;qualityRejected:string|null;storedWip:string|null;
  targetChange:{at:string;previous:string;revised:string;quantity:string}|null;
  receipts:Pick<Movement,'id'|'kind'|'at'|'quantity'|'warehouse'|'warehouse_ar'>[]};
type Supply={id:string;reference:string|null;combined:boolean;allocated:string;covered:string;gap:string;state:string;productionState:string;
  finish:string|null;plannedFinish:string|null;actualStart:string|null;actualFinish:string|null;overdue:boolean;record:OrderRecord|null};
type Coverage={status:'ready';asOf:string;product:{id:string;code:string;unit:string};stock:{onHand:string;reserved:string;free:string};
  outstanding:string;categories:Record<Category,string>;net:string|null;quantityCovered:string;timelyCoverage:null;
  otherUnits:boolean;reasons:{stock:boolean;shared:boolean;heldPhysical:boolean;alternative:boolean};
  orders:Order[];supply:Supply[];events:Movement[];eventsTruncated:boolean;purchased:{code:string;quantity:string}[];purchasedTruncated:boolean};
type State={product:string;refresh:number;report?:Coverage;error?:string};
type Props=Pick<FeatureProps,'lang'|'t'>&{factory:string;zone:string;products:Row[]};
type EvidenceProps={lang:Props['lang'];t:Translate;amount:(quantity:string)=>string;date:(at:string|null)=>React.ReactNode};
const positive=(value:string)=>decimalCompare(value,'0')===1;
const total=(rows:Supply[],key:'allocated'|'covered'|'gap')=>rows.reduce(
  (sum,row)=>decimalSubtract(sum,`-${row[key]}`)??sum,'0');
const part=(quantity:string,whole:string)=>100*(Number(quantity)/Number(whole));
const byReference=(first:Supply,second:Supply)=>(first.reference??'').localeCompare(second.reference??'');

function hasRecordedGap(source:Supply) {
  const evidence=source.record;
  if(source.state!=='active'||!evidence?.qualityRejected||!evidence.storedWip||
    !evidence.finished||!evidence.unfinished||evidence.receipts.length>10)return false;
  const finishedReceipts=evidence.receipts.filter(receipt=>receipt.kind==='production_receipt')
    .reduce((sum,receipt)=>decimalSubtract(sum,`-${receipt.quantity}`)??sum,'0');
  return decimalCompare(evidence.unfinished,evidence.storedWip)===0&&
    decimalCompare(decimalSubtract(evidence.finished,evidence.qualityRejected),finishedReceipts)===0&&
    decimalCompare(decimalSubtract(evidence.target,finishedReceipts),source.allocated)===0&&
    decimalCompare(decimalSubtract(source.gap,evidence.storedWip),evidence.qualityRejected)===0;
}

function ProductionCoverageDetails({source,orders,lang,t,amount,date}:EvidenceProps&{source:Supply;orders:Order[]}) {
  const {record}=source;
  const quantity=(value:string)=><bdi dir="ltr">{amount(value)}</bdi>;
  const links=orders.flatMap(order=>order.links.filter(link=>link.item===source.id).map(link=>({order,link})));
  const gap=positive(source.gap);
  const facts=[
    ['demandCoverageOriginalTarget',record?.originalTarget],['demandCoverageCurrentTarget',record?.target],
    ['demandCoverageRecordedFinished',record?.finished],['demandCoverageRecordedWip',record?.unfinished],
    ['demandCoverageRejected',record?.qualityRejected],['demandCoverageStoredWip',record?.storedWip],
  ] as const;

  return <div className="coverage-order-detail">
    <h4><bdi dir="ltr">{source.reference??'—'}</bdi> <span>{t(names[source.productionState])}
      {source.combined&&<> · {t('demandCoverageCombined')}</>}</span></h4>
    <dl className="fl-operational-metrics coverage-order-metrics">
      <OperationalMetric label={t('demandCoverageLinked')} value={amount(source.allocated)}/>
      <OperationalMetric label={t('demandCoverageSupported')} value={amount(source.covered)} tone="info"/>
      <OperationalMetric label={t('demandCoverageUnresolved')} value={amount(source.gap)} tone={gap?'warning':'neutral'}/>
    </dl>
    {positive(source.allocated)&&<div className="coverage-bar" aria-hidden="true">
      <span data-kind="incoming" style={{flexBasis:`${part(source.covered,source.allocated)}%`}}/>
      {gap&&<span data-kind="unresolved" style={{flexBasis:`${part(source.gap,source.allocated)}%`}}/>}
    </div>}
    {gap&&<p className="coverage-notice">{t(hasRecordedGap(source)?'demandCoverageExplainedGap':'demandCoverageOrderGap')}</p>}
    <div className="coverage-order-facts">
      <section>
        <h5>{t('demandCoverageProductionEvidence')}</h5>
        <dl className="coverage-key-values">
          {facts.map(([key,value])=>value!=null&&<div key={key}><dt>{t(key)}</dt><dd>{quantity(value)}</dd></div>)}
          {record?.originalAt&&<div><dt>{t('demandCoverageOriginalDate')}</dt><dd>{date(record.originalAt)}</dd></div>}
          {source.actualStart&&<div><dt>{t('demandCoverageActualStart')}</dt><dd>{date(source.actualStart)}</dd></div>}
          {source.actualFinish&&<div><dt>{t('demandCoverageActualFinish')}</dt><dd>{date(source.actualFinish)}</dd></div>}
          {source.plannedFinish&&<div><dt>{t(source.overdue?'demandCoverageOverdue':'demandCoverageProductionFinish')}</dt>
            <dd>{date(source.plannedFinish)}</dd></div>}
          {source.productionState!=='completed'&&<div><dt>{t('demandCoverageFutureReceipt')}</dt><dd>{date(null)}</dd></div>}
        </dl>
        {record?.targetChange&&<p className="coverage-target-change">
          {t('demandCoverageStockReduction')} <bdi dir="ltr">{amount(record.targetChange.previous)} → {amount(record.targetChange.revised)}</bdi>
          {' · '}{date(record.targetChange.at)}
        </p>}
      </section>
      <section>
        <h5>{t('demandCoverageCustomerAllocations')}</h5>
        <ul className="coverage-source-records">
          {links.map(({order,link})=><li key={order.id}>
            <bdi dir="ltr">{order.reference}</bdi>
            <dl className="coverage-key-values">
              {link.original!=null&&<div><dt>{t('demandCoverageOriginalLink')}</dt><dd>{quantity(link.original)}</dd></div>}
              <div><dt>{t('demandCoverageLinked')}</dt><dd>{quantity(link.quantity)}</dd></div>
              {positive(link.received)&&<div><dt>{t('demandCoveragePreviouslyReceived')}</dt><dd>{quantity(link.received)}</dd></div>}
              {positive(link.released)&&<div><dt>{t('demandCoverageReleased')}</dt><dd>{quantity(link.released)}</dd></div>}
              <div><dt>{t('demandCoverageRequested')}</dt><dd>{date(order.requested)}</dd></div>
            </dl>
          </li>)}
        </ul>
      </section>
    </div>
    {!!record?.receipts.length&&<details className="coverage-dates">
      <summary>{t('demandCoverageOrderReceipts')}</summary>
      <ul className="coverage-source-records">
        {record.receipts.slice(0,10).map(receipt=><li key={receipt.id}>
          <div>{t(names[receipt.kind])} · <strong>{quantity(receipt.quantity)}</strong></div>
          <div>{date(receipt.at)}{receipt.warehouse&&<> · {lang==='ar'?receipt.warehouse_ar||receipt.warehouse:receipt.warehouse}</>}</div>
        </li>)}
        {record.receipts.length>10&&<li>{t('demandCoverageRecentOnly')}</li>}
      </ul>
    </details>}
  </div>;
}

function IncomingCoverageTable({rows,orders,history=false,...props}:EvidenceProps&{rows:Supply[];orders:Order[];history?:boolean}) {
  const id=useId();
  const [selection,select]=useState<string|null>(null);
  const {t,amount,date}=props;
  const headers=['demandCoverageProductionOrder','demandCoverageLinked','demandCoverageSupported','demandCoverageUnresolved',
    'demandCoverageStatus','demandCoverageTiming'];
  const quantity=(value:string)=><bdi dir="ltr">{amount(value)}</bdi>;
  if(!rows.length)return <p>{t('demandCoverageNoEvidence')}</p>;

  return <table className="coverage-incoming-table" aria-label={t(history?'demandCoverageHistory':'demandCoverageIncoming')} role="table">
    <thead role="rowgroup"><tr role="row">{headers.map(key=><th key={key} scope="col" role="columnheader">{t(key)}</th>)}</tr></thead>
    <tbody role="rowgroup">
      {rows.map(source=>{
        const detailId=id+'-'+source.id;
        const open=selection===source.id;
        const status=t(names[source.productionState]);
        const timing=source.productionState==='completed'&&source.actualFinish?date(source.actualFinish):
          source.overdue?t('demandCoverageOverdue'):date(source.finish);
        return <Fragment key={source.id}>
          <tr className="coverage-supply-row" data-selected={open} role="row">
            <th scope="row" role="rowheader">
              <button type="button" className="coverage-order-button" aria-expanded={open}
                aria-controls={open?detailId:undefined} onClick={()=>select(open?null:source.id)}>
                <bdi dir="ltr">{source.reference??'—'}</bdi><span className="coverage-chevron" aria-hidden="true"/>
              </button>
            </th>
            {(['allocated','covered','gap'] as const).map((key,index)=><td key={key}
              data-discrepancy={key==='gap'&&positive(source.gap)} className="coverage-supply-quantity" role="cell">
              <span className="coverage-mobile-heading" aria-hidden="true">{t(headers[index+1])}</span>
              {quantity(source[key])}
            </td>)}
            <td className="coverage-supply-status" role="cell">
              {status}
              {source.state!==source.productionState&&<small>{t(names[source.state])}</small>}
            </td>
            <td className="coverage-supply-timing" role="cell">{timing}</td>
          </tr>
          {open&&<tr className="coverage-detail-row" role="row"><td colSpan={6} id={detailId} role="cell">
            <ProductionCoverageDetails source={source} orders={orders} {...props}/>
          </td></tr>}
        </Fragment>;
      })}
    </tbody>
    {!history&&<tfoot role="rowgroup"><tr className="coverage-supply-totals" role="row">
      <th scope="row" role="rowheader">{t('demandCoverageTotals')}</th>
      {(['allocated','covered','gap'] as const).map((key,index)=><td key={key} className="coverage-supply-quantity"
        data-discrepancy={key==='gap'&&positive(total(rows,key))} role="cell">
        <span className="coverage-mobile-heading" aria-hidden="true">{t(headers[index+1])}</span>
        {quantity(total(rows,key))}
      </td>)}
      <td className="coverage-total-filler" colSpan={2} role="cell"/>
    </tr></tfoot>}
  </table>;
}

export default function DemandCoverage({factory,zone,products,lang,t}:Props) {
  const panelId=useId();
  const options=products.filter(row=>row.stage==='finished'&&['meter','piece','kg'].includes(String(row.stock_unit)))
    .map(row=>({id:String(row.id),name:String(localName(row,lang)),code:String(row.code),label:`${localName(row,lang)} · ${row.code}`}));
  const [open,setOpen]=useState(false);
  const [selected,setSelected]=useState<string|null>(null);
  const [search,setSearch]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [state,setState]=useState<State|null>(null);
  const [category,setCategory]=useState<Category|null>(null);
  const product=selected??options[0]?.id??'';
  const narrowSearch=search.toLowerCase();
  const rank=(option:typeof options[number])=>{
    const candidates=[option.name.toLowerCase(),option.code.toLowerCase()];
    return candidates.includes(narrowSearch)?0:candidates.some(value=>value.startsWith(narrowSearch))?1:2;
  };
  const matching=options.filter(option=>option.label.toLowerCase().includes(narrowSearch)).sort((a,b)=>rank(a)-rank(b));

  useEffect(()=>{
    const requested=new URLSearchParams(window.location.search).get('coverage');
    if(requested&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requested)){
      setSelected(requested);
      setOpen(true);
    }
  },[]);
  useEffect(()=>{
    if(!open||!product)return;
    const controller=new AbortController();
    const params=new URLSearchParams({factory,product});
    fetch(`/api/planning-demand-coverage?${params}`,{cache:'no-store',signal:controller.signal})
      .then(async response=>{
        const body=await response.json();
        if(controller.signal.aborted)return;
        if(!response.ok||body.status!=='ready')
          setState({product,refresh,error:body.error||'demandCoverageIncomplete'});
        else setState({product,refresh,report:body as Coverage});
      }).catch(()=>{
        if(!controller.signal.aborted)setState({product,refresh,error:'demandCoverageUnavailable'});
      });
    return ()=>controller.abort();
  },[factory,open,product,refresh]);

  const current=state?.product===product&&state.refresh===refresh?state:null;
  const report=current?.report;
  const unit=t(report?.product.unit==='piece'?'demandCoveragePiece':report?.product.unit==='kg'?'kg':'demandCoverageMetre');
  const amount=(value:string)=>`${decimalSubtract(value,'0')??value} ${unit}`;
  const value=(quantity:string)=><bdi dir="ltr">{amount(quantity)}</bdi>;
  const numericDate=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,numberingSystem:'latn',year:'numeric',
    month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const date=(at:string|null)=>at?<bdi dir="ltr">{lang==='ar'?numericDate.format(new Date(at)):formatTime(at,lang,zone)}</bdi>:
    t('demandCoverageDateUnknown');
  const label=(key:string)=>t(names[key]??'demandCoverageUnresolved');
  const comparable=!!report&&positive(report.outstanding)&&Number.isFinite(Number(report.outstanding))&&
    Number.isFinite(Number(report.quantityCovered))&&decimalCompare(report.quantityCovered,report.outstanding)!==1;
  const pct=comparable?new Intl.NumberFormat(lang,{numberingSystem:'latn',style:'percent',
    maximumFractionDigits:1}).format(Number(report.quantityCovered)/Number(report.outstanding)):null;
  const choose=(key:Category)=>setCategory(old=>old===key?null:key);
  const currentSupply=report?.supply.filter(source=>positive(category==='unresolved'?source.gap:source.allocated)).sort(byReference)??[];
  const history=report?.supply.filter(source=>source.productionState==='completed'&&!positive(source.allocated)).sort(byReference)??[];
  const linkedOrders=report?.orders.filter(order=>{
    if(category==='physical')return positive(order.reserved);
    if(category==='unresolved')return order.links.some(link=>link.sharedUnresolved)||
      decimalCompare(order.reserved,order.physical)===1||report.reasons.alternative;
    return true;
  })??[];

  return <details className="planning-demand-coverage" open={open} onToggle={event=>{
    const expanded=event.currentTarget.open;
    setOpen(expanded);
    if(!expanded)setState(null);
  }}>
    <summary>{t('demandCoverageTitle')}{report&&<span className="coverage-product-code"><bdi dir="ltr">{report.product.code}</bdi></span>}</summary>
    {open&&<div className="coverage-content">
      <div className="coverage-tools">
        <EntityCombobox label={t('product')} options={matching} value={product}
          placeholder={t('demandCoverageSelect')} onSearch={setSearch}
          onChange={id=>{setSelected(id);setState(null);setCategory(null);setSearch('');}}/>
        <button type="button" disabled={!product} onClick={()=>setRefresh(value=>value+1)}>{t('refresh')}</button>
      </div>
      {!product?<p role="status">{t('demandCoverageSelect')}</p>:
        current?.error?<p role="status" className="coverage-notice">{t(current.error)}</p>:
        !report?<p role="status">{t('demandCoverageLoading')}</p>:
        <>
          <dl className="fl-operational-metrics coverage-metrics">
            <OperationalMetric label={t('demandCoverageOutstanding')} value={amount(report.outstanding)}/>
            <OperationalMetric label={t('demandCoverageQuantity')} value={pct??amount(report.quantityCovered)} tone="info"
              detail={pct?value(report.quantityCovered):undefined}/>
            <OperationalMetric label={t('demandCoverageNet')} value={report.net===null?t('demandCoverageUnverified'):amount(report.net)}
              unknown={report.net===null} tone={report.net===null?'warning':positive(report.net)?'error':'neutral'}/>
          </dl>
          {comparable&&<div className="coverage-bar" aria-hidden="true">
            {categories.filter(key=>positive(report.categories[key])).map(key=>
              <span key={key} data-kind={key} style={{flexBasis:`${part(report.categories[key],report.outstanding)}%`}}/>)}
          </div>}
          <div className="coverage-categories">
            {categories.map(key=><button type="button" key={key} data-kind={key} aria-expanded={category===key}
                aria-controls={category===key?panelId:undefined} onClick={()=>choose(key)}>
              <span>{t(categoryLabel[key])}</span>{value(report.categories[key])}<span className="coverage-chevron" aria-hidden="true"/>
            </button>)}
          </div>
          <div className="coverage-snapshot">
            <span>{t('demandCoverageTimingUnknown')}</span>
            <span>{t('demandCoverageAsOf')} {date(report.asOf)}</span>
          </div>
          {report.net===null&&<p className="coverage-notice">{t(report.reasons.shared?'demandCoverageShared':
            report.reasons.heldPhysical?'demandCoverageStockIssue':'demandCoverageEvidenceMissing')}</p>}
          {report.otherUnits&&<p className="coverage-notice">{t('demandCoverageOtherUnits')}</p>}
          {category&&<section className="coverage-evidence" id={panelId} aria-labelledby={panelId+'-title'}>
            <h3 id={panelId+'-title'}>{t(categoryLabel[category])}</h3>
            {category==='physical'&&<p>{t('demandCoverageOnHand')} {value(report.stock.onHand)} · {t('demandCoverageReserved')} {value(report.stock.reserved)} · {t('demandCoverageFree')} {value(report.stock.free)}</p>}
            {category==='other'&&<p>{t('demandCoverageFree')} {value(report.stock.free)}. {t('demandCoveragePool')}</p>}
            {(category==='incoming'||category==='unresolved')&&<>
              <IncomingCoverageTable key={category} rows={currentSupply} orders={report.orders} {...{lang,t,amount,date}}/>
              {category==='incoming'&&history.length>0&&<details className="coverage-dates coverage-history">
                <summary>{t('demandCoverageHistory')}</summary>
                <IncomingCoverageTable history rows={history} orders={report.orders} {...{lang,t,amount,date}}/>
              </details>}
              {report.purchased.length>0&&<details className="coverage-dates">
                <summary>{t('demandCoverageConditionalSupply')}</summary>
                <ul className="coverage-facts">{report.purchased.map(purchase=><li key={purchase.code}>
                  <bdi dir="ltr">{purchase.code}</bdi> · {value(purchase.quantity)} · {t('demandCoverageConditionalReceipt')}
                </li>)}</ul>
              </details>}
            </>}
            {(category==='physical'||category==='uncovered'||(category==='unresolved'&&
                (report.reasons.heldPhysical||report.reasons.alternative)))&&
              <ul className="coverage-facts">
                {linkedOrders.map(order=><li key={order.id}>
                  <bdi dir="ltr">{order.reference}</bdi> · {t('demandCoverageOutstanding')} {value(order.outstanding)}
                  {category==='physical'&&<> · {t('demandCoveragePhysical')} {value(order.physical)}</>}
                  <p>{t('demandCoverageRequested')} {date(order.requested)} · {t(order.partialRelease?'demandCoveragePartial':'demandCoverageComplete')}</p>
                </li>)}
                {!linkedOrders.length&&<li>{t('demandCoverageNoEvidence')}</li>}
              </ul>}
          </section>}
          <details className="coverage-dates">
            <summary>{t('demandCoverageEvents')}</summary>
            <p>{t('demandCoverageDispatchUnknown')}</p>
            <ul className="coverage-facts">
              {report.orders.map(order=><li key={order.id}>{t('demandCoverageRequested')} · <bdi dir="ltr">{order.reference}</bdi> · {date(order.requested)}</li>)}
              {report.events.map(event=><li key={event.id}>
                {label(event.kind)} · {date(event.at)} · {value(event.quantity)}
                {(event.production||event.sales)&&<> · <bdi dir="ltr">{event.production||event.sales}</bdi></>}
                {event.warehouse&&<> · {lang==='ar'?event.warehouse_ar||event.warehouse:event.warehouse}</>}
              </li>)}
              {report.supply.filter(source=>positive(source.allocated)).map(source=><li key={source.id}>
                <bdi dir="ltr">{source.reference??'—'}</bdi> · {t('demandCoverageReceiptUnknown')}
                {source.finish&&<> · {t('demandCoverageProductionFinish')} {date(source.finish)}</>}
              </li>)}
              {report.purchased.map(source=><li key={source.code}>
                <bdi dir="ltr">{source.code}</bdi> · {t('demandCoverageConditionalReceipt')}
              </li>)}
              {(report.eventsTruncated||report.purchasedTruncated)&&<li>{t('demandCoverageRecentOnly')}</li>}
            </ul>
          </details>
        </>}
    </div>}
  </details>;
}
