'use client';

import {useEffect,useRef,useState,type CSSProperties,type KeyboardEvent} from 'react';
import {decimalSubtract} from '@/utils/quality-quantities.mjs';
import type {FeatureProps} from './types';

export type DemandWeek={start:string;observed:string|null;verified:boolean;open:boolean;
  flags:('partial'|'missing'|'censored'|'unresolved'|'exceptional'|'interrupted')[]};

const periods=[1,3,6,12] as const;
const unavailable=['interrupted','censored','unresolved','missing','partial'] as const;
const dayMilliseconds=86400000;

function localDay(timestamp:string|null,zone:string,fallback:string|null){
  if(!timestamp)return fallback;
  const date=new Date(timestamp);
  if(!Number.isFinite(+date))return fallback;
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
  const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function periodStart(end:string,months:number){
  const date=new Date(`${end}T00:00:00Z`);
  const day=date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth()-months);
  const monthEnd=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
  date.setUTCDate(Math.min(day,monthEnd));
  date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
  return date.toISOString().slice(0,10);
}

function mark(week:DemandWeek){
  if(week.observed!==null&&Number(week.observed)>0)return 'recorded';
  if(week.observed!==null&&week.verified)return 'zero';
  return week.open?'open':'unknown';
}

type Props=Pick<FeatureProps,'t'|'lang'>&{weeks:DemandWeek[];unit:string;zone:string;capturedAt:string|null;through:string|null};

