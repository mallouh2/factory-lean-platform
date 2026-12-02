'use client';

import {useState} from 'react';
import Link from 'next/link';
import {Field} from '@/components/ui';
import {OperationalTimeline} from '@/components/OperationalTimeline';
import {formatChangeoverDuration} from '@/utils/production-flow.mjs';
import en from '@/locales/en.json';
import ar from '@/locales/ar.json';
import {ChangeoverMatrixPanel,PlanningChangeoverAdvisoryPanel,RestartPlanningSummary,
  type Advice,type ChangeoverMatrixRow,type PlanningAdvice,type RestartAdvice} from './ChangeoverAdvisory';

const profiles = {
  plain: ['White pipe', 'أنبوب أبيض',1],
  dark: ['Black pipe', 'أنبوب أسود',2],
  wide: ['Large pipe', 'أنبوب كبير',1],
  short: ['Short pipe', 'أنبوب قصير',1],
} as const;
function option(id:string,before:keyof typeof profiles,after:keyof typeof profiles,time:Advice,scrap:Advice):ChangeoverMatrixRow {
  return {id,before_name:profiles[before][0],before_name_ar:profiles[before][1],after_name:profiles[after][0],after_name_ar:profiles[after][1],
    before_version:profiles[before][2],after_version:profiles[after][2],equipment_revision:'DEMO-TOOL-A',epoch:'DEMO-01',advice:{time,scrap}};
}
const known=(value:string,unit:'s'|'kg',source:'learned'|'engineering'):Advice=>({state:'active',value,unit,source});
const withheld=(reason:string):Advice=>({state:'withheld',reason});
// UI examples are deliberately separate from the API, learning worker and database.
const rows=[
  option('white-black','plain','dark',known('180','s','engineering'),known('0.75','kg','learned')),
  option('black-white','dark','plain',known('240','s','learned'),withheld('unknown')),
  option('white-large','plain','wide',withheld('unknown'),known('1.2','kg','learned')),
  option('white-short','plain','short',known('0','s','engineering'),withheld('awaitingQualification')),
  option('large-black','wide','dark',withheld('invalidated'),withheld('unknown')),
  option('short-black','short','dark',withheld('awaitingQualification'),withheld('awaitingQualification')),
];
const line='demo-line',start='2026-12-01T06:00:00.000Z';
const planningCases=[
  {key:'changeoverDemoBoth',advice:'resolved',row:0,baseline:300},
  {key:'changeoverDemoTimeOnly',advice:'resolved',row:1,baseline:300},
  {key:'changeoverDemoScrapOnly',advice:'resolved',row:2,baseline:300},
  {key:'changeoverDemoZero',advice:'resolved',row:3,baseline:300},
  {key:'changeoverDemoInvalidated',advice:'resolved',row:4,baseline:300},
  {key:'changeoverNoQualifiedEvidence',advice:'resolved',row:5,baseline:300},
  {key:'changeoverDemoDisabled',advice:'outsidePilot',enabled:false,baseline:300},
  {key:'changeoverDemoOutside',advice:'outsidePilot',baseline:300},
  {key:'changeoverDemoMissing',advice:'configurationUnverified',baseline:null},
];
// The two physical intervals below are the verified controlled example from the
// reference calculations. An elapsed-to-stability estimate is a separate value.
const overlapActivities=[
  {id:'restart',from:0,to:720,tone:'restart',label:'restartBlocked'},
  {id:'changeover',from:300,to:840,tone:'setup',label:'changeoverPlanningTime'},
] as const;
const restartBlocked=overlapActivities[0].to-overlapActivities[0].from;
const changeoverBlocked=overlapActivities[1].to-overlapActivities[1].from;
const overlapStart=Math.max(...overlapActivities.map(activity=>activity.from));
const overlapEnd=Math.min(...overlapActivities.map(activity=>activity.to));
const overlapSeconds=Math.max(0,overlapEnd-overlapStart);
const uniqueOccupancy=restartBlocked+changeoverBlocked-overlapSeconds;
const extent=Math.max(...overlapActivities.map(activity=>activity.to));
const restartCases:Array<{label:string;advice:RestartAdvice}>=[
  {label:'restartDemoInitial',advice:{state:'confirmedStartup',capacitySource:'basic',basicSeconds:'160'}},
  {label:'restartDemoProlonged',advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',stopDurationSeconds:'7200',
    metrics:{elapsed_to_stability:{value:'105',source:'learned'},line_blocked:{value:'60',source:'engineering'}}}},
  {label:'restartDemoMaintenance',advice:{state:'maintenanceHold',capacitySource:'basic',basicSeconds:'160'}},
  {label:'restartDemoBreakdown',advice:{state:'physicalStopOpen',capacitySource:'basic'}},
  {label:'restartDemoSameProduct',advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',predecessor:'DEMO-02',
    metrics:{line_blocked:{value:'36',source:'learned'}}}},
  {label:'restartDemoContinuous',advice:{state:'continuousCurrentRun',capacitySource:'basic',basicSeconds:'0'}},
  {label:'restartDemoOverlap',advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',
    metrics:{elapsed_to_stability:{value:'900',source:'engineering'},line_blocked:{value:String(restartBlocked),source:'learned'}}}},
  {label:'restartDemoPartial',advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',
    metrics:{scrap:{value:'0.1250001',source:'learned'}},readiness:{line_blocked:'approvedPolicyRequired'}}},
  {label:'restartDemoZero',advice:{state:'observedRestart',capacitySource:'basic',
    metrics:{scrap:{value:'0',source:'engineering'}}}},
  {label:'restartDemoCorrection',advice:{state:'restartEvidenceIncomplete',capacitySource:'basic',basicSeconds:'160',
    readiness:{elapsed_to_stability:'reassessmentRequired',line_blocked:'reassessmentRequired'}}},
  {label:'restartDemoConflict',advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',
    conflict:{reason:'blockedExceedsElapsed'},metrics:{scrap:{value:'0.1250001',source:'learned'}}}},
];
// Walkthrough snapshots illustrate the connected rollback exercise. They
// never enter the operational request, learning, or adoption paths.
const restartWalkthrough:Array<{label:string;note:string;advice:RestartAdvice}>=[
  {label:'restartWalkthroughEvidence',note:'restartWalkthroughEvidenceNote',
    advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',stopDurationSeconds:'420',
      readiness:{elapsed_to_stability:'qualifiedEstimateRequired',line_blocked:'qualifiedEstimateRequired',scrap:'qualifiedEstimateRequired'}}},
  {label:'restartWalkthroughReady',note:'restartWalkthroughReadyNote',
    advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',
      readiness:{elapsed_to_stability:'readyForEngineeringReview',line_blocked:'readyForEngineeringReview',scrap:'readyForEngineeringReview'}}},
  {label:'restartWalkthroughAdoption',note:'restartWalkthroughAdoptionNote',
    advice:{state:'observedRestart',capacitySource:'basic',basicSeconds:'160',
      metrics:{scrap:{value:'0.1250001',source:'learned'}}}},
  {label:'restartWalkthroughCorrection',note:'restartWalkthroughCorrectionNote',
    advice:{state:'restartEvidenceIncomplete',capacitySource:'basic',basicSeconds:'160',
      readiness:{scrap:'reassessmentRequired'}}},
];

