'use client';

import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {OperationalMetric} from '@/components/OperationalMetrics';
import type {Row} from '@/types';
import type {FeatureProps} from './types';
import DemandAnalysis from './DemandAnalysis';
import DemandCoverageGovernance from './DemandCoverageGovernance';
import './demand-history.css';

const fields=['record_id','product','date','due','quantity','unit','state','revision','shipped','effective_date',
  'available_at','completeness','notes'];
const required=new Set(['record_id','product','date','quantity','unit','state']);
const categories=['accepted','mapping','rejected','duplicate'] as const;
type Category=typeof categories[number];
type Product={id:string;code:string;unit:string;label?:string};
type Native={id:string;order:string;product:string;code:string;unit:string;booked:string;due:string|null;original:string|null;
  demand:string|null;open:string|null;shipped:string;confirmedAt:string|null;cancelled:boolean;
  revisions:{id:string;knownAt:string;reason?:string;cancel?:boolean;dueChanged?:boolean;due?:string;quantity?:string}[];
  shipments:{id:string;knownAt:string;quantity:string}[]};
type Imported={source:string;record:string;product:string;date:string;end:string;grain:string;state:string;unit:string;
  demand:string|null;availableAt:string;coverageStart:string;coverageEnd:string};
type Batch={id:string;source:string;filename:string;createdAt:string;approvedAt:string|null;invalidatedAt:string|null};
type Context={installed:boolean;descriptiveInstalled?:boolean;coverageInstalled?:boolean;canEdit:boolean;canApprove:boolean;truncated:boolean;products:Product[];native:Native[];
  imported:Imported[];batches:Batch[];today:string;
  nativeSummary:{total:number;confirmed:number;unresolved:number;first:string|null;last:string|null}};
type Sheet={name:string;headers:string[];mapping:Record<string,number>;first:string|null;last:string|null;grain:string;
  matches:{code:string;product:string|null}[]};
type ReviewRow={number:number;record:string;product?:string|null;code:string;date:string;unit:string|null;quantity:string|null;state:string;
  sourceUnit?:string|null;original:Record<string,string|null>;issues:string[];disposition:Category};
type Preview={rows:ReviewRow[];counts:Record<Category,number>;token:string;sample:boolean;ready:boolean;
  totals:[string,string][];gaps:{product:string;start:string;end:string}[]};
type Review={id:string;source:string;token:string;fileHash:string;setup:{start:string;end:string;grain:string;dateBasis?:string};review:ReviewRow[];
  decisions:{decision:'approved'|'invalidated';actor_id:string;reason:string;recorded_at:string}[]};
type Setup={sheet:string;grain:string;source:string;dateBasis?:string;start:string;end:string;mapping:Record<string,number>;aliases:Record<string,string>};
type Props=Pick<FeatureProps,'t'|'lang'>&{factory:string;products:Row[]};
const setupDefaults:Setup={sheet:'',grain:'',source:'',dateBasis:'unknown',start:'',end:'',mapping:{},aliases:{}};
const filterDefaults={search:'',product:'',from:'',to:''};
const pageSize=25;
const internalCode=/^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|CUT-[a-f\d]{16,})$/i;
const bdi=(value:string|number)=><bdi dir="ltr">{value}</bdi>;

async function request(url:string,init?:RequestInit){
  const res=await fetch(url,{cache:'no-store',...init});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||'historyUnavailable');
  return data;
}

function HistoryTable({label,t,columns,rows}:{
  label:string;t:Props['t'];columns:string[];rows:{id:string;cells:ReactNode[]}[];
}){
  return <div className="history-table history-records" role="region" aria-label={label} tabIndex={0}>
    <table role="table"><thead role="rowgroup"><tr role="row">{columns.map(key=>
      <th key={key} role="columnheader" scope="col">{t(key)}</th>)}</tr></thead>
      <tbody role="rowgroup">{rows.map(row=><tr key={row.id} role="row">{row.cells.map((cell,index)=>{
        const Cell=index===0?'th':'td';
        return <Cell key={columns[index]} role={index===0?'rowheader':'cell'} scope={index===0?'row':undefined}>
          <span className="history-mobile-label" aria-hidden="true">{t(columns[index])}</span>{cell}
        </Cell>;
      })}</tr>)}</tbody>
    </table>
  </div>;
}