export default function DemandHistoryChart({weeks,unit,zone,capturedAt,through,t,lang}:Props){
  const [months,setMonths]=useState<(typeof periods)[number]>(3);
  const [selected,setSelected]=useState<string|null>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const anchor=localDay(capturedAt,zone,through);
  const first=anchor?periodStart(anchor,months):null;
  const visible=first&&anchor?weeks.filter(week=>week.start>=first&&week.start<=anchor):[];
  const active=visible.find(week=>week.start===selected)??visible.at(-1);
  const lastWeek=visible.at(-1)?.start;
  const total=visible.reduce<string|null>((sum,week)=>week.observed===null?sum:
    decimalSubtract(sum??'0',`-${week.observed}`),null);
  const max=Math.max(0,...visible.map(week=>Number(week.observed)).filter(Number.isFinite));
  const rawStep=max>0?max/4:1;
  const magnitude=10**Math.floor(Math.log10(rawStep));
  const rounded=[1,2,2.5,5,10].find(step=>step*magnitude>=rawStep)??10;
  const step=unit==='piece'?Math.max(1,Math.ceil(rounded*magnitude)):rounded*magnitude;
  const ticks=[4,3,2,1,0].map(index=>index*step);
  const number=new Intl.NumberFormat(lang,{numberingSystem:'latn',maximumSignificantDigits:5});
  const labelDate=new Intl.DateTimeFormat(lang,{numberingSystem:'latn',month:'short',day:'numeric',timeZone:'UTC'});
  const labelQuantity=(week:DemandWeek)=>week.observed===null?'—':`${week.observed} ${t(unit)}`;
  const state=(week:DemandWeek)=>{
    const detail=unavailable.find(flag=>week.flags.includes(flag));
    if(week.open)return t('demandMark_open');
    if(week.verified)return t(`demandChart_${mark(week)}`);
    if(week.observed===null)return t(`demandMark_${detail??'missing'}`);
    return [t('demandChart_recordedLimited'),detail&&detail!=='partial'?t(`demandMark_${detail}`):null].filter(Boolean).join(' · ');
  };
  const shortDate=(value:string)=>labelDate.format(new Date(`${value}T00:00:00Z`));
  const periodEnd=lastWeek&&through?new Date(Math.min(Date.parse(through),Date.parse(lastWeek)+6*dayMilliseconds)).toISOString().slice(0,10):null;

  useEffect(()=>{if(scroll.current)scroll.current.scrollLeft=scroll.current.scrollWidth;},[first,lastWeek]);

  function move(event:KeyboardEvent<HTMLButtonElement>,index:number){
    const next=event.key==='ArrowLeft'?index-1:event.key==='ArrowRight'?index+1:event.key==='Home'?0:
      event.key==='End'?visible.length-1:null;
    if(next===null)return;
    event.preventDefault();
    scroll.current?.querySelectorAll('button')[Math.max(0,Math.min(visible.length-1,next))]?.focus();
  }

  return <figure className="demand-chart" aria-label={t('demandWeeklyHistory')}>
    <figcaption className="demand-chart-heading">
      <div className="demand-period-total"><span>{t('demandRecordedTotal')}</span>
        <strong><bdi dir="ltr" data-demand-total>{total??'—'}</bdi>{total!==null&&<> <small>{t(unit)}</small></>}</strong>
        {visible.length>0&&periodEnd&&<small>{t('demandWeeklyHistory')} · <bdi dir="ltr">{visible[0].start} – {periodEnd}</bdi></small>}
      </div>
      <label>{t('demandPeriod')}<select aria-label={t('demandPeriod')} value={months}
        onChange={event=>{setMonths(Number(event.target.value) as typeof months);setSelected(null);}}>
        {periods.map(value=><option key={value} value={value}>{t(`demandPeriod_${value}`)}</option>)}
      </select></label>
    </figcaption>
    {active?<>
      <div className="demand-plot" dir="ltr">
        <div className="demand-axis" aria-hidden="true"><span dir="auto">{t(unit)}</span>
          <div>{ticks.map(value=><bdi dir="ltr" key={value}>{number.format(value)}</bdi>)}</div>
        </div>
        <div className="demand-plot-scroll" ref={scroll}>
          <div className="demand-plot-inner" style={{'--demand-columns':visible.length} as CSSProperties}>
            <div className="demand-gridlines" aria-hidden="true">{ticks.map(value=><i key={value}/>)}</div>
            <div className="demand-columns">
              {visible.map((week,index)=>{
                const quantity=Number(week.observed);
                const height=Number.isFinite(quantity)?quantity/(4*step)*100:0;
                const selectedWeek=active.start===week.start;
                const showDate=visible.length<=10||index%2===0||index===visible.length-1;
                return <div className="demand-column" key={week.start}>
                  <button type="button" className="demand-week" data-mark={mark(week)} data-open={week.open}
                    data-evidence={week.verified?'verified':'partial'} aria-pressed={selectedWeek} tabIndex={selectedWeek?0:-1}
                    aria-label={`${week.start} · ${labelQuantity(week)} · ${state(week)}`}
                    onPointerEnter={()=>setSelected(week.start)} onFocus={()=>setSelected(week.start)}
                    onClick={()=>setSelected(week.start)} onKeyDown={event=>move(event,index)}>
                    {mark(week)==='recorded'?<span className="demand-plot-bar" aria-hidden="true" style={{height:`${height}%`}}/>
                      :<span className="demand-empty-mark" aria-hidden="true"/>}
                    {visible.length<=8&&mark(week)==='recorded'&&<bdi className="demand-bar-value" dir="ltr" aria-hidden="true"
                      style={{bottom:`${Math.min(90,height+2)}%`}}>{number.format(Number(week.observed))}</bdi>}
                  </button>
                  <span className="demand-axis-date" dir="auto" aria-hidden="true">{showDate?shortDate(week.start):'\u00a0'}</span>
                </div>;
              })}
            </div>
          </div>
        </div>
      </div>
      <p className="demand-week-value" role="status"><bdi dir="ltr">{active.start}</bdi> · <bdi>{labelQuantity(active)}</bdi> · {state(active)}</p>
      <ul className="demand-chart-legend" aria-label={t('demandLegend')}>
        {(['recorded','zero','unknown','open'] as const).map(key=><li key={key} data-mark={key}>
          <span aria-hidden="true"/>{t(`demandChart_${key}`)}</li>)}
      </ul>
    </>:<p className="history-empty">{t('demandPeriodEmpty')}</p>}
  </figure>;
}
