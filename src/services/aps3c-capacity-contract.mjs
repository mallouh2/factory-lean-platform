import {createHash} from 'node:crypto';

export const capacityVersion='aps3c-physical-capacity-v1';
export const scale=1000000n;
export const requireEvidence=(valid,message)=>{if(!valid) throw new RangeError(message);};
const has=value=>typeof value==='string'&&value.trim().length>0;
const iso=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const dimensions=new Map([['mass','kg'],['volume','m3'],['area','m2'],['positions','position'],['product-quantity',null]]);
export const nonphysical=new Set(['reservation','quality-status','production-completed','ownership-in-transit','sales-confirmed','invoice','requested-delivery']);
const physical=new Set(['inbound','outbound','transfer-in','transfer-out','atomic-transfer']);
const classification=new Set(['actual','confirmed','conditional','unsupported']);

export function fixed(value){
  requireEvidence(typeof value==='string'&&/^\d{1,18}(\.\d{1,6})?$/.test(value),'expected nonnegative decimal with up to six decimal places');
  const [whole,fraction='']=value.split('.');
  return BigInt(whole)*scale+BigInt(fraction.padEnd(6,'0'));
}

export function exactOccupancy(value){
  const magnitude=(value<0n?-value:value).toString().padStart(13,'0');
  const fraction=magnitude.slice(-12).replace(/0+$/,'');
  return `${value<0n?'-':''}${magnitude.slice(0,-12)}${fraction?`.${fraction}`:''}`;
}

const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
const digest=value=>createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
function freeze(value){
  if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}
  return value;
}
const interval=row=>iso(row.from)&&iso(row.until)&&row.from<row.until;
const overlaps=(a,b)=>a.from<b.until&&b.from<a.until;
const byIdentity=rows=>new Map(rows.map(row=>[row.id,row]));