function ReviewRows({rows,t,products,onMap}:{
  rows:ReviewRow[];t:Props['t'];products:Product[];onMap?:(alias:string,product:string)=>void;
}){
  const mobile=(key:string)=><span className="history-mobile-label" aria-hidden="true">{t(key)}</span>;
  return <div className="history-table history-validation-table" tabIndex={0} role="region" aria-label={t('historyValidationRows')}>
    <table role="table"><thead role="rowgroup"><tr role="row">{['historyRow','historyMappedProduct','historyObservedDate','quantity','historyObservation','historyReviewResult']
      .map(key=><th key={key} scope="col" role="columnheader">{t(key)}</th>)}</tr></thead>
    <tbody role="rowgroup">{rows.map(row=><tr key={row.number} role="row">
      <th scope="row" role="rowheader">{mobile('historyRow')}{bdi(row.number)} <small>{bdi(row.record||'—')}</small></th>
      <td role="cell">{mobile('historyMappedProduct')}{row.code&&!internalCode.test(row.code)?bdi(row.code):
        <bdi>{products.find(product=>product.id===row.product)?.label??t('historyUnknownProduct')}</bdi>}
        {onMap&&row.disposition==='mapping'&&row.original.product&&
          <select aria-label={`${t('historyMapProduct')} ${internalCode.test(row.code)?row.number:row.code}`} defaultValue=""
            onChange={event=>onMap(row.original.product!.trim(),event.target.value)}>
            <option value="">{t('historyMapProduct')}</option>
            {products.map(p=><option key={p.id} value={p.id}>{p.label??p.code} · {t(p.unit)}</option>)}
          </select>}
      </td>
      <td role="cell">{mobile('historyObservedDate')}{bdi(row.date||'—')}</td>
      <td role="cell">{mobile('quantity')}{row.quantity!==null&&row.unit?bdi(`${row.quantity} ${t(row.unit)}`):
        row.original.quantity?bdi(`${row.original.quantity} ${row.sourceUnit?t(row.sourceUnit):row.original.unit??''}`):t('historyUnknown')}
        {row.quantity!==null&&row.sourceUnit&&row.unit!==row.sourceUnit&&<small>
          {t('historyConvertedFrom')} {bdi(`${row.original.quantity} ${t(row.sourceUnit)}`)}
        </small>}</td>
      <td role="cell">{mobile('historyObservation')}{row.issues.includes('historyStateInvalid')&&
        t('historyState_'+row.state)==='historyState_'+row.state?t('historyUnknown'):t('historyState_'+row.state)}</td>
      <td role="cell"><span className="history-status" data-state={row.disposition}>{t('historyResult_'+row.disposition)}</span>
        {row.issues.map(issue=><small key={issue}>{t(issue)}</small>)}
        {Object.keys(row.original).length>0&&<details><summary>{t('historyOriginal')}</summary>
          <dl>{Object.entries(row.original).filter(([,value])=>value).map(([key,value])=>
            <div key={key}><dt>{t('historyField_'+key)}</dt><dd dir="auto">{value}</dd></div>)}</dl>
        </details>}
      </td>
    </tr>)}</tbody></table>
  </div>;
}

