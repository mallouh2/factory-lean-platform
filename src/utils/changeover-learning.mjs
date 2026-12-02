import { summarizeChangeover } from './changeover-estimation.mjs';

// FL-MM-APS1C-04/05. Only verified operational observations feed descriptive
// statistics. A descriptive cohort alone cannot approve an estimate or policy.
export function describeChangeoverEvidence({ observations, complete }, metrics=['time','scrap']) {
  return Object.fromEntries(metrics.map(metric=>{
    if (!complete) return [metric,{state:'incomplete'}];
    const reading = observations.filter(row=>row.metric===metric);
    const revised = reading.filter(row=>row.current===false);
    const demo = reading.filter(row=>row.site_evidence==='demonstration');
    const eligible = reading.filter(row=>row.current===true && row.eligible===true && row.site_evidence==='operational'
      && ['measured','derived'].includes(row.source_kind) && typeof row.value==='string' && /^\d+(?:\.\d+)?$/.test(row.value)
      && Number.isFinite(Number(row.value)));
    return [metric,{
      state:eligible.length?'learning':'unknown',
      observed:eligible.length,
      demo:demo.length,
      revised:revised.length,
      statistics:eligible.length?summarizeChangeover(eligible.map(row=>Number(row.value))):null,
    }];
  }));
}
