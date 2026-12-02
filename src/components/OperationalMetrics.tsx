import type {ReactNode} from 'react';
import './operational-visuals.css';

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export function OperationalMetric({label,value,detail,tone='neutral',unknown=false}:{
  label:string;value:string;detail?:ReactNode;tone?:Tone;unknown?:boolean
}) {
  return <div className="fl-operational-metric" data-tone={tone}>
    <dt>{label}</dt>
    <dd>
      <bdi dir={unknown?'auto':'ltr'} className="fl-operational-value" data-unknown={unknown}>{value}</bdi>
      {detail&&<div className="fl-operational-source">{detail}</div>}
    </dd>
  </div>;
}
