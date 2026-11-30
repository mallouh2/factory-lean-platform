import { observedChangeoverScrap, observedChangeoverTime } from './changeover-resolution.mjs';

// FL-MM-APS1C-02/03: only project source records linked to a confirmed physical
// occurrence and verified configuration revisions. Gaps and shift labels are not evidence.
export function deriveChangeoverEvidence({ occurrence, downtime, scrap }) {
  if (!occurrence?.id || !occurrence.factory || !occurrence.line || !occurrence.predecessorRevision
    || !occurrence.successorRevision || occurrence.confirmedPhysical !== true) return null;
  const { id, factory, line, predecessorRevision, successorRevision }=occurrence;
  const sources = new Map();
  let timeComplete=occurrence.timeComplete===true;
  for (const event of downtime) {
    if (event.occurrence!==id) continue;
    if (!event.id || !event.revision || event.factory!==factory || event.line!==line || event.nature!=='planned' || event.activity!=='changeover'
      || event.approved!==true || event.lineBlocking!==true || event.classificationCurrent!==true) {
      timeComplete=false;
      continue;
    }
    const old=sources.get(event.id);
    if (old && (old.start!==event.start || old.end!==event.end || old.revision!==event.revision)) timeComplete=false;
    sources.set(event.id,event);
  }
  const intervals=[...sources.values()].sort((a,b)=>a.id.localeCompare(b.id));
  const seconds=intervals.length ? observedChangeoverTime(intervals.map(({start,end})=>[start,end]),timeComplete) : null;
  const kg = scrap?.reviewCurrent===true && scrap.factory===factory && scrap.occurrence===id
    ? observedChangeoverScrap({components:scrap.components,total:scrap.total,occurrence:id,
      complete:scrap.complete===true,explicitZero:scrap.explicitZero===true}) : null;
  return { occurrence:id, factory, line, predecessorRevision, successorRevision,
    time:{value:seconds,source:'derived',evidence:intervals.map(({id,revision})=>({id,revision}))},
    scrap:{value:kg,source:kg===null?null:'measured',evidence:kg===null?[]:[...new Set(scrap.components.map(({id})=>id))].sort()} };
}
