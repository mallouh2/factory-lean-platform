import fs from 'node:fs';

// Render a read-only walkthrough from successful, installed rollback assertions.
export function writeChangeoverOwnerReview(file,rows,context) {
  const value=tag=>JSON.parse(rows.find(line=>line.startsWith(tag+':')).slice(tag.length+1));
  const escape=text=>String(text).replace(/[&<>"']/g,letter=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;',
  })[letter]);
  const amount=(number,unit)=>`${escape(Number(number).toLocaleString('en',{maximumFractionDigits:4}))} ${unit}`;
  const currentTime=value('timeHistory').estimates[0],currentScrap=value('scrapHistory').estimates[0];
  const initialTime=value('timeHistory').estimates[1];
  const reference=value('result').policy;
  const plan=value('planBoth');
  const off=value('publishedOff');
  const zero=value('planZero').estimates.time;
  const latest=value('supersession');
  const after=value('planCorrected').estimates;
  const candidate=(estimate,unit)=>`<strong>${amount(estimate.estimate,unit)}</strong>
    <span>${estimate.evaluation.statistics.n} training · ${estimate.evaluation.coverage.total} validation</span>`;
  const filters={disabled:'Planning disabled',policyChanged:'Policy excludes this metric',engineeringStandard:'Engineering standard takes precedence',
    baseline:'Basic Planning',evidenceChanged:'Source evidence corrected',invalidated:'Estimate invalidated'};
  const metric=(entry,unit)=>entry.state==='active'?amount(entry.value,unit):escape(filters[entry.reason]??entry.reason);
  const stage=(id,label,heading,body,open=false)=>`<details id="${id}" ${open?'open':''}>
    <summary><span>${label}</span><strong>${heading}</strong></summary><div class="stage-content">${body}</div></details>`;
  const html=`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Factory Lean · Changeover owner review</title>
<style>
  :root{color-scheme:light;--ink:#172a39;--muted:#405769;--line:#cbd8e2;--accent:#07566a;--paper:#fff;--soft:#edf5f8}
  *{box-sizing:border-box}body{margin:0;background:#f5f8fa;color:var(--ink);font:16px/1.55 system-ui,sans-serif}
  main{max-width:850px;margin:auto;padding:clamp(16px,5vw,56px)}
  h1{line-height:1.15;letter-spacing:-.025em;font-size:clamp(1.8rem,6vw,3rem);margin:.35em 0}
  p{margin:.5em 0 1em}.scope{color:var(--accent);font-weight:700}.intro{max-width:66ch;color:var(--muted)}
  details{background:var(--paper);border:1px solid var(--line);border-radius:10px;margin:12px 0;overflow-wrap:anywhere}
  summary{padding:14px 17px;cursor:pointer}summary span{display:inline-block;min-width:8rem;color:var(--accent);margin-inline-end:10px}
  summary:focus-visible,a:focus-visible{outline:3px solid #1d728d;outline-offset:4px}
  details[open]>summary{background:var(--soft);border-bottom:1px solid var(--line);border-radius:10px 10px 0 0}
  .stage-content{padding:8px 17px 16px}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:14px;margin:8px 0 16px}
  .metrics div{background:var(--soft);padding:10px 14px;border-radius:8px}.metrics dt, .metrics span{color:var(--muted)}
  .metrics dd{margin:2px 0 0}.metrics .reading{display:block}a{color:#07566a}
  table{border-collapse:collapse;width:100%}th,td{text-align:start;padding:8px 4px;border-bottom:1px solid var(--line)}
  code{font-size:.89em;background:var(--soft);padding:.08em .3em;border-radius:3px;overflow-wrap:anywhere}
  footer{color:var(--muted);margin-top:24px}@media(max-width:480px){summary span{display:block;min-width:0}.stage-content{padding-inline:12px}}
</style></head>
<body><main><header>
  <div class="scope">Controlled demonstration · replay of rolled-back verification</div>
  <h1>From changeover evidence to Planning advice</h1>
  <p class="intro">Follow two synthetic pipe orders on one extrusion line. Values come from test measurements in the canonical local database. This replay does not read or change live settings.</p>
</header>
${stage('learning','Learning','Keep Planning on its basic setup allowance',`
  <p>Advanced Planning is off while the line records production. The worker processes time and weighed scrap separately. It published the scrap candidate while advice was disabled: <strong>${amount(off.value,'kg')}</strong>.</p>
  <p>The independent holdout and signed evidence remained available for review. The numeric test policy required ${reference.min_training} training and ${reference.min_holdout} validation observations at ${Number(reference.confidence)*100}% confidence. These short-interval test values are separate from the proposed factory policy.</p>`,true)}
${stage('readiness','Readiness','Qualify both metrics and review their sources',`
  <dl class="metrics"><div><dt>Initial time candidate</dt><dd>${candidate(initialTime,'s')}</dd></div>
    <div><dt>Scrap candidate</dt><dd>${candidate(currentScrap,'kg')}</dd></div></dl>
  <p>The controlled policy qualified both cohorts. A qualified metric is available for pilot review. Useful planned coverage and benefit against the baseline still govern the production recommendation.</p>`)}
${stage('partial','Activation','Use partial coverage and let Planning find the transition',`
  <p>The controlled activation first opted into time only. Planning found the verified predecessor and successor from the approved sequence. No manual transition selection was needed.</p>
  <table><thead><tr><th>Controlled setting</th><th>Time</th><th>Scrap</th></tr></thead>
    <tbody><tr><td>Time only</td><td>${metric(value('planTimeOnly').estimates.time,'s')}</td><td>${metric(value('planTimeOnly').estimates.scrap,'kg')}</td></tr>
    <tr><td>Both approved</td><td>${metric(plan.estimates.time,'s')}</td><td>${metric(plan.estimates.scrap,'kg')}</td></tr>
    <tr><td>Applicable engineering rule</td><td>${amount(zero.value,'s')} approved zero</td><td>${metric(value('planZero').estimates.scrap,'kg')}</td></tr></tbody></table>`)}
${stage('supersession','New evidence','Adopt a newly qualified time estimate automatically',`
  <p>A fresh chronological holdout qualified time revision <strong>${currentTime.qualification_revision}</strong> under policy revision <strong>${currentTime.policy_version}</strong>. Automatic adoption selected <strong>${amount(latest.value,'s')}</strong>. Scrap retained its independent estimate.</p>
  <p>Model <code>${escape(currentTime.model_version)}</code> · ${currentTime.evidence.length} linked observations</p>`)}
${stage('fallback','Correction','Withdraw affected advice without moving the schedule',`
  <dl class="metrics"><div><dt>Time</dt><dd>${metric(after.time,'s')}</dd></div>
    <div><dt>Scrap</dt><dd>${metric(after.scrap,'kg')}</dd></div></dl>
  <p>Time invalidation and a later correction to supporting scrap evidence restored fallback. Historical snapshots remained reproducible. The approved plan and all controlled data changes rolled back.</p>`)}
<footer><a href="/?view=lean">Open live Changeover standards</a> · <a href="/?view=planning">Open live Planning</a></footer>
</main></body></html>`;
  if(!value('matrixPartial').rows.some(row=>row.id===context&&row.advice.time.state==='active'))
    throw new Error('The installed matrix did not return the verified active result');
  fs.writeFileSync(file,html,'utf8');
}
