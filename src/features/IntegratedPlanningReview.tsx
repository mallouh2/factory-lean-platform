'use client';

import {useEffect,useRef,useState} from 'react';
import {OperationalMetric} from '@/components/OperationalMetrics';
import {OperationalTimeline,type TimelineTone} from '@/components/OperationalTimeline';
import {localName} from '@/components/ui';
import {formatDuration} from '@/utils/production-flow.mjs';
import type {Row,Translate} from '@/types';
import type {FeatureProps} from './types';
import './planning-advisory.css';
import './integrated-planning-review.css';

const cases=['sequence','combine','recovery','rework','delivery','material','maintenance','warehouse',
  'budget','optional','unsupported-demand','expiry','shared','missing','stale'];
type Props=Pick<FeatureProps,'t'|'lang'>&{factory:string;products:Row[];canFinance:boolean};
type Metric={key:string;unit:string;reference:string|null;alternative:string|null;delta:string|null};
type Bar={id:string;line:string;fromMinute:number;toMinute:number};
type Report={
  mode:'live'|'controlled';state:string;evidence:string;reason:string;primary?:string;
  coverage?:{outstanding:string|null;physical:string|null;incoming:string|null;unresolved:string|null;net:string|null;unit:string|null};
  metrics:Metric[];blockers?:string[];checks?:string[];preferred?:string;preferredQuantity?:string;
  recovered?:string;replacement?:string;schedule?:{reference:Bar[];alternative:Bar[]};
};

function label(t:Translate,key:string) {
  const translation=t('smartReview.'+key);
  return translation==='smartReview.'+key?t('smartReview.unknown'):translation;
}

function Schedule({schedule,t,lang}:{schedule:NonNullable<Report['schedule']>}&Pick<Props,'t'|'lang'>) {
  const extent=Math.max(1,...Object.values(schedule).flat().map(bar=>bar.toMinute));
  const lines=[...new Set(Object.values(schedule).flat().map(bar=>bar.line))].sort();
  const legend=[{tone:'conventional',label:t('smartReview.reference')},{tone:'optimized',label:t('smartReview.alternative')}] as const;
  return <OperationalTimeline compact title={t('smartReview.timeline')} extent={extent}
    axisDirection={t('smartReview.elapsed')} legend={[...legend]}
    ticks={[0,...new Set([Math.round(extent/3),Math.round(extent*2/3),extent])].map(offset=>({offset,label:formatDuration(offset,lang)}))}
    groups={(['reference','alternative'] as const).map((side,index)=>({
      id:side,label:legend[index].label,rows:lines.map(line=>({id:line,label:line,bars:schedule[side].filter(bar=>bar.line===line)
        .map(bar=>({id:bar.id,from:bar.fromMinute,to:bar.toMinute,label:bar.id,tone:legend[index].tone as TimelineTone,
          detail:`${bar.id} · ${line} · ${formatDuration(bar.fromMinute,lang)} – ${formatDuration(bar.toMinute,lang)}`}))}))
    }))}/>;
}

