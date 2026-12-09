import {createHash} from 'node:crypto';

export const shadowVersion = 'aps3b-shadow-1';
export const protectedShadowVersion = 'aps3b-shadow-2';
export const reconciledShadowVersion = 'aps3b-shadow-3';
export const deliveryTarget = 'delivery-requirements';
export const quantity = value => Number.isFinite(value) && value >= 0;
export const checked = (test, reason) => { if (!test) throw new RangeError(reason); };
const key = row => JSON.stringify([row.factory, row.product, row.unit, row.population, row.target, row.from, row.until]);

// Inputs are restated totals for the exact population and due period.
export function consumeForecast(forecast, lines) {
  checked(quantity(forecast.total) && ['total','incremental'].includes(forecast.basis), 'invalid forecast total or basis');
  checked([forecast.factory,forecast.product,forecast.unit,forecast.population,forecast.target].every(s=>typeof s==='string'&&s.length) &&
    Number.isInteger(forecast.from) && Number.isInteger(forecast.until) && forecast.from<forecast.until, 'incomplete consumption identity');
  const seen = new Set();
  let confirmed=0, newlyKnown=0, fulfilled=0, reserved=0;
  for (const line of lines) {
    checked(line.id && !seen.has(line.id), 'duplicate confirmed line');
    checked(key(line)===key(forecast), 'incompatible forecast consumption scope');
    const {total, shipped=0, reservation=0, knownAtOrigin=0}=line;
    checked([total,shipped,reservation,knownAtOrigin].every(quantity) && shipped<=total && reservation<=total-shipped,
      'invalid confirmed quantities');
    seen.add(line.id);
    confirmed+=total; fulfilled+=shipped; reserved+=reservation;
    newlyKnown+=Math.max(0,total-knownAtOrigin);
  }
  // Incremental demand excludes confirmed quantities already known when issued.
  // Subsequent new or increased matching commitments consume that expectation.
  const residual=Math.max(0,forecast.total-(forecast.basis==='total'?confirmed:newlyKnown));
  checked([confirmed, fulfilled, reserved, residual, confirmed+residual].every(quantity),'nonfinite consumption result');
  return {confirmed,fulfilled,outstanding:confirmed-fulfilled,reserved,residual,combined:confirmed+residual};
}

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(name=>[name,canonical(value[name])])):value;
const digest=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function freeze(value) {
  if (value && typeof value==='object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

export function freezeShadowExperiment(input,{version=shadowVersion}={}) {
  const s=structuredClone(input);
  checked([shadowVersion,protectedShadowVersion,reconciledShadowVersion].includes(version),'unsupported shadow version');
  const enhanced=version!==shadowVersion;
  const reconciled=version===reconciledShadowVersion;
  checked(s.evidence==='synthetic' && s.scope?.factory && s.scope?.authorization && s.snapshot?.reference && s.policy?.version,
    'only authorized synthetic operating snapshots are supported');
  checked(typeof s.origin==='string' && Number.isFinite(Date.parse(s.origin)) && s.snapshot.asOf===s.origin &&
    typeof s.snapshot.availability==='string' && s.snapshot.availability.length && Array.isArray(s.assumptions) &&
    Number.isInteger(s.horizon) && s.horizon>0 && s.horizon<=336, 'invalid opening cutoff or hourly horizon');
  const tick=value=>Number.isInteger(value)&&value>=0&&value<=s.horizon;
  const future=value=>Number.isInteger(value)&&value>=0&&value<=(enhanced?8760:s.horizon);
  const due=value=>enhanced&&Number.isInteger(value)&&value<0&&value>=-8760||future(value);
  const period=range=>future(range.from)&&future(range.until)&&range.from<range.until;
  const factory=s.scope.factory;
  const collections=['products','materials','lines','orders','receipts','protectedJobs','replenishment','events','forecasts',
    ...reconciled?['openingOutputs']:[]];
  for (const name of collections) {
    const rows=s[name];
    checked(Array.isArray(rows)&&rows.length<=300,`invalid bounded ${name}`);
    const ids=new Set();
    for (const row of rows) {
      checked(row.factory===factory && typeof row.id==='string' && row.id && !ids.has(row.id), `invalid scope or duplicate in ${name}`);
      if(name!=='events') checked(Number.isInteger(row.knownAt)&&row.knownAt<=0,`future information in ${name}`);
      ids.add(row.id);
    }
  }
  checked(s.lines.length<=12&&s.products.length<=24,'shadow line or product limit exceeded');
  const products=new Map(s.products.map(row=>[row.id,row]));
  const materials=new Map(s.materials.map(row=>[row.id,row]));
  checked(products.size>0 && s.lines.length>0 && !s.products.some(row=>materials.has(row.id)), 'invalid stock identities');
  const matches=(id,unit)=>products.get(id)?.unit===unit && Boolean(unit);
  for(const stock of [...s.products,...s.materials]){
    checked(stock.unit && quantity(stock.onHand)&&quantity(stock.held)&&stock.held<=stock.onHand, 'invalid opening stock');
    for(const field of ['volumePerUnit','valuePerUnit','holdingPerUnitHour','productionCostPerLot','scrapCostPerUnit'])
      checked(stock[field]==null||quantity(stock[field]),'invalid optional cost or occupancy factor');
  }
  const validateMaterials=rows=>{
    checked(Array.isArray(rows)&&new Set(rows.map(row=>row.id)).size===rows.length&&rows.every(row=>
      materials.get(row.id)?.unit===row.unit && Boolean(row.unit) && quantity(row.quantity)), 'invalid material requirements');
  };
  for(const line of s.lines){
    checked(Array.isArray(line.open)&&line.open.every(period)&&Array.isArray(line.blocks)&&line.blocks.every(period), 'unknown calendar or outage');
    checked(Array.isArray(line.capabilities)&&new Set(line.capabilities.map(c=>c.product)).size===line.capabilities.length, 'invalid line capabilities');
    for(const cap of line.capabilities){
      checked(matches(cap.product,cap.unit)&&quantity(cap.rate)&&cap.rate>0&&Number.isInteger(cap.lead)&&cap.lead>0,
        'unknown lead time or incompatible capability');
      if(enhanced) checked(quantity(cap.increment)&&cap.increment>0,'unsupported production increment');
      if(enhanced) checked(future(cap.receiptLag),'unsupported physical receipt delay');
      validateMaterials(cap.recipe);
      checked(Array.isArray(cap.transitions)&&new Set(cap.transitions.map(rule=>rule.from)).size===cap.transitions.length,
        'invalid changeover rules');
      for(const rule of cap.transitions){
        checked((rule.from===null||products.has(rule.from))&&Number.isInteger(rule.hours)&&rule.hours>=0&&
          (rule.cost==null||quantity(rule.cost)), 'invalid changeover rule');
        if(rule.scrap!==null) validateMaterials(rule.scrap);
      }
    }
    checked(line.lastProduct===null||products.has(line.lastProduct),'unknown line configuration');
  }
  function validOrder(o, opening){
    checked(matches(o.product,o.unit)&&o.order && o.population && (o.due===null||due(o.due)) && quantity(o.total), 'invalid confirmed commitment');
    if(enhanced) checked(o.dispatchAt===null||future(o.dispatchAt),'explicit supported shipment time required');
    if(opening) checked(quantity(o.fulfilled)&&quantity(o.reserved)&&o.fulfilled+o.reserved<=o.total,'invalid opening fulfillment or reservation');
  }
  for(const o of s.orders) validOrder(o,true);
  for(const p of s.products) checked(s.orders.filter(o=>o.product===p.id).reduce((n,o)=>n+o.reserved,0)<=p.onHand-p.held,
    'opening reservation exceeds usable inventory');
  const stockIds=new Map([...products,...materials]);
  for(const row of s.receipts) checked(stockIds.get(row.stock)?.unit===row.unit && Boolean(row.unit) && quantity(row.quantity)&&future(row.at)&&
    (row.lineId==null||s.orders.some(o=>o.id===row.lineId&&o.product===row.stock)), 'invalid confirmed supply or allocation');
  for(const job of s.protectedJobs){
    const running=enhanced&&job.openingBasis==='materials-already-issued'&&Number.isInteger(job.from)&&job.from<0&&
      future(job.until)&&job.until>0&&Array.isArray(job.materials)&&job.materials.length===0;
    checked(!s.receipts.some(r=>r.id===job.id)&&(period(job)||running)&&quantity(job.quantity)&&s.lines.some(line=>line.id===job.line&&
      line.capabilities.some(cap=>cap.product===job.product&&cap.unit===job.unit)), 'invalid or duplicated protected production');
    if(enhanced) checked(future(job.receiptAt)&&job.receiptAt>=job.until,'missing physical receipt timing for protected work');
    validateMaterials(job.materials);
    checked(!s.protectedJobs.some(other=>other.id!==job.id&&other.line===job.line&&other.from<job.until&&job.from<other.until), 'overlapping protected production');
    if(reconciled&&running){
      const opening=job.openingExecution;
      checked(opening?.reference&&quantity(opening.authorizedTarget)&&opening.executableRemaining===job.quantity&&
        opening.executableRemaining<=opening.authorizedTarget,'opening continuation requires independently verified remaining work');
      validateMaterials(opening.custody);
      checked(opening.custody.every(row=>quantity(row.usedOnCompletion)&&row.usedOnCompletion<=row.quantity), 'invalid opening custody use');
    }
  }
  if(reconciled){
    // Opening material on hand is the unissued pool. Custody is separate from
    // both that pool and its reservation/hold quantities.
    for(const m of s.materials){
      const held=s.protectedJobs.flatMap(j=>j.from<0?j.openingExecution.custody:[])
        .filter(r=>r.id===m.id).reduce((total,r)=>total+r.quantity,0);
      checked(quantity(m.openingPhysical)&&Math.abs(m.openingPhysical-m.onHand-held)<=1e-9*Math.max(1,m.openingPhysical),
        'opening material accounting must separate issued custody');
    }
    for(const output of s.openingOutputs){
      const {recorded,accepted,rejected,unfinished,qualityPending,received,receiptAt}=output;
      checked(matches(output.product,output.unit)&&['legacy-credited','deferred-credit'].includes(output.recognition)&&
        [recorded,accepted,rejected,unfinished,qualityPending,received].every(quantity)&&received<=accepted&&
        Math.abs(recorded-accepted-rejected-unfinished-qualityPending)<=1e-9*Math.max(1,recorded), 'opening output does not conserve its recorded disposition');
      checked(receiptAt===null||(output.recognition==='deferred-credit'&&accepted>received&&future(receiptAt)),
        'opening receipt requires unreceived accepted output');
      checked(!s.receipts.some(r=>r.id===output.id||r.output===output.id)&&!s.protectedJobs.some(j=>j.id===output.id),
        'duplicate opening output or receipt');
    }
  }
  checked(s.replenishment.every(row=>matches(row.product,row.unit)&&future(row.due)&&quantity(row.quantity)&&row.authority), 'invalid approved replenishment input');
  for(const event of s.events){
    checked(tick(event.at)&&event.at>0,'invalid future event time');
    if(event.kind==='demand') validOrder(event,false);
    else if(event.kind==='revision') checked(typeof event.lineId==='string'&&quantity(event.total),'invalid demand revision');
    else if(event.kind==='disruption') checked(s.lines.some(line=>line.id===event.line)&&tick(event.until)&&event.until>event.at,'invalid disruption');
    else checked(false,'unsupported future event');
  }
  for(const f of s.forecasts){
    checked(period(f)&&tick(f.until)&&matches(f.product,f.unit)&&f.target===deliveryTarget&&f.forecastVersion&&f.model&&f.evidence==='synthetic',
      'forecast is unavailable or incompatible with requested delivery timing');
    consumeForecast(f,[]);
    checked(!s.forecasts.some(other=>other.id!==f.id&&other.product===f.product&&other.population===f.population&&
      other.from<f.until&&f.from<other.until),'multiple forecasts consume the same population period');
  }
  const payload={...s,version,baseline:'simplified-conventional-reference'};
  return freeze({...payload,id:digest(payload)});
}

export function verifyShadowExperiment({id,...payload}) {
  checked([shadowVersion,protectedShadowVersion,reconciledShadowVersion].includes(payload.version)&&payload.evidence==='synthetic'&&
    payload.baseline==='simplified-conventional-reference'&&digest(payload)===id,'shadow snapshot identity changed');
}