export default function ChangeoverDemo({lang,view,walkthrough=false}:{lang:'en'|'ar';view:'matrix'|'planning'|'restart';walkthrough?:boolean}) {
  const [selected,setSelected]=useState(0);
  const [restartCase,setRestartCase]=useState(walkthrough?restartCases.length:0);
  const walkthroughStep=restartWalkthrough[restartCase-restartCases.length];
  const restartExample=walkthroughStep??restartCases[restartCase];
  const messages:Record<string,string>=lang==='ar'?ar:en;
  const t=(key:string)=>messages[key]??key;
  const duration=(seconds:number)=>formatChangeoverDuration(seconds,lang,true)??'';
  const useMinutes=[restartBlocked,changeoverBlocked,overlapSeconds].every(seconds=>seconds%60===0);
  const operand=(seconds:number)=>useMinutes?seconds/60:duration(seconds);
  const occupancyRows=overlapActivities.map(activity=>({id:activity.id,label:t(activity.label),bars:[{
    ...activity,label:duration(activity.to-activity.from),
    detail:`${t(activity.label)} · ${duration(activity.from)} – ${duration(activity.to)}`,
  }]}));
  const example=planningCases[selected];
  const data:PlanningAdvice={available:true,planningEnabled:example.enabled??true,advisory:{
    state:example.advice,line,planned_start:start,predecessor:'DEMO-01',successor:'DEMO-02',
    estimates:example.row===undefined?undefined:rows[example.row].advice,
  }};
  const href=(panel:string,locale=lang)=>`/aps-changeover-demo?view=${panel}&lang=${locale}`;
  return <main className="changeover-demo" lang={lang} dir={lang==='ar'?'rtl':'ltr'}>
    <header>
      <strong>{t('changeoverDemoLabel')}</strong>
      <h1>{t(view==='matrix'?'changeoverMatrix':view==='restart'?'restartPlanningTitle':'changeoverAdvisoryTitle')}</h1>
      <p>{t('changeoverDemoIsolation')}</p>
    </header>
    <nav aria-label={t('changeoverDemoLabel')}>
      <Link href={href('matrix')} aria-current={view==='matrix'?'page':undefined}>{t('changeoverDemoMatrix')}</Link>
      <Link href={href('planning')} aria-current={view==='planning'?'page':undefined}>{t('changeoverDemoPlanning')}</Link>
      <Link href={href('restart')} aria-current={view==='restart'?'page':undefined}>{t('restartPlanningTitle')}</Link>
      <Link href={href(view,lang==='ar'?'en':'ar')}>{lang==='ar'?'English':'العربية'}</Link>
    </nav>
    <section className="changeover-demo-panel">
      {view==='matrix'?<ChangeoverMatrixPanel {...{rows,lang,t}} pilotConfigured/>:view==='restart'?<>
        <Field label={t('changeoverDemoCase')}><select value={restartCase} onChange={event=>setRestartCase(Number(event.target.value))}>
          {restartCases.map((item,index)=><option key={item.label} value={index}>{t(item.label)}</option>)}
          <optgroup label={t('restartWalkthroughTitle')}>
            {restartWalkthrough.map((item,index)=><option key={item.label} value={restartCases.length+index}>{t(item.label)}</option>)}
          </optgroup>
        </select></Field>
        {walkthroughStep&&<p>{t(walkthroughStep.note)}</p>}
        <RestartPlanningSummary key={restartCase} advice={restartExample.advice} {...{t,lang}}/>
        {restartExample.label==='restartDemoOverlap'&&<OperationalTimeline title={t('restartOverlapTitle')} axisDirection={t('apsTimelineEarlierLater')}
          summary={<div className="restart-occupancy-total">
            <div><strong>{t('restartUniqueOccupancy')}</strong> <bdi dir="ltr">{duration(uniqueOccupancy)}</bdi></div>
            <bdi dir="ltr">{operand(restartBlocked)} + {operand(changeoverBlocked)} − {operand(overlapSeconds)} = {duration(uniqueOccupancy)}</bdi>
          </div>} compact extent={extent}
          ticks={[0,.25,.5,.75,1].map(fraction=>({offset:fraction*extent,label:formatChangeoverDuration(fraction*extent,lang)??''}))}
          legend={[{tone:'restart',label:t('restartBlocked')},{tone:'setup',label:t('changeoverPlanningTime')},{tone:'overlap',label:t('restartSharedOccupancy')}]}
          groups={[{id:'demo',rows:[...occupancyRows,
            {id:'shared',label:t('restartSharedOccupancy'),bars:[{id:'shared',from:overlapStart,to:overlapEnd,tone:'overlap',
              label:duration(overlapSeconds),detail:`${t('restartSharedOccupancy')} · ${duration(overlapSeconds)}`}]},
          ]}]}/>}
      </>:<>
        <Field label={t('changeoverDemoCase')}><select value={selected} onChange={event=>setSelected(Number(event.target.value))}>
          {planningCases.map((item,index)=><option key={item.key} value={index}>{t(item.key)}</option>)}
        </select></Field>
        <PlanningChangeoverAdvisoryPanel key={selected} {...{data,line,start,lang,t}} baseline={example.baseline}/>
      </>}
    </section>
  </main>;
}