export default function IntegratedPlanningReview({factory,products,canFinance,t,lang}:Props) {
  const choices=products.filter(product=>!product.archived&&product.stage==='finished');
  const [product,setProduct]=useState(()=>String(choices.find(item=>item.code==='APS1B-PIPE')?.id??choices[0]?.id??''));
  const [scenario,setScenario]=useState('live');
  const [report,setReport]=useState<Report|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const panel=useRef<HTMLDetailsElement>(null);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>{
    const linked=new URLSearchParams(window.location.search).get('smartReview');
    if(linked&&(linked==='live'||cases.includes(linked))) {
      setScenario(linked==='budget'&&!canFinance?'live':linked);
      if(panel.current) panel.current.open=true;
    }
    return ()=>pending.current?.abort();
  },[canFinance]);

  function clear() {
    pending.current?.abort();
    setBusy(false);
    setReport(null);
    setError('');
  }

  async function compare() {
    const prior=scenario==='live'?report?.evidence:undefined;
    clear();
    const controller=new AbortController();
    pending.current=controller;
    const query=new URLSearchParams({factory,case:scenario});
    if(scenario==='live') query.set('product',product);
    if(prior) query.set('expected',prior);
    setBusy(true);
    try {
      const response=await fetch('/api/planning-integrated-review?'+query,{signal:controller.signal,cache:'no-store'});
      const data=await response.json();
      if(controller.signal.aborted) return;
      if(response.ok) setReport(data);
      else setError(data.error);
    } catch {
      if(!controller.signal.aborted) setError('smartReviewUnavailable');
    } finally {
      if(!controller.signal.aborted) setBusy(false);
    }
  }

  function amount(value:string|null,unit:string) {
    if(value===null) return '—';
    if(unit==='minutes') return formatDuration(Number(value),lang);
    const key=unit==='m'?'meter':unit;
    const suffix=unit==='count'?'':['meter','kg','positions'].includes(key)?label(t,key):unit;
    return [value,suffix].filter(Boolean).join(' ');
  }

  const coverage=report?.coverage;
  const primary=report?.metrics.find(metric=>metric.key===report.primary);
  const max=Math.max(Number(primary?.reference??0),Number(primary?.alternative??0));
  const comparable=report?.state==='comparable';
  return <details ref={panel} id="smart-planning-review" className="aps-review integrated-planning-review">
    <summary>{t('smartReview.title')}</summary>
    <div className="aps-review-content">
      <div className="aps-review-toolbar integrated-review-controls">
        <label>{t('smartReview.case')}<select value={scenario} onChange={event=>{clear();setScenario(event.target.value);}}>
          <option value="live">{t('smartReview.live')}</option>
          <optgroup label={t('smartReview.controlled')}>
            {cases.filter(id=>id!=='budget'||canFinance).map(id=><option key={id} value={id}>{label(t,id)}</option>)}
          </optgroup>
        </select></label>
        {scenario==='live'&&<label>{t('product')}<select value={product} onChange={event=>{clear();setProduct(event.target.value);}}>
          <option value="" disabled>{t('selectProduct')}</option>
          {choices.map(item=><option key={String(item.id)} value={String(item.id)}>{localName(item,lang)} · {String(item.code)}</option>)}
        </select></label>}
        <button className="primary" type="button" onClick={compare} disabled={busy||(scenario==='live'&&!product)}>
          {t(busy?'smartReview.loading':report&&scenario==='live'?'smartReview.refresh':
            scenario==='live'?'smartReview.viewCoverage':'smartReview.compare')}
        </button>
      </div>
      {error&&<p role="alert" className="aps-review-banner" data-tone="warning">{t(error)}</p>}
      {report&&<div className="aps-review-result integrated-review-result" aria-live="polite" data-state={report.state}>
        <div className="aps-review-banner" data-tone={comparable?'info':'warning'}>
          <strong>{label(t,report.mode==='live'?'live-evidence':report.state)}</strong>
          {report.mode==='controlled'&&<span>{t('smartReview.expected')}</span>}
          {report.preferred&&<span>{t('smartReview.preferred')} {label(t,report.preferred)}</span>}
          {report.reason==='checked-schedule'&&<span>{t('smartReview.checked-schedule')}</span>}
          {report.reason==='combined'&&<span>{t('smartReview.combined-schedule')}</span>}
          {report.reason==='delivery-priority'&&<span>{t('smartReview.delivery-priority')}</span>}
          {report.preferredQuantity&&<span>{t('smartReview.supportedQuantity')} <bdi dir="ltr">{amount(report.preferredQuantity,'meter')}</bdi></span>}
          {report.blockers?.filter(Boolean).map(key=><span key={key}>{label(t,key)}</span>)}
        </div>
        {coverage&&<dl className="fl-operational-metrics">
          {(['outstanding','physical','incoming','unresolved','net'] as const).map(key=><OperationalMetric
            key={key} label={label(t,key)} value={amount(coverage[key],coverage.unit??'count')} unknown={coverage[key]===null}/>)}
        </dl>}
        {primary&&comparable&&<div className="integrated-review-comparison" data-key={primary.key}>
          <strong>{label(t,primary.key==='material'?'rawMaterial':primary.key)}</strong>
          {(['reference','alternative'] as const).map(side=><div className="integrated-review-bar" key={side}>
            <span>{label(t,side)}</span>
            <span className="integrated-review-track" aria-hidden="true">
              <i data-side={side} data-worse={side==='alternative'&&Number(primary.delta)<0}
                style={{inlineSize:(max?Number(primary[side])*100/max:0)+'%'}}/>
            </span>
            <bdi dir="ltr">{amount(primary[side],primary.unit)}</bdi>
          </div>)}
        </div>}
        {report.schedule&&<details className="integrated-review-detail">
          <summary>{t('smartReview.schedule')}</summary>
          <Schedule key={report.evidence} schedule={report.schedule} t={t} lang={lang}/>
        </details>}
        {report.mode==='controlled'&&<details className="integrated-review-detail">
          <summary>{t('smartReview.evidence')}</summary>
          {report.metrics.some(metric=>metric.reference!==null||metric.alternative!==null)&&
            <div className="integrated-review-table" role="region" aria-label={t('smartReview.evidence')} tabIndex={0}>
              <table><thead><tr>{['metric','reference','alternative','difference'].map(key=><th key={key} scope="col">{label(t,key)}</th>)}</tr></thead>
                <tbody>{report.metrics.filter(metric=>metric.reference!==null||metric.alternative!==null).map(metric=><tr key={metric.key}>
                  <th scope="row">{label(t,metric.key==='material'?'rawMaterial':metric.key)}</th>
                  {([metric.reference,metric.alternative,metric.delta]).map((value,i)=><td key={i}>
                    <bdi dir="ltr">{i===2&&value!==null&&Number(value)<0?'−'+amount(value.slice(1),metric.unit):amount(value,metric.unit)}</bdi>
                  </td>)}
                </tr>)}</tbody>
              </table>
            </div>}
          {(report.recovered!=null||report.replacement!=null)&&<p>{t('smartReview.recovered')} <bdi>{amount(report.recovered??null,'meter')}</bdi>
            {' · '}{t('smartReview.replacement')} <bdi>{amount(report.replacement??null,'meter')}</bdi></p>}
          <p>{t('smartReview.measurement')}</p>
          <ul>{report.checks?.map(key=><li key={key}>{label(t,key)}</li>)}</ul>
          <small>{t('smartReview.source')} <bdi title={report.evidence}>{report.evidence.slice(0,12)}</bdi></small>
        </details>}
      </div>}
    </div>
  </details>;
}
