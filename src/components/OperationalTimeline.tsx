'use client';

import {useState,type CSSProperties,type ReactNode} from 'react';
import './operational-visuals.css';

export type TimelineTone = 'approved' | 'conventional' | 'optimized' | 'protected' | 'maintenance' | 'setup' | 'restart' | 'overlap';
export type TimelineBar = {id:string;from:number;to:number;label?:string;detail:string;tone:TimelineTone;changed?:boolean};
export type TimelineRow = {id:string;label:string;empty?:string;bars:TimelineBar[]};
type TimelineGroup = {id:string;label?:string;rows:TimelineRow[]};

export function OperationalTimeline({title,extent,ticks,groups,legend,axisDirection,summary,legendNote,compact=false}:{
  title:string;extent:number;ticks:{offset:number;label:string}[];
  groups:TimelineGroup[];legend:{tone:TimelineTone;label:string}[];axisDirection:string;summary?:ReactNode;legendNote?:string;compact?:boolean
}) {
  const [selected,setSelected]=useState<{id:string;detail:string}|null>(null);
  const [pointed,setPointed]=useState<string|null>(null);
  const detail=pointed??selected?.detail;
  return <section className="fl-timeline" aria-label={title} data-compact={compact||undefined}
    style={{'--fl-timeline-ticks':Math.max(1,ticks.length-1)} as CSSProperties}>
    <header><h3>{title}</h3><bdi dir="auto">{axisDirection}</bdi></header>
    {summary&&<div className="fl-timeline-summary">{summary}</div>}
    <ul className="fl-timeline-legend">
      {legend.map(({tone,label})=><li key={tone}><i data-tone={tone} aria-hidden="true"/>{label}</li>)}
      {legendNote&&<li>{legendNote}</li>}
    </ul>
    <div className="fl-timeline-scroll" dir="ltr" tabIndex={0} role="region" aria-label={title}>
      <div className="fl-timeline-plot">
        <div className="fl-timeline-row fl-timeline-axis" aria-hidden="true"><span/>
          <div>{ticks.map(({offset,label})=><bdi dir="ltr" key={offset}
            style={{insetInlineStart:(offset/extent)*100+'%'}}>{label}</bdi>)}</div>
        </div>
        {groups.map(group=><div className="fl-timeline-group" key={group.id}>
          {group.label&&<h4 dir="auto">{group.label}</h4>}
          {group.rows.map(row=><div className="fl-timeline-row" key={row.id}>
            <span dir="auto">{row.label}</span>
            <div className="fl-timeline-track" aria-label={row.label}>
              {row.empty&&<small>{row.empty}</small>}
              {row.bars.map(bar=>{
                const from=Math.max(0,bar.from),to=Math.min(extent,bar.to);
                if(to<=from)return null;
                const id=group.id+':'+row.id+':'+bar.id;
                return <button type="button" key={bar.id} className="fl-timeline-bar"
                  data-tone={bar.tone} data-changed={bar.changed||undefined}
                  aria-label={bar.detail} aria-pressed={selected?.id===id} title={bar.detail}
                  style={{insetInlineStart:(from/extent)*100+'%',inlineSize:((to-from)/extent)*100+'%'}}
                  onFocus={()=>setPointed(bar.detail)} onBlur={()=>setPointed(null)}
                  onPointerEnter={event=>{if(event.pointerType!=='touch')setPointed(bar.detail);}}
                  onPointerLeave={()=>setPointed(null)}
                  onClick={()=>setSelected(current=>current?.id===id?null:{id,detail:bar.detail})}>
                  {bar.label&&(to-from)/extent>=.17&&<bdi>{bar.changed?'↕ ':''}{bar.label}</bdi>}
                </button>;
              })}
            </div>
          </div>)}
        </div>)}
      </div>
    </div>
    <div className="fl-timeline-detail" aria-live="polite" dir="auto">{detail}</div>
  </section>;
}