export default function DemandHistory({factory,t,lang,products}:Props){
  const heading=useId(),previewId=useId(),fileId=useId();
  const [open,setOpen]=useState(false),[context,setContext]=useState<Context|null>(null);
  const [section,setSection]=useState<'native'|'imported'|'unresolved'>('native');
  const [filters,setFilters]=useState(filterDefaults),[page,setPage]=useState(1),[loadedUrl,setLoadedUrl]=useState('');
  const [retry,setRetry]=useState(0),[loadError,setLoadError]=useState('');
  const [importing,setImporting]=useState(false),[step,setStep]=useState(1);
  const [analysing,setAnalysing]=useState(false);
  const stepHeading=useRef<HTMLHeadingElement>(null);
  const [file,setFile]=useState<File|null>(null),[sheets,setSheets]=useState<Sheet[]>([]);
  const [setup,setSetup]=useState<Setup>(setupDefaults),[preview,setPreview]=useState<Preview|null>(null);
  const [coverageConfirmed,setCoverageConfirmed]=useState(false),[mappingConfirmed,setMappingConfirmed]=useState(false);
  const [sample,setSample]=useState(false),[dragging,setDragging]=useState(false);
  const [attested,setAttested]=useState(false);
  const [category,setCategory]=useState<Category|null>(null),[review,setReview]=useState<Review|null>(null);
  const [reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [selectedNative,setSelectedNative]=useState<string|null>(null);
  const url=`/api/demand-history?factory=${factory}`;
  const browseUrl=`${url}&${new URLSearchParams({...filters,search:section==='imported'?'':filters.search,
    page:String(section==='imported'?1:page),unresolved:section==='unresolved'?'1':'0'})}`;
  const loading=browseUrl!==loadedUrl;
  const selectedSheet=sheets.find(sheet=>sheet.name===setup.sheet);
  const number=new Intl.NumberFormat(lang,{numberingSystem:'latn',useGrouping:false});
  const invalidRange=!!(filters.from&&filters.to&&filters.from>filters.to);
  useEffect(()=>{
    const params=new URLSearchParams(window.location.search);
    if(params.get('history')==='1')setOpen(true);
    if(params.get('demandAnalysis')==='1'){
      const product=params.get('demandProduct');
      if(product&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(product))
        setFilters(value=>({...value,product}));
      setOpen(true);
      setAnalysing(true);
    }
  },[]);
  useEffect(()=>{
    if(!open||invalidRange)return;
    const controller=new AbortController();
    const timeout=window.setTimeout(()=>{
      request(browseUrl,{signal:controller.signal}).then(data=>{
        if(!controller.signal.aborted){setContext(data);setLoadedUrl(browseUrl);setLoadError('');}
      }).catch((cause:Error)=>{
        if(!controller.signal.aborted){setLoadError(cause.message);setLoadedUrl(browseUrl);}
      });
    },180);
    return ()=>{window.clearTimeout(timeout);controller.abort();};
  },[open,browseUrl,invalidRange,retry]);
  useEffect(()=>{if(importing)stepHeading.current?.focus();},[importing,step]);

  function editSetup(update:Partial<Setup>){
    setSetup(value=>({...value,...update}));setPreview(null);setCategory(null);setError('');setAttested(false);
  }
  async function run(job:()=>Promise<void>){
    setBusy(true);setError('');setNotice('');
    try{await job();}catch(cause){setError(cause instanceof Error?cause.message:'historyUnavailable');}
    finally{setBusy(false);}
  }
  function upload(action:string,sourceFile:File){
    const form=new FormData();
    form.set('factory',factory);form.set('file',sourceFile);form.set('action',action);
    if(action!=='inspect')form.set('setup',JSON.stringify(setup));
    if(action==='stage'&&preview){
      form.set('token',preview.token);
      if(attested)form.set('attested','yes');
    }
    return request(url,{method:'POST',body:form});
  }
  function chooseSheet(sheet:Sheet){
    editSetup({sheet:sheet.name,mapping:sheet.mapping,aliases:{},grain:sheet.grain,start:'',end:''});
    setCoverageConfirmed(false);setMappingConfirmed(false);
  }
  function inspect(sourceFile?:File){
    void run(async()=>{
      const builtIn=!sourceFile;
      if(!sourceFile){
        const res=await fetch(`${url}&template=csv&sample=1`,{cache:'no-store'});
        if(!res.ok)throw Error('historyUnavailable');
        sourceFile=new File([await res.blob()],'factory-lean-synthetic-demand.csv',{type:'text/csv'});
      }
      const result=await upload('inspect',sourceFile);
      setFile(sourceFile);setSheets(result.sheets);chooseSheet(result.sheets[0]);setSample(result.sample);
      editSetup({source:''});
      if(builtIn&&result.sample){
        editSetup({source:'worksheet-review',grain:'week',start:'2025-11-03',end:'2026-11-29'});
        setCoverageConfirmed(true);
      }
    });
  }
  async function openBatch(id:string){
    setReview(await request(`${url}&batch=${id}`));setReason('');
  }
  function decide(decision:'approved'|'invalidated'){
    if(!review)return;
    void run(async()=>{
      await request(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({factory,batch:review.id,token:review.token,reason,decision})});
      await openBatch(review.id);setContext(await request(browseUrl));setNotice(decision==='approved'?'historyPublished':'historyInvalidated');
    });
  }

  const approved=context?.imported??[];
  const imported=approved.filter(row=>(!filters.product||row.product===filters.product)&&
    (!filters.from||row.date>=filters.from)&&(!filters.to||row.date<=filters.to));
  const summary=context?.nativeSummary;
  const importedDates=imported.map(row=>row.date).sort();
  const recorded=(first?:string|null,last?:string|null)=>first?<span className="history-date-range" dir="ltr">
    <bdi>{first}</bdi>{last&&first!==last&&<> <span aria-hidden="true">–</span> <wbr/><bdi>{last}</bdi></>}
  </span>:t('historyUnknown');
  const readyMapping=fields.every(key=>!required.has(key)||Object.hasOwn(setup.mapping,key));
  const nativeSelected=context?.native.find(row=>row.id===selectedNative);
  const coverageReady=!!(setup.source.trim()&&setup.start&&setup.end&&setup.start<=setup.end&&
    setup.end<=(context?.today??'')&&setup.grain&&coverageConfirmed);
  const stageBlock=preview?.sample?'historySyntheticSave':!context?.installed?'historyMigrationRequired':
    !preview?.ready?(preview?.counts.mapping||preview?.counts.rejected?'historyUnresolved':'historyNothingToPublish'):
    !attested?'historyReconcileRequired':'';
  const pageCount=section==='imported'?Math.ceil(imported.length/pageSize):Math.ceil((summary?.total??0)/pageSize);
  const headingKeys=['historyStepFile','historyStepMatch','historyStepReview'];
  const names=new Map(products.map(row=>[String(row.id),String((lang==='ar'&&row.name_ar)||row.name||'')]));
  const historyProducts=(context?.products??[]).map(product=>({...product,label:internalCode.test(product.code)?
    names.get(product.id)||t('historyUnknownProduct'):product.code}));
  const productLabel=(id:string)=>historyProducts.find(product=>product.id===id)?.label;
  const showProduct=(id:string,code?:string)=>{
    const label=productLabel(id);
    if(label&&label!==t('historyUnknownProduct'))return <bdi>{label}</bdi>;
    if(code&&!internalCode.test(code))return bdi(code);
    return <details><summary>{t('historyUnknownProduct')}</summary>{bdi(code||id)}</details>;
  };
  const matches=selectedSheet&&setup.mapping.product===selectedSheet.mapping.product?selectedSheet.matches:[];
  const stateHelp=['zero','missing','censored','positive'];
  return <details className="demand-history" open={open} onToggle={event=>setOpen(event.currentTarget.open)} aria-labelledby={heading}>
    <summary id={heading}>{t('historyTitle')}</summary>
    {open&&<div className="history-content">
      {error&&<p role="alert" className="history-warning">{t(error)}</p>}
      {loadError&&<div className="history-warning"><p role="alert">{t(loadError)}</p>
        <button type="button" onClick={()=>{setLoadError('');setLoadedUrl('');setRetry(value=>value+1);}}>{t('historyRetry')}</button>
      </div>}
      {notice&&<p role="status">{t(notice)}</p>}
      {!context&&!loadError&&<p role="status">{t('loading')}</p>}
      {context&&<>
        <section className="history-overview" aria-label={t('historyTitle')}>
          <header className="history-overview-header">
            <div><strong>{t('historyConfirmedOnly')}</strong>
              <p>{t(approved.length?'historyReviewEvidence':context.truncated?'historyScopeLimited':'historyOptionalShort')}</p>
              <p>{t('demandPlanningMode')}</p>
            </div>
            <div className="history-actions">
              {context.descriptiveInstalled&&!importing&&<button type="button" aria-expanded={analysing}
                onClick={()=>setAnalysing(value=>!value)}>{t(analysing?'historyReturnToRecords':'demandAnalysisTitle')}</button>}
              {context.canEdit&&<button type="button" aria-expanded={importing}
                disabled={busy} onClick={()=>{setAnalysing(false);setImporting(value=>!value);}}>{t(importing?'historyReturnToRecords':'historyImport')}</button>}
            </div>
          </header>
          {importing&&<p className="history-hint">{t('historyImportOptional')}</p>}
          {!context.canEdit&&<small>{t('historyEditPermission')}</small>}
        </section>
        {analysing&&context.descriptiveInstalled&&<DemandAnalysis factory={factory} products={historyProducts}
          initialProduct={historyProducts.some(product=>product.id===filters.product)?filters.product:''} t={t} lang={lang}/>}
        {analysing&&context.coverageInstalled&&context.canApprove&&<DemandCoverageGovernance factory={factory} t={t}/>}
        {!importing&&(!analysing||!context.descriptiveInstalled)&&<>
          <div className="history-form-grid history-filters" role="group" aria-label={t('historyFilters')}>
            <label>{t('product')}<select aria-label={t('product')} value={filters.product} onChange={event=>{
              setPage(1);setError('');setFilters({...filters,product:event.target.value});
            }}>
              <option value="">{t('historyAllProducts')}</option>
              {historyProducts.map(product=><option key={product.id} value={product.id}>{product.label} · {t(product.unit)}</option>)}
            </select></label>
            {(['from','to','search'] as const).map(key=>(key!=='search'||section!=='imported')&&
              <label key={key}>{t(key==='search'?'historySearchOrder':key==='from'?'historyFrom':'historyTo')}
                <input type={key==='search'?'search':'date'} dir="ltr" value={filters[key]} maxLength={100}
                  onChange={event=>{setPage(1);setError('');setFilters({...filters,[key]:event.target.value});}}/>
              </label>)}
          </div>
          {invalidRange&&<p role="alert" className="history-warning">{t('historyRangeInvalid')}</p>}
          {!invalidRange&&loading&&<p role="status">{t('historyLoading')}</p>}
          {!invalidRange&&!loading&&!loadError&&summary&&<>
            <dl className="fl-operational-metrics history-source-metrics">
              <OperationalMetric label={t('historyNative')} value={number.format(summary.confirmed)}
                detail={<>{t('historyDates')} · {recorded(summary.first,summary.last)}</>}/>
              <OperationalMetric label={t('historyImported')} value={context.truncated?'—':number.format(imported.length)}
                detail={!context.truncated&&<>{t('historyDates')} · {recorded(importedDates[0],importedDates.at(-1))}</>} tone="info"/>
              <OperationalMetric label={t('historyUnresolvedTitle')} value={number.format(summary.unresolved)}
                tone={summary.unresolved?'warning':'neutral'}/>
            </dl>
            <div className="history-section-controls" role="group" aria-label={t('historyTitle')}>
              {(['native','imported','unresolved'] as const).map(key=><button type="button" key={key} aria-pressed={section===key}
                onClick={()=>{if(section!==key){setPage(1);setSelectedNative(null);setSection(key);}}}>
                {t(key==='native'?'historyNativeTitle':key==='imported'?'historyImported':'historyUnresolvedTitle')}
              </button>)}
            </div>
            {context.truncated&&<p className="history-warning">{t('historyScopeLimited')}</p>}
            {section!=='imported'&&(context.native.length>0?
              <HistoryTable label={t('historyNativeTitle')} t={t}
                columns={['salesOrders','product','historyBooked','historyDue','historyObserved','historyOpen']}
                rows={context.native.map(row=>({id:row.id,cells:[
                  <button type="button" aria-expanded={row.id===selectedNative}
                    onClick={()=>setSelectedNative(id=>id===row.id?null:row.id)}>{bdi(row.order)}</button>,
                  <>{showProduct(row.product,row.code)}
                    {row.original===null&&<small>{t('historyNativeUnresolved')}</small>}</>,
                  bdi(row.booked),row.due?bdi(row.due):t('historyUnknown'),
                  row.demand===null?t('historyUnknown'):bdi(`${row.demand} ${t(row.unit)}`),
                  row.open===null?t('historyUnknown'):bdi(`${row.open} ${t(row.unit)}`),
                ]}))}/>:<p className="history-empty">{t('historyNoRecords')}</p>)}
          {section!=='imported'&&nativeSelected&&<section className="history-native-detail" aria-label={t('historyLineage')}>
            <h3>{bdi(nativeSelected.order)} · {t('historyLineage')}</h3>
            <p>{t('historyOriginal')} {bdi(nativeSelected.original??'—')} · {t('historyField_shipped')} {bdi(nativeSelected.shipped)}</p>
            {nativeSelected.original===null&&<p>{t('historyNativeUnresolved')}</p>}
            <details><summary>{t('historyTechnicalDetails')}</summary><p>{bdi(nativeSelected.code)} · {bdi(nativeSelected.product)} · {bdi(nativeSelected.id)}</p></details>
            {nativeSelected.cancelled&&<p>{t('historyState_cancelled')}</p>}
            {nativeSelected.revisions.map(revision=><p key={revision.id}>{bdi(revision.knownAt)} ·
              {revision.cancel?t('historyState_cancelled'):t('historyState_amended')}
              {revision.quantity!=null&&<> · {bdi(`${revision.quantity} ${t(nativeSelected.unit)}`)}</>}
              {revision.dueChanged&&<> · {revision.due?bdi(revision.due):t('historyUnknown')}</>}
              {revision.reason&&<> · <span dir="auto">{revision.reason}</span></>}
            </p>)}
            {nativeSelected.shipments.map(shipment=><p key={shipment.id}>{t('historyField_shipped')} ·
              {bdi(shipment.knownAt)} · {bdi(`${shipment.quantity} ${t(nativeSelected.unit)}`)}</p>)}
          </section>}
            {section==='imported'&&(imported.length?
              <HistoryTable label={t('historyImported')} t={t}
                columns={['historySource','historyField_record_id','product','historyObservedDate','historyObservation','quantity']}
                rows={imported.slice((page-1)*pageSize,page*pageSize).map(row=>({id:`${row.source}|${row.record}`,cells:[
                  bdi(row.source),bdi(row.record),showProduct(row.product),
                  bdi(row.date),t('historyState_'+row.state),
                  row.demand===null?t('historyUnknown'):bdi(`${row.demand} ${t(row.unit)}`),
                ]}))}/>:<p className="history-empty">{t('historyNoRecords')}</p>)}
            {pageCount>1&&<nav className="fulfillment-pagination" aria-label={t('historyTitle')}>
              <button type="button" disabled={page===1} onClick={()=>{setSelectedNative(null);setPage(page-1);}}>{t('previous')}</button>
              <span aria-live="polite">{bdi(`${page} / ${pageCount}`)}</span>
              <button type="button" disabled={page>=pageCount} onClick={()=>{setSelectedNative(null);setPage(page+1);}}>{t('next')}</button>
            </nav>}
          </>}
        </>}
        {!context.installed&&<p className="history-warning">{t('historyMigrationRequired')}</p>}
        {context.canEdit&&importing&&<fieldset disabled={busy} className="history-wizard" aria-busy={busy}>
          <legend>{t('historyImport')}</legend>
          <ol className="history-steps" aria-label={t('historyImport')}>
            {headingKeys.map((key,index)=><li key={key} aria-current={step===index+1?'step':undefined}>
              {bdi(index+1)} <span>{t(key)}</span>
            </li>)}
          </ol>
          <div className="history-step-content" key={step}>
            <h3 ref={stepHeading} tabIndex={-1}>{t(headingKeys[step-1])}</h3>
            {step===1&&<>
              <div className="history-drop" data-dragging={dragging} onDragOver={event=>{
                event.preventDefault();if(!busy)setDragging(true);
              }} onDragLeave={()=>setDragging(false)} onDrop={event=>{
                event.preventDefault();setDragging(false);
                if(!busy&&event.dataTransfer.files[0])inspect(event.dataTransfer.files[0]);
              }}>
                <input id={fileId} className="history-file-input" type="file" accept=".csv,.xlsx"
                  onChange={event=>{const chosen=event.target.files?.[0];if(chosen)inspect(chosen);event.target.value='';}}/>
                <label className="history-file-button" htmlFor={fileId}>{t('historyChooseFile')}</label>
                <span>{file?<bdi>{file.name}</bdi>:t('historyDropHint')}</span>
              </div>
              <div className="history-downloads">
                <a className="history-excel-link" href={`${url}&template=xlsx`}>{t('historyTemplateExcel')}</a>
                <a href={`${url}&template=csv`}>{t('historyTemplateCsv')}</a>
                <button type="button" className="history-text-action" onClick={()=>inspect()}>{t('historyTrySample')}</button>
              </div>
              <p className="history-hint">{t('historyTemplateHelp')}</p>
              <details className="history-format-guide"><summary>{t('historyFormatGuide')}</summary>
                <p>{t('historyFileInvalid')}</p><p>{t('historyFormatHelp')}</p>
                <p>{t('historyObservation')} · {bdi('positive, zero, missing, censored, exceptional, unknown, unfulfilled')}</p>
                <p>{t('historyGrain_event')} · {bdi('confirmed, amended, cancelled, fulfilled')}</p>
              </details>
              {selectedSheet&&<>
                {sample&&<p className="history-warning">{t('historySynthetic')}</p>}
                <div className="history-form-grid">
                  {sheets.length>1&&<label>{t('historySheet')}<select value={setup.sheet}
                    onChange={event=>chooseSheet(sheets.find(sheet=>sheet.name===event.target.value)!)}>
                    {sheets.map(sheet=><option key={sheet.name}>{sheet.name}</option>)}
                  </select></label>}
                  <label>{t('historySource')}<input value={setup.source} maxLength={100}
                    placeholder={t('historySourceExample')} onChange={event=>{
                      editSetup({source:event.target.value});setCoverageConfirmed(false);
                    }}/></label>
                  <label>{t('historyGrain')}<select value={setup.grain} onChange={event=>{
                    editSetup({grain:event.target.value});setCoverageConfirmed(false);
                  }}>
                    <option value="">{t('historySelectGrain')}</option>
                    {['event','day','week','month'].map(grain=><option value={grain} key={grain}>{t('historyGrain_'+grain)}</option>)}
                  </select></label>
                  <label>{t('historyImportDateBasis')}<select value={setup.dateBasis??'unknown'} onChange={event=>{
                    editSetup({dateBasis:event.target.value});setCoverageConfirmed(false);
                  }}>
                    {['unknown','registration','delivery','sale','shipment'].map(basis=><option value={basis} key={basis}>{t('historyImportBasis_'+basis)}</option>)}
                  </select></label>
                  {(['start','end'] as const).map(key=><label key={key}>{t(key==='start'?'historyStart':'historyEnd')}
                    <input type="date" dir="ltr" max={context.today} value={setup[key]} onChange={event=>{
                      editSetup({[key]:event.target.value});setCoverageConfirmed(false);
                    }}/></label>)}
                </div>
                {selectedSheet.grain&&setup.mapping.date===selectedSheet.mapping.date&&setup.mapping.state===selectedSheet.mapping.state&&
                  <p className="history-hint">{t('historySuggestedGrain')} · {t('historyGrain_'+selectedSheet.grain)}</p>}
                {selectedSheet.first&&setup.mapping.date===selectedSheet.mapping.date&&<p className="history-hint">
                  {t('historySuggestedDates')} · {recorded(selectedSheet.first,selectedSheet.last)}
                </p>}
                <p className="history-hint">{t('historyCoverageHelp')}</p>
                <label className="history-attestation"><input type="checkbox" checked={coverageConfirmed}
                  onChange={event=>{editSetup({});setCoverageConfirmed(event.target.checked);}}/>{t('historyConfirmCoverage')}</label>
              </>}
              <div className="history-actions">
                <button type="button" className="primary" disabled={!coverageReady} onClick={()=>setStep(2)}>{t('next')}</button>
                {!coverageReady&&<span className="history-hint">{t(file?'historyCoverageRequired':'historyFileRequired')}</span>}
              </div>
            </>}
            {step===2&&selectedSheet&&<>
              <p className="history-hint">{t('historyMappingHelp')}</p>
              <details className="history-column-mapping" open={!readyMapping||undefined}>
                <summary>{t('historyColumnMapping')}</summary>
                <div className="history-form-grid">{fields.map(field=><label key={field}>
                  {t('historyField_'+field)}{required.has(field)&&' *'}
                  <select value={setup.mapping[field]??''} onChange={event=>{
                    const mapping={...setup.mapping};const val=event.target.value;
                    if(val==='')delete mapping[field];else mapping[field]=Number(val);
                    editSetup({mapping,...field==='product'&&{aliases:{}}});
                    setMappingConfirmed(false);
                    if(field==='date'||field==='state'){
                      setCoverageConfirmed(false);
                      setStep(1);
                    }
                  }}>
                    <option value="">{t('historyNotMapped')}</option>
                    {selectedSheet.headers.map((name,index)=><option key={index} value={index}
                      disabled={Object.entries(setup.mapping).some(([key,value])=>key!==field&&value===index)}>
                      {number.format(index+1)} · {name}
                    </option>)}
                  </select>
                </label>)}</div>
              </details>
              {matches.length>0&&<details className="history-product-matches">
                <summary>{t('historyProductSuggestions')} · {bdi(matches.length)}</summary>
                {matches.map(match=><label key={match.code}>
                  {internalCode.test(match.code)?<span>{(match.product&&productLabel(match.product))||t('historyUnknownProduct')}</span>:bdi(match.code)}
                  <select value={Object.hasOwn(setup.aliases,match.code)?setup.aliases[match.code]:match.product??''} onChange={event=>{
                    const aliases={...setup.aliases};
                    if(event.target.value)aliases[match.code]=event.target.value;else delete aliases[match.code];
                    editSetup({aliases});setMappingConfirmed(false);
                  }}>
                        <option value="" disabled={!!match.product}>{t('historyUnmatched')}</option>
                    {historyProducts.map(product=><option key={product.id} value={product.id}>{product.label} · {t(product.unit)}</option>)}
                  </select>
                  {!match.product&&internalCode.test(match.code)&&<details><summary>{t('historyTechnicalDetails')}</summary>{bdi(match.code)}</details>}
                </label>)}
              </details>}
              {Object.keys(setup.aliases).length>0&&<details><summary>{t('historyManualMatches')}</summary>
                {Object.entries(setup.aliases).map(([alias,product])=><p key={alias}>
                  {internalCode.test(alias)?<details><summary>{t('historyTechnicalDetails')}</summary>{bdi(alias)}</details>:bdi(alias)}
                  {' → '}<bdi>{productLabel(product)??'—'}</bdi>{' '}
                  <button type="button" onClick={()=>{
                    const aliases={...setup.aliases};delete aliases[alias];editSetup({aliases});setMappingConfirmed(false);
                  }}>{t('historyRemoveMapping')}</button>
                </p>)}
              </details>}
              <label className="history-attestation"><input type="checkbox" checked={mappingConfirmed}
                onChange={event=>{editSetup({});setMappingConfirmed(event.target.checked);}}/>{t('historyConfirmMappings')}</label>
              <div className="history-actions">
                <button type="button" onClick={()=>setStep(1)}>{t('previous')}</button>
                <button type="button" className="primary" disabled={!readyMapping||!mappingConfirmed}
                  onClick={()=>setStep(3)}>{t('next')}</button>
                {(!readyMapping||!mappingConfirmed)&&<span className="history-hint">{t('historyMappingRequired')}</span>}
              </div>
            </>}
            {step===3&&<>
              <div className="history-actions">
                <button type="button" onClick={()=>setStep(2)}>{t('previous')}</button>
                <button type="button" className={preview?'':'primary'} disabled={!coverageReady||!mappingConfirmed||!file}
                  onClick={()=>file&&void run(async()=>{
                    const result=await upload('preview',file);
                    setPreview(result);setAttested(false);
                    setCategory(result.counts.rejected?'rejected':result.counts.mapping?'mapping':'accepted');
                  })}>{t('historyValidate')}</button>
                {!preview&&<span className="history-hint">{t('historyValidateRequired')}</span>}
              </div>
              {preview&&<section className="history-review" aria-label={t('historyValidationRows')}>
                <h4>{t('historyValidationRows')} · {bdi(preview.rows.length)}</h4>
                <div className="history-categories">
                  {categories.map(key=><button key={key} type="button" aria-expanded={category===key}
                    aria-controls={previewId} data-state={key} onClick={()=>setCategory(old=>old===key?null:key)}>
                    {bdi(number.format(preview.counts[key]))}<span>{t('historyResult_'+key)}</span>
                  </button>)}
                </div>
                {preview.rows.length>0&&<div className="history-validation-bar" aria-hidden="true">
                  {categories.filter(key=>preview.counts[key]>0).map(key=><span key={key} data-state={key}
                    style={{flexGrow:preview.counts[key]}}/>)}
                </div>}
                <div id={previewId}>{category&&(preview.counts[category]>0?
                  <ReviewRows rows={preview.rows.filter(row=>row.disposition===category)}
                    products={historyProducts} t={t} onMap={(alias,product)=>{
                      if(product)editSetup({aliases:{...setup.aliases,[alias]:product}});
                    }}/>:<p className="history-empty">{t('historyNoRecords')}</p>)}</div>
                {category&&['rejected','mapping'].includes(category)&&preview.counts[category]>0&&<div className="history-actions">
                  <button type="button" onClick={()=>setStep(2)}>{t('historyColumnMapping')}</button>
                  <button type="button" onClick={()=>setStep(1)}>{t('historyReviewSourceFile')}</button>
                </div>}
                <section className="history-native-detail" aria-label={t('historyMissingRanges')}>
                  <h4>{t('historyMissingRanges')} {setup.grain!=='event'&&bdi(preview.gaps.length)}</h4>
                  {setup.grain==='event'&&<p>{t('historyEventCoverage')}</p>}
                  {setup.grain!=='event'&&!preview.gaps.length&&<p>{t('historyGapScope')}</p>}
                  {preview.gaps.length>0&&<details><summary>{t('historyCoverageDetails')}</summary>
                    <ul>{preview.gaps.map(gap=><li key={`${gap.product}|${gap.start}`}>
                      <bdi>{productLabel(gap.product)??'—'}</bdi> · {bdi(gap.start)} {t('historyBefore')} {bdi(gap.end)}
                    </li>)}</ul>
                  </details>}
                  <details><summary>{t('historyObservationGuide')}</summary>
                    <dl className="history-state-guide">{stateHelp.map(key=><div key={key}>
                      <dt>{t('historyState_'+key)}</dt><dd>{t('historyExplain_'+key)}</dd>
                    </div>)}</dl>
                  </details>
                </section>
                <section className="history-native-detail" aria-label={t('historyStage')}>
                  <h4>{t('historyStage')}</h4>
                  <p>{t('historyApprovalBoundary')}</p>
                  <p>{t('historySource')} · <bdi>{setup.source}</bdi></p>
                  <p>{recorded(setup.start,setup.end)} · {t('historyGrain_'+setup.grain)}</p>
                  <p>{t('historyImportDateBasis')} · {t('historyImportBasis_'+(setup.dateBasis??'unknown'))}</p>
                  {preview.totals.length>0&&<p>{t('historyReconciledTotals')} {preview.totals.map(([unit,amount])=>
                    <span key={unit}> · {bdi(`${amount} ${t(unit)}`)}</span>)}</p>}
                  {preview.ready&&context.installed&&<label className="history-attestation">
                    <input type="checkbox" checked={attested} onChange={event=>setAttested(event.target.checked)}/>
                    {t('historyReconcileRequired')}
                  </label>}
                  {stageBlock&&<p className="history-hint" id={`${previewId}-stage`}>{t(stageBlock)}</p>}
                  <button className="primary" type="button" disabled={!!stageBlock||!file}
                    aria-describedby={stageBlock?`${previewId}-stage`:undefined}
                    onClick={()=>file&&void run(async()=>{
                      const result=await upload('stage',file).catch(cause=>{
                        if(cause instanceof Error&&cause.message==='historyReviewChanged'){
                          setPreview(null);setCategory(null);setAttested(false);
                          throw Error('historyReviewAgain');
                        }
                        throw cause;
                      });
                      await openBatch(result.id);
                      setContext(await request(browseUrl));setNotice('historyStaged');setImporting(false);
                    })}>{t('historyStage')}</button>
                </section>
              </section>}
            </>}
          </div>
        </fieldset>}
        {!!context.batches.length&&<section><h3>{t('historyImportVersions')}</h3>
          <div className="history-version-list">{context.batches.map(batch=><button type="button" key={batch.id} disabled={busy}
            aria-pressed={batch.id===review?.id} onClick={()=>void run(()=>openBatch(batch.id))}>
            {bdi(batch.filename)} · {t(batch.invalidatedAt?'historyInvalidated':batch.approvedAt?'historyPublished':'historyStaged')}
          </button>)}</div>
        </section>}
        {review&&<section className="history-native-detail" aria-label={t('historyApprove')}>
          <h3>{t('historyApprove')} · {bdi(review.source)}</h3>
          <p>{recorded(review.setup.start,review.setup.end)} · {t('historyGrain_'+review.setup.grain)}</p>
          <p>{t('historyImportDateBasis')} · {t('historyImportBasis_'+(review.setup.dateBasis??'unknown'))}</p>
          <ReviewRows rows={review.review} products={historyProducts} t={t}/>
          <details><summary>{t('historyProvenance')}</summary><p>{bdi(review.fileHash)}</p>
            {review.decisions.map(decision=><p key={decision.decision}>{bdi(decision.recorded_at)} · {bdi(decision.actor_id)} ·
              {t(decision.decision==='approved'?'historyPublished':'historyInvalidated')} · {decision.reason}</p>)}
          </details>
          {!context.canApprove&&<p>{t('historyApprovalPermission')}</p>}
          {context.canApprove&&!review.decisions.some(row=>row.decision==='invalidated')&&
            <fieldset disabled={busy} className="history-decision">
              <legend>{t('historyApprove')}</legend>
              <label>{t('historyApprovalReason')}<input value={reason} maxLength={500} onChange={event=>setReason(event.target.value)}/></label>
              {!reason.trim()&&<p className="history-hint">{t('historyDecisionInvalid')}</p>}
              {!review.decisions.length&&<button className="primary" type="button" disabled={!reason.trim()}
                onClick={()=>decide('approved')}>{t('historyPublish')}</button>}
              <button type="button" disabled={!reason.trim()} onClick={()=>decide('invalidated')}>{t('historyInvalidate')}</button>
            </fieldset>}
        </section>}
      </>}
    </div>}
  </details>;
}
