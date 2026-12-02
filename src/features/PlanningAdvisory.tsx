'use client';

import {useEffect, useRef, useState} from 'react';
import {formatTime,localName} from '@/components/ui';
import {OperationalMetric} from '@/components/OperationalMetrics';
import {OperationalTimeline,type TimelineBar,type TimelineRow} from '@/components/OperationalTimeline';
import {formatChangeoverDuration} from '@/utils/production-flow.mjs';
import type {Row} from '@/types';
import type {FeatureProps} from './types';
import './planning-advisory.css';

type Run={lot:string;line:string;staging:number;production:number;end:number};
type Schedule={runs:Run[];score:[string,number][];limitations:string[];
  excluded:{order:string;reason:string}[];
  occupancy:{lot:string;setup_ticks:number;scrap_quanta:number|null;physical_context:string}[];
  demand:{id:string;shipment:string|null;remaining:number;production_ready:number|null;estimated_delivery:number|null}[]};
type Decision='approve'|'reject'|'supersede';
type Review={id:string|null;revision:number|null;classification:'verified'|'limited'|'conditional';state:string};
type Report={
  status:string;recommendationClass:string|null;recommendation:string|null;verification?:string[];
  occupancyBasis?:'basic'|'advanced'|'mixed'|null;approvalBlockers?:string[];
  occupancyBindings?:{item_id:string;line_id:string;revision:number}[];
  scope:{start:string};readAt:string;
  approvedPlan:{item:string;reference:string;line:string;start:string|null;end:string|null;status:string}[];
  sourceOrders:{id:string;reference:string;eligibility:string;remaining:string;unit:string;split:string;
    allocations:{line_id:string}[];lines:{line:string;basicSeconds:number|null;eligibility:string}[]}[];
  lineEvidence:{line:string;reference:string;limitations:string[];protectedExecution?:{
    reference:string;release:number;remaining:string;unit:string
  }|null;occupancy?:{id:string;reserved:boolean;start:string|null;end:string|null}[]}[];
  excluded:{order:string;reference:string;remaining:string;unit:string;reasons:string[]}[];
  baseline:Schedule|null;optimized:Schedule|null;
  review?:Review;
};
type Props=Pick<FeatureProps,'t'|'lang'>&{factory:string;zone:string;lines:Row[];orders:Row[];focusLine:string;canEdit:boolean};
const minute=60000, orderLimit=8, lineLimit=3;
const reasons:Record<string,string>={
  active_or_previously_executed:'apsReviewProtectedRun', approved_or_protected_work:'apsReviewProtectedPlan',
  partially_executed_slice_unsupported:'apsReviewProtectedRun', open_production_execution:'apsReviewActiveUnknown',
  active_run_occupies_horizon:'apsReviewActiveUnknown', future_restart_or_transition_unverified:'apsReviewFutureContext',
  active_run_conflicts_with_reserved_work:'apsReviewActiveConflict',
  future_physical_context_blocked:'apsReviewFutureContext',unverified_customer_allocation:'apsReviewAllocation',
  customer_allocation_unverified:'apsReviewAllocation',shared_customer_allocation_conflict:'apsReviewAllocation',
  material_pool_unverified:'apsReviewMaterials', material_shortage:'apsReviewMaterials',
  no_verified_placement_context:'apsReviewNoPlacement', overdue_approved_work:'apsReviewProtectedPlan',
  line_unavailable:'apsReviewNoPlacement', open_physical_stop:'apsReviewLineStopped',
  UNKNOWN_OCCUPANCY:'apsReviewCapacity', incomplete_planning_board:'apsReviewCapacity',
  no_capability:'apsReviewNoPlacement',eligibility_or_evidence_unavailable:'apsReviewEvidenceUnavailable',
  basic_allowance_unverified:'apsBasisUnknown',prospective_occupancy:'apsBasisApprovalEvidence',
  forecast_release:'apsReviewActiveUnknown',unsupported_application_shape:'apsBasisApplicationScope',
  not_allocated_within_scope:'apsDecisionNoSlot',
};