export function freezeCapacityStudy(input){
  const s=structuredClone(input);
  const {factory,warehouse,zone}=s.scope??{};
  requireEvidence([factory,warehouse,zone].every(has)&&['synthetic','verified-physical'].includes(s.evidence),'invalid capacity scope');
  requireEvidence(iso(s.opening?.at)&&iso(s.asOf)&&iso(s.until)&&s.opening.at<=s.asOf&&s.asOf<=s.until&&s.opening.at<s.until&&
    ['complete','incomplete'].includes(s.opening.coverage)&&has(s.opening.reference),'invalid opening or evaluation cutoff');
  requireEvidence(Date.parse(s.until)-Date.parse(s.opening.at)<=45*86400000,'capacity window exceeds the bounded pilot');
  const authority=s.evidence==='synthetic'?'controlled':'authorized';
  const sections={locations:12,constraints:30,limits:90,conversions:240,loads:300,positions:300,movements:300};
  for(const [name,limit] of Object.entries(sections)){
    const rows=name==='positions'?s.opening.positions:s[name];
    requireEvidence(Array.isArray(rows)&&rows.length<=limit&&rows.every(r=>r.factory===factory&&r.warehouse===warehouse&&has(r.id))&&
      byIdentity(rows).size===rows.length,`invalid or duplicate ${name} in capacity scope`);
  }
  const locations=byIdentity(s.locations), constraints=byIdentity(s.constraints), loads=byIdentity(s.loads);
  requireEvidence(locations.has(zone),'target zone missing from capacity scope');
  for(const c of s.constraints){
    requireEvidence(has(c.resource)&&dimensions.has(c.dimension)&&has(c.unit)&&typeof c.mandatory==='boolean'&&
      (c.dimension==='product-quantity'?has(c.product):c.unit===dimensions.get(c.dimension)&&!c.product),'invalid physical dimension');
  }
  requireEvidence(new Set(s.constraints.map(c=>JSON.stringify([c.resource,c.dimension,c.unit,c.product]))).size===s.constraints.length,'duplicate physical constraint');
  for(const r of [...s.limits,...s.conversions]){
    requireEvidence(r.zone===zone&&constraints.has(r.constraint)&&interval(r)&&has(r.source)&&has(r.revision)&&
      iso(r.availableAt)&&r.availableAt<=s.asOf&&r.authority===authority,'unauthorized or unavailable capacity revision');
  }
  for(const r of s.limits){
    const value=fixed(r.value);
    requireEvidence(['complete','partial'].includes(r.coverage)&&Number.isInteger(r.precision)&&r.precision>=0&&r.precision<=6&&
      value%(10n**BigInt(6-r.precision))===0n&&(constraints.get(r.constraint).dimension!=='positions'||value%scale===0n),
      'invalid limit coverage or precision');
    requireEvidence(!s.limits.some(other=>other.id!==r.id&&other.constraint===r.constraint&&overlaps(r,other)), 'overlapping limit revisions');
  }
  for(const r of s.conversions){
    const c=constraints.get(r.constraint);
    requireEvidence(has(r.product)&&has(r.stockUnit)&&has(r.packaging)&&(!c.product||c.product===r.product&&c.unit===r.stockUnit),
      'incompatible product conversion');
    if(c.dimension==='positions'){
      requireEvidence(r.method==='packing'&&fixed(r.unitsPerPackage)>0n&&has(r.stackingRule)&&fixed(r.positionsPerPackage)>0n&&
        fixed(r.positionsPerPackage)%scale===0n,'unverified integer packing or stacking rule');
    }else requireEvidence(r.method==='linear'&&fixed(r.factor)>0n&&(c.dimension!=='product-quantity'||fixed(r.factor)===scale), 'invalid linear conversion');
    requireEvidence(!s.conversions.some(other=>other.id!==r.id&&other.constraint===r.constraint&&other.product===r.product&&
      other.stockUnit===r.stockUnit&&other.packaging===r.packaging&&overlaps(r,other)), 'overlapping conversion revisions');
  }
  for(const l of s.loads) requireEvidence([l.product,l.unit,l.packaging,l.source].every(has),'invalid physical load identity');
  const openingKeys=new Set();
  for(const row of s.opening.positions){
    const l=loads.get(row.load),key=JSON.stringify([row.zone,row.load]);
    requireEvidence(l?.unit===row.unit&&locations.has(row.zone)&&row.physicallyPresent===true&&has(row.source)&&has(row.revision)&&
      iso(row.availableAt)&&row.availableAt>=s.opening.at&&row.availableAt<=s.asOf&&
      !openingKeys.has(key),'invalid or duplicate opening position');
    openingKeys.add(key);fixed(row.quantity);
  }
  const movements=byIdentity(s.movements), physicalIdentity=new Set();
  const transfers=new Map();
  for(const m of s.movements){
    requireEvidence((physical.has(m.kind)||nonphysical.has(m.kind))&&classification.has(m.classification)&&has(m.source)&&has(m.revision)&&
      iso(m.availableAt)&&m.availableAt<=s.asOf,'movement evidence unavailable at cutoff');
    if(nonphysical.has(m.kind)) continue;
    requireEvidence(has(m.movement)&&!physicalIdentity.has(m.movement)&&loads.get(m.load)?.unit===m.unit&&fixed(m.quantity)>0n,'invalid or duplicate physical movement');
    physicalIdentity.add(m.movement);
    if(m.kind==='atomic-transfer') requireEvidence(m.verifiedAtomic===true&&locations.has(m.fromZone)&&locations.has(m.toZone)&&
      m.fromZone!==m.toZone&&m.timing?.earliest===m.timing?.latest&&Boolean(m.timing),'unverified atomic transfer');
    else requireEvidence(locations.has(m.zone),'movement location outside the captured scope');
    if(m.kind==='transfer-in'||m.kind==='transfer-out'){
      requireEvidence(has(m.transfer),'missing linked transfer identity');
      const list=transfers.get(m.transfer)??[];list.push(m);transfers.set(m.transfer,list);
    }
    if(m.timing!==null){
      const {earliest,latest,expected}=m.timing??{};
      requireEvidence(iso(earliest)&&iso(latest)&&earliest>s.opening.at&&earliest<=latest&&
        (expected==null||iso(expected)&&earliest<=expected&&expected<=latest),'invalid physical event timing');
      if(m.classification==='actual') requireEvidence(earliest===latest&&earliest<=m.availableAt,'actual event must be dated and visible');
    }else requireEvidence(m.classification!=='actual','actual physical event requires a timestamp');
    requireEvidence(Array.isArray(m.after)&&new Set(m.after).size===m.after.length&&m.after.every(id=>
      id!==m.id&&physical.has(movements.get(id)?.kind)),'invalid movement dependency');
  }
  for(const legs of transfers.values()){
    const from=legs.find(m=>m.kind==='transfer-out'),to=legs.find(m=>m.kind==='transfer-in');
    requireEvidence(legs.length===2&&from&&to&&from.zone!==to.zone&&from.load===to.load&&fixed(from.quantity)===fixed(to.quantity)&&
      to.after.includes(from.id),'incomplete or incompatible physical transfer');
  }
  if(s.recovery){
    const r=s.recovery;
    requireEvidence(r.authority===authority&&has(r.source)&&has(r.revision)&&constraints.has(r.constraint)&&iso(r.deadline)&&
      r.deadline>s.opening.at&&r.deadline<=s.until&&Array.isArray(r.points)&&r.points.length>0&&r.points.length<=30&&
      r.points[0].at===s.opening.at&&r.points.every((point,i)=>iso(point.at)&&point.at<r.deadline&&
        (i===0||point.at>r.points[i-1].at&&fixed(point.maximum)<=fixed(r.points[i-1].maximum))),'invalid recovery trajectory');
    r.points.forEach(point=>fixed(point.maximum));
  }
  const payload={...s,version:capacityVersion};
  return freeze({...payload,id:digest(payload)});
}

export function verifyCapacityStudy({id,...payload}){
  requireEvidence(payload.version===capacityVersion&&digest(payload)===id,'capacity study identity changed');
}
