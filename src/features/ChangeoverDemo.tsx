'use client';

import {useState} from 'react';
import Link from 'next/link';
import {Field} from '@/components/ui';
import en from '@/locales/en.json';
import ar from '@/locales/ar.json';
import {ChangeoverMatrixPanel,PlanningChangeoverAdvisoryPanel,type Advice,type ChangeoverMatrixRow,type PlanningAdvice} from './ChangeoverAdvisory';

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

export default function ChangeoverDemo({lang,view}:{lang:'en'|'ar';view:'matrix'|'planning'}) {
  const [selected,setSelected]=useState(0);
  const messages:Record<string,string>=lang==='ar'?ar:en;
  const t=(key:string)=>messages[key]??key;
  const example=planningCases[selected];
  const data:PlanningAdvice={available:true,planningEnabled:example.enabled??true,advisory:{
    state:example.advice,line,planned_start:start,predecessor:'DEMO-01',successor:'DEMO-02',
    estimates:example.row===undefined?undefined:rows[example.row].advice,
  }};
  const href=(panel:string,locale=lang)=>`/aps-changeover-demo?view=${panel}&lang=${locale}`;
  return <main className="changeover-demo" lang={lang} dir={lang==='ar'?'rtl':'ltr'}>
    <header>
      <strong>{t('changeoverDemoLabel')}</strong>
      <h1>{t(view==='matrix'?'changeoverMatrix':'changeoverAdvisoryTitle')}</h1>
      <p>{t('changeoverDemoIsolation')}</p>
    </header>
    <nav aria-label={t('changeoverDemoLabel')}>
      <Link href={href('matrix')} aria-current={view==='matrix'?'page':undefined}>{t('changeoverDemoMatrix')}</Link>
      <Link href={href('planning')} aria-current={view==='planning'?'page':undefined}>{t('changeoverDemoPlanning')}</Link>
      <Link href={href(view,lang==='ar'?'en':'ar')}>{lang==='ar'?'English':'العربية'}</Link>
    </nav>
    <section className="changeover-demo-panel">
      {view==='matrix'?<ChangeoverMatrixPanel {...{rows,lang,t}} pilotConfigured/>:<>
        <Field label={t('changeoverDemoCase')}><select value={selected} onChange={event=>setSelected(Number(event.target.value))}>
          {planningCases.map((item,index)=><option key={item.key} value={index}>{t(item.key)}</option>)}
        </select></Field>
        <PlanningChangeoverAdvisoryPanel key={selected} {...{data,line,start,lang,t}} baseline={example.baseline}/>
      </>}
    </section>
  </main>;
}