export default function PlanningAdvisory({factory,zone,lines,orders,focusLine,canEdit,t,lang}:Props) {
  const [open,setOpen]=useState(false);
  const [selectedLines,setLines]=useState<string[]>([]);
  const [selectedOrders,setOrders]=useState<string[]>([]);
  const [report,setReport]=useState<Report|null>(null);
  const [orderSearch,setOrderSearch]=useState('');
  const [editScope,setEditScope]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [decision,setDecision]=useState<Decision|null>(null);
  const [explanation,setExplanation]=useState('');
  const [reviewError,setReviewError]=useState('');
  const [reviewBusy,setReviewBusy]=useState(false);
  const attempt=useRef<{intent:string;id:string}|null>(null);
  const cancel=useRef<AbortController|null>(null);
  useEffect(()=>()=>cancel.current?.abort(),[]);
  const eligibleLines=lines.filter(row=>!row.archived);
  const eligibleOrders=orders.filter(row=>row.status==='planned'||row.status==='active');
  const options=eligibleOrders.sort((a,b)=>Number(Boolean(a.line_id))-Number(Boolean(b.line_id))||
    String(b.code).localeCompare(String(a.code),undefined,{numeric:true}));
  const filteredOptions=options.filter(row=>String(row.code).toLowerCase().includes(orderSearch.trim().toLowerCase()));
  const availableOrders=new Set(eligibleOrders.map(row=>String(row.id)));
  const availableLines=new Set(eligibleLines.map(row=>String(row.id)));
  const selected=selectedOrders.filter(id=>availableOrders.has(id));
  const lanes=selectedLines.filter(id=>availableLines.has(id));
  const count=new Intl.NumberFormat(lang,{numberingSystem:'latn'});
  const clock=new Intl.DateTimeFormat(lang,{timeZone:zone,numberingSystem:'latn',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const duration=(value:number|undefined)=>value===undefined?t('apsReviewUnknown'):
    formatChangeoverDuration(value*60,lang)??t('apsReviewUnknown');
  const base=report?.baseline, candidate=report?.optimized;
  const score=(schedule:Schedule|null|undefined,name:string)=>schedule?.score.find(pair=>pair[0]===name)?.[1];
  const lineName=(id:string)=>String(localName(lines.find(row=>String(row.id)===id),lang)||lines.find(row=>String(row.id)===id)?.code||'');
  const orderName=(id:string)=>report?.sourceOrders.find(row=>row.id===id)?.reference??options.find(row=>String(row.id)===id)?.code??'';
  const origin=report?Date.parse(report.scope.start):0;
  const end=Math.max(1,...[...(base?.runs??[]),...(candidate?.runs??[])].map(run=>run.end),
    ...report?.lineEvidence.map(row=>row.protectedExecution?.release??0)??[]);
  const step=Math.ceil(end/4);
  const chartEnd=step*4;
  const time=(tick:number)=>formatTime(new Date(origin+tick*minute).toISOString(),lang,zone);
  const offsets=[0,step,2*step,3*step,chartEnd];
  const ticks=offsets.map(offset=>({offset,label:clock.format(origin+offset*minute)}));
  const reasonText=(items:string[])=>[...new Set(items.map(item=>t(reasons[item]??'apsReviewEvidenceUnavailable')))].join(' · ');
  const recommended=report?.recommendation==='optimized';
  const scheduleTitle=t('apsReviewCandidate')+(recommended?` · ${t('apsDecisionRecommended')}`:'');
  const chosen=report?.recommendation==='optimized'?candidate:report?.recommendation==='checked_dispatch'?base:null;
  const baseDuration=score(base,'makespan'), recommendedDuration=score(chosen,'makespan');
  const handled=(schedule:Schedule)=>JSON.stringify([
    schedule.runs.map(run=>run.lot).sort(),
    schedule.demand.map(row=>[row.id,row.remaining]).sort(([left],[right])=>String(left).localeCompare(String(right))),
  ]);
  const comparable=base&&chosen&&report?.verification?.includes('baseline')&&
    report.verification.includes(recommended?'optimized':'baseline')&&handled(base)===handled(chosen);
  const reduction=comparable&&baseDuration!==undefined&&baseDuration>0&&recommendedDuration!==undefined?
    baseDuration-recommendedDuration:undefined;
  const percentChange=reduction!==undefined&&baseDuration?
    new Intl.NumberFormat(lang,{numberingSystem:'latn',style:'percent',maximumFractionDigits:1}).format(Math.abs(reduction)/baseDuration):null;
  const review=report?.review;
  const moved=base&&chosen?chosen.runs.filter(run=>{
    const previous=base.runs.find(old=>old.lot===run.lot);
    return !previous||previous.line!==run.line||previous.staging!==run.staging;
  }).length:undefined;
  const excludedByOrder=new Map<string,Report['excluded'][number]>();
  for(const item of report?.excluded??[])excludedByOrder.set(item.order,{...item});
  for(const item of chosen?.excluded??[]){
    const order=report?.sourceOrders.find(row=>row.id===item.order);
    const prior=excludedByOrder.get(item.order);
    if(prior)prior.reasons=[...new Set([...prior.reasons,item.reason])];
    else if(order)excludedByOrder.set(order.id,{order:order.id,reference:order.reference,
      remaining:order.remaining,unit:order.unit,reasons:[item.reason]});
  }
  const excluded=[...excludedByOrder.values()];
  const protectedOrders=excluded.filter(item=>item.reasons.some(reason=>
    reason==='active_or_previously_executed'||reason==='approved_or_protected_work'||reason==='open_production_execution'));
  const otherExcluded=excluded.filter(item=>!protectedOrders.includes(item));
  const decisionBlockers=report?.approvalBlockers??[];
  const primaryWarning=decisionBlockers.includes('prospective_occupancy')?t('apsReviewEngineeringNext'):
    decisionBlockers[0]?reasonText(decisionBlockers.slice(0,1)):chosen?t('apsReviewProductionOnly'):t('apsReviewEvidenceNext');
  const comparisonTone=reduction===undefined||reduction===0?'neutral':reduction>0?'success':'warning';
  const knownScrap=chosen?.occupancy.length&&chosen.occupancy.every(row=>row.scrap_quanta!==null)?
    chosen.occupancy.reduce((total,row)=>total+(row.scrap_quanta??0),0)/1000:undefined;

  function toggle(values:string[],id:string,max:number,set:(next:string[])=>void){
    if(values.includes(id))set(values.filter(value=>value!==id));
    else if(values.length<max)set([...values,id]);
    setReport(null);
    setError('');
  }
  function resetDecision(){
    setDecision(null);setExplanation('');setReviewError('');attempt.current=null;
  }
  function reveal(event:React.SyntheticEvent<HTMLDetailsElement>){
    if(!event.currentTarget.open||open)return;
    setOpen(true);
    setLines((focusLine&&availableLines.has(focusLine)?[focusLine]:
      [...eligibleLines].sort((a,b)=>String(a.code).localeCompare(String(b.code))).slice(0,lineLimit).map(row=>String(row.id))));
    setOrders(options.slice(0,orderLimit).map(row=>String(row.id)));
  }
  async function compare(){
    if(!lanes.length||!selected.length||busy||reviewBusy)return;
    cancel.current?.abort();
    const control=new AbortController();cancel.current=control;
    setBusy(true);setError('');setReport(null);resetDecision();
    const start=Math.ceil((Date.now()+15*minute)/minute)*minute;
    try{
      const response=await fetch('/api/planning-shadow',{method:'POST',headers:{'Content-Type':'application/json'},
        signal:control.signal,body:JSON.stringify({factory,lines:lanes,orders:selected,
          start:new Date(start).toISOString(),end:new Date(start+24*60*minute).toISOString()})});
      if(!response.ok){setError(response.status===403?t('permissionError'):t('apsReviewUnavailable'));return;}
      setReport(await response.json() as Report);
      setEditScope(false);
    }catch{
      if(!control.signal.aborted)setError(t('apsReviewUnavailable'));
    }finally{if(!control.signal.aborted)setBusy(false);}
  }
  async function sendReview(operation:Decision|'read'){
    if(!review?.id||reviewBusy||operation!=='read'&&(!canEdit||explanation.trim().length<3))return;
    const payload={factory,recommendation:review.id,operation};
    const intent={...payload,expected:review.revision,explanation:explanation.trim()};
    if(operation!=='read'&&attempt.current?.intent!==JSON.stringify(intent))
      attempt.current={intent:JSON.stringify(intent),id:crypto.randomUUID()};
    setReviewBusy(true);setReviewError('');
    try{
      const response=await fetch('/api/planning-shadow/review',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(operation==='read'?payload:{...intent,request:attempt.current?.id})});
      const updated=await response.json();
      if(!response.ok){setReviewError(t(updated.error??'apsReviewUnavailable'));return;}
      setReport(current=>current?.review?.id===review.id?{...current,review:updated}:current);
      resetDecision();
    }catch{setReviewError(t('apsReviewUnavailable'));}
    finally{setReviewBusy(false);}
  }

  const offset=(value:string)=> (Date.parse(value)-origin)/minute;
  const intersects=(bar:TimelineBar)=>bar.to>0&&bar.from<chartEnd&&bar.to>bar.from;
  function scheduleBars(line:string,schedule:Schedule,tone:'conventional'|'optimized'):TimelineBar[]{
    return schedule.runs.filter(run=>run.line===line).flatMap(run=>{
      const reference=String(orderName(run.lot));
      const previous=base?.runs.find(old=>old.lot===run.lot);
      const changed=tone==='optimized'&&(!previous||previous.line!==line||previous.staging!==run.staging);
      const production:TimelineBar={id:run.lot+':'+run.production,from:run.production,to:run.end,tone,
        label:reference,changed,detail:`${reference} · ${time(run.production)} – ${time(run.end)}${changed?' · '+t('apsReviewChangedPlacement'):''}`};
      if(run.staging>=run.production)return [production];
      return [{id:run.lot+':setup:'+run.staging,from:run.staging,to:run.production,tone:'setup',
        detail:`${reference} · ${t('apsReviewSetupOccupancy')} · ${time(run.staging)} – ${time(run.production)}`},production];
    });
  }
  const timeline=report&&base?report.lineEvidence.map(line=>{
    const hold=line.protectedExecution;
    const protectedBars:TimelineBar[]=hold?[{id:hold.reference,from:0,to:hold.release,tone:'protected',label:hold.reference,
      detail:`${t('apsReviewProtectedRun')} · ${hold.reference} · ${t('apsReviewForecastRelease')} ${time(hold.release)}`}]:[];
    const maintenanceBars:TimelineBar[]=(line.occupancy??[]).flatMap(row=>row.reserved&&row.start&&row.end?
      [{id:row.id,from:offset(row.start),to:offset(row.end),tone:'maintenance' as const,
        detail:`${t('maintenance')} · ${formatTime(row.start,lang,zone)} – ${formatTime(row.end,lang,zone)}`}]:[]).filter(intersects);
    const approved:TimelineBar[]=report.approvedPlan.flatMap(row=>row.line===line.line&&row.start&&row.end?
      [{id:row.item,from:offset(row.start),to:offset(row.end),tone:'approved' as const,label:row.reference,
        detail:`${row.reference} · ${formatTime(row.start,lang,zone)} – ${formatTime(row.end,lang,zone)}`}]:[]).filter(intersects);
    const rows:TimelineRow[]=[
      {id:'approved',label:t('apsReviewApproved'),bars:approved,empty:approved.length?undefined:t('apsReviewNoApproved')},
      {id:'conventional',label:t('apsReviewDispatch')+(!recommended?` · ${t('apsDecisionRecommended')}`:''),bars:scheduleBars(line.line,base,'conventional')},
    ];
    if(candidate)rows.push({id:'optimized',label:scheduleTitle,bars:scheduleBars(line.line,candidate,'optimized')});
    if(hold)rows.unshift({id:'protected',label:t('apsReviewProtectedRun'),bars:protectedBars});
    if(maintenanceBars.length)rows.unshift({id:'maintenance',label:t('maintenance'),bars:maintenanceBars});
    return {id:line.line,label:(lineName(line.line)||line.reference)+(lineName(line.line)&&line.reference?' · '+line.reference:''),rows};
  }):[];
  const usedTones=new Set(timeline.flatMap(group=>group.rows.flatMap(row=>row.bars.map(bar=>bar.tone))));
  const legend=[
    {tone:'approved',label:t('apsReviewApproved')},{tone:'conventional',label:t('apsReviewDispatch')},
    {tone:'optimized',label:t('apsReviewCandidate')},{tone:'protected',label:t('apsReviewProtectedRun')},
    {tone:'maintenance',label:t('maintenance')},{tone:'setup',label:t('apsReviewSetupOccupancy')},
  ] as const;
  if(!eligibleLines.length||!eligibleOrders.length)return null;
  return <details className="planning-support aps-review" onToggle={reveal}>
    <summary>{t('apsReviewTitle')}</summary>
    <div className="aps-review-content">
      <div className="aps-review-toolbar">
        <span className="aps-review-count"><bdi dir="ltr">{count.format(lanes.length)}/{lineLimit}</bdi> {t('productionLines')}</span>
        <span className="aps-review-count"><bdi dir="ltr">{count.format(selected.length)}/{orderLimit}</bdi> {t('apsReviewOrders')}</span>
        {report&&<button type="button" aria-controls="aps-review-scope-options" aria-expanded={editScope}
          disabled={busy||reviewBusy} onClick={()=>setEditScope(current=>!current)}>{t(editScope?'close':'apsReviewEditScope')}</button>}
        <button className="primary" type="button" onClick={()=>void compare()} disabled={!lanes.length||!selected.length||busy||reviewBusy}>
          {t(busy?'apsReviewComparing':'apsReviewRun')}</button>
      </div>
      <section id="aps-review-scope-options" className="aps-review-settings" aria-labelledby="aps-review-scope"
        hidden={!!report&&!editScope}>
        <h3 id="aps-review-scope">{t('apsReviewSelect')}</h3>
        <div className="aps-review-picks">
          <fieldset disabled={busy||reviewBusy}><legend>{t('productionLines')}</legend>
            <div className="aps-review-options">{eligibleLines.map(row=>{
              const id=String(row.id);return <label className="aps-review-option" key={id}><input type="checkbox" checked={lanes.includes(id)}
                disabled={!lanes.includes(id)&&lanes.length>=lineLimit}
                onChange={()=>toggle(lanes,id,lineLimit,setLines)}/><span>{lineName(id)} <bdi>{String(row.code??'')}</bdi></span></label>;
            })}
            </div>
          </fieldset>
          <fieldset disabled={busy||reviewBusy}><legend>{t('apsReviewOrders')}</legend>
            <label className="aps-review-search">{t('search')}<input type="search" value={orderSearch}
              onChange={event=>setOrderSearch(event.target.value)}/></label>
            <div className="aps-review-options">{filteredOptions.map(row=>{
              const id=String(row.id);return <label className="aps-review-option" key={id}><input type="checkbox" checked={selected.includes(id)}
                disabled={!selected.includes(id)&&selected.length>=orderLimit}
                onChange={()=>toggle(selected,id,orderLimit,setOrders)}/><bdi>{String(row.code)}</bdi></label>;
            })}{!filteredOptions.length&&<p>{t('noResults')}</p>}</div>
          </fieldset>
        </div>
      </section>
      {busy&&<p role="status">{t('apsReviewComparing')}</p>}
      {error&&<p role="alert" className="planning-warning-banner">{error}</p>}
      {report&&<div className="aps-review-result">
        <div className="aps-review-banner" role="status" data-tone={!chosen||report.recommendationClass==='conditional'?'warning':'info'}>
          <div className="aps-review-banner-head">
            <strong>{t(!chosen?'apsReviewWithheld':report.recommendationClass==='conditional'?
              'apsReviewConditional':'apsReviewAdvisory')}</strong>
            {report.occupancyBasis&&<span>{t(report.occupancyBasis==='basic'?'apsBasisBasic':
              report.occupancyBasis==='advanced'?'apsBasisAdvanced':'apsBasisMixed')}</span>}
          </div>
          <span>{primaryWarning}</span>
        </div>
        {base&&<dl className="fl-operational-metrics aps-review-metrics">
          <OperationalMetric label={t('apsReviewDispatch')} value={duration(baseDuration)} unknown={baseDuration===undefined}/>
          <OperationalMetric label={t('apsReviewRecommendedDuration')} value={duration(recommendedDuration)}
            unknown={recommendedDuration===undefined} tone={reduction!==undefined&&reduction>0?'info':'neutral'}/>
          <OperationalMetric label={t(reduction!==undefined&&reduction<0?'apsReviewAdditionalTime':'apsReviewTimeSaved')}
            value={duration(reduction===undefined?undefined:Math.abs(reduction))} unknown={reduction===undefined}
            tone={comparisonTone} detail={reduction===undefined?t('apsReviewNotComparable'):undefined}/>
          <OperationalMetric label={t(reduction!==undefined&&reduction<0?'apsReviewIncreasePercent':'apsReviewImprovementPercent')}
            value={percentChange??t('apsReviewUnknown')} unknown={percentChange===null} tone={comparisonTone}
            detail={reduction===0?t('apsReviewNoImprovement'):undefined}/>
        </dl>}
        <div className="aps-review-impact">
          {chosen&&<div className="aps-review-toolbar">
            <span>{t('productionLines')} <bdi dir="ltr">{count.format(new Set(chosen.runs.map(run=>run.line)).size)}</bdi></span>
            <span>{t('apsReviewChangedRuns')} <bdi dir="ltr">{moved===undefined?t('apsReviewUnknown'):count.format(moved)}</bdi></span>
          </div>}
          <details className="aps-review-exclusions">
            <summary>{t('apsReviewExcluded')} <bdi dir="ltr">{count.format(excluded.length)}</bdi></summary>
            {([[t('apsReviewProtectedExcluded'),protectedOrders],[t('apsReviewOtherExcluded'),otherExcluded]] as const)
              .map(([label,items])=>items.length>0&&<section key={label}><h3>{label}</h3><ul>{items.map(order=>
                <li key={order.order}><strong><bdi>{order.reference}</bdi></strong>
                  <bdi dir="ltr">{order.remaining} {t(order.unit)}</bdi>
                  <span>{reasonText(order.reasons)}</span></li>)}</ul></section>)}
            {!excluded.length&&<p>{t('apsReviewNoExcluded')}</p>}
          </details>
        </div>
        {base&&<OperationalTimeline key={report.readAt} title={t('apsReviewTimeline')}
          axisDirection={t('apsTimelineEarlierLater')} extent={chartEnd}
          legendNote={timeline.some(group=>group.rows.some(row=>row.bars.some(bar=>bar.changed)))?t('apsReviewChangedLegend'):undefined}
          ticks={ticks} groups={timeline} legend={legend.filter(entry=>usedTones.has(entry.tone))}/>}
        {review&&<div className="aps-review-decision">
          <div className="aps-review-toolbar">
            <strong>{t(review.state==='presented'?(review.classification==='conditional'?'apsDecisionConditional':
              review.classification==='limited'?'apsDecisionLimited':'apsDecisionEligible'):
              review.state==='approved'?'apsDecisionApproved':review.state==='rejected'?'apsDecisionRejected':
              review.state==='superseded'?'apsDecisionSuperseded':review.state==='applied'?'apsDecisionApplied':'apsDecisionChanged')}</strong>
            <span>{t(review.id?'apsDecisionApplyPending':'apsDecisionUnavailable')}</span>
          </div>
          {review.id&&canEdit&&<div className="aps-review-toolbar">
            {review.state==='presented'&&<>
              {review.classification!=='conditional'&&<button type="button" disabled={reviewBusy} onClick={()=>setDecision('approve')}>{t('apsDecisionApprove')}</button>}
              <button type="button" disabled={reviewBusy} onClick={()=>setDecision('reject')}>{t('apsDecisionReject')}</button>
            </>}
            {review.state==='approved'&&<button type="button" disabled={reviewBusy} onClick={()=>setDecision('supersede')}>{t('apsDecisionSupersede')}</button>}
            <button type="button" disabled={reviewBusy} onClick={()=>void sendReview('read')}>{t('apsDecisionRefresh')}</button>
          </div>}
          {decision&&<form className="aps-review-decision" onSubmit={event=>{event.preventDefault();void sendReview(decision);}}>
            <label>{t('apsDecisionReason')}<textarea required minLength={3} maxLength={240} rows={2} value={explanation}
              onChange={event=>setExplanation(event.target.value)} disabled={reviewBusy}/></label>
            <div className="aps-review-toolbar">
              <button className="primary" disabled={reviewBusy||explanation.trim().length<3}>
                {t(decision==='approve'?'apsDecisionApprove':decision==='reject'?'apsDecisionReject':'apsDecisionSupersede')}
              </button>
              <button type="button" disabled={reviewBusy} onClick={resetDecision}>{t('cancel')}</button>
            </div>
          </form>}
          {reviewError&&<span role="alert" className="planning-warning-banner">{reviewError}</span>}
        </div>}
        <details className="aps-review-settings">
          <summary>{t('apsReviewEvidence')}</summary>
          <div className="aps-review-evidence">
            <section><h3>{t('apsReviewApproved')}</h3>
              {report.approvedPlan.length?report.approvedPlan.map(item=><p key={item.item}><bdi>{item.reference}</bdi>
                {' · '}{lineName(item.line)}{' · '}{item.start?formatTime(item.start,lang,zone):t('apsReviewUnknown')}</p>):
                <p>{t('apsReviewNoApproved')}</p>}
            </section>
            <section><h3>{t('apsReviewProductionReady')}</h3>
              {chosen?.runs.map(run=>{
                const evidence=report.sourceOrders.find(order=>order.id===run.lot)?.lines
                  ?.find(line=>line.line===run.line);
                const assumption=report.occupancyBindings?.find(row=>row.item_id===run.lot&&row.line_id===run.line);
                return <p key={run.lot}><bdi>{orderName(run.lot)}</bdi>{' · '}{lineName(run.line)}
                  {' · '}<bdi dir="ltr">{time(run.end)}</bdi>
                  {evidence&&<><br/><small>{t('apsDecisionBasicAllowance')}{' · '}
                    <bdi dir="ltr">{duration(evidence.basicSeconds===null?undefined:evidence.basicSeconds/60)}</bdi>
                    {assumption?' · '+t('apsBasisEngineeringAssumption')+' '+count.format(assumption.revision):
                      evidence.eligibility==='conditional'?' · '+t('apsReviewFutureContext'):null}</small></>}
                </p>;
              })}
              <p>{t('apsReviewDeliveryUnknown')}</p>
              {!!chosen?.demand.some(row=>row.shipment&&row.remaining>0)&&<p>{t('apsReviewShipmentOpen')}</p>}
            </section>
            <section><h3>{t('apsReviewLimitations')}</h3>
              {decisionBlockers.length>0&&<p>{reasonText(decisionBlockers)}</p>}
              {report.lineEvidence.filter(line=>line.limitations.length).map(line=><p key={line.line}>
                {lineName(line.line)||line.reference} · {reasonText(line.limitations)}</p>)}
              {!chosen&&<p>{t('apsReviewEvidenceUnavailable')}</p>}
            </section>
            <section><h3>{t('apsReviewVerification')}</h3>
              <p>{t(report.status==='optimal'?'apsReviewOptimal':report.status==='feasible'?'apsReviewFeasible':
                base?'apsDecisionDispatchRetained':'apsReviewWithheld')}</p>
              {base&&<>
                <p>{t('apsDecisionPlanMoves')} · <bdi dir="ltr">{score(base,'plan_changes')??t('apsReviewUnknown')} → {score(chosen,'plan_changes')??t('apsReviewUnknown')}</bdi></p>
                <p>{t('apsReviewSetupCovered')} · <bdi dir="ltr">{duration(score(base,'setup_ticks'))} → {duration(score(chosen,'setup_ticks'))}</bdi></p>
              </>}
              {!!report.verification?.length&&<p>{t('apsReviewChecked')}</p>}
              <p>{t('apsReviewScrap')} · {knownScrap===undefined?t('apsReviewUnknown'):`${count.format(knownScrap)} ${t('kg')}`}</p>
              <p>{t('apsReviewReadAt')} · <bdi>{formatTime(report.readAt,lang,zone)}</bdi></p>
            </section>
          </div>
        </details>
      </div>}
    </div>
  </details>;
}
