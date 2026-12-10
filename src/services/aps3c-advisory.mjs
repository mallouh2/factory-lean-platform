import {createHash} from 'node:crypto';
import {exactOccupancy, fixed, freezeCapacityStudy, verifyCapacityStudy} from './aps3c-capacity-contract.mjs';
import {compareCapacityExceedance, evaluateCapacity} from './aps3c-occupancy.mjs';
import {reviewCapacityEvidence} from './aps3c-capacity-evidence.mjs';

export const advisoryVersion = 'aps3c-warehouse-advisory-v1';
export const advisoryDigest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const instant = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const text = value => typeof value === 'string' && Boolean(value.trim());
const decimal12 = value => {
  const [whole, fraction=''] = value.replace(/^-/, '').split('.');
  const magnitude = BigInt(whole + fraction.padEnd(12, '0'));
  return value.startsWith('-') ? -magnitude : magnitude;
};

// Only a trusted evidence reader may supply coverage or receipt evidence.
// The live route has no authority to construct either from Planning timestamps.
export function assessWarehouseAdvisory({study, coverage, candidate, receipt, alternatives=[]}) {
  verifyCapacityStudy(study);
  const {id: inputRevision, ...studyInputs}=study;
  const {factory, warehouse, zone} = study.scope;
  const result = {version:advisoryVersion, advisoryOnly:true, evidenceClass:study.evidence, scope:study.scope, candidate,
    evidenceRevision:inputRevision, openingIdentity:advisoryDigest(study.opening), horizon:study.until,
    coverage:'incomplete', missing:[], comparison:null, alternatives:[]};
  if (candidate.factory!==factory || candidate.warehouse!==warehouse || candidate.zone!==zone)
    return {...result, state:'unauthorized-scope', missing:['candidate-resource-scope']};
  if (candidate.evidenceRevision!==study.id)
    return {...result, state:'stale', missing:['capacity-revision-changed']};

  const boundCoverage = coverage?.study===study.id && coverage?.from===study.opening.at &&
    coverage?.through===study.asOf && coverage?.horizon===study.until && text(coverage.reference) &&
    text(coverage.revision) && (study.evidence==='synthetic'?coverage.authority==='controlled':coverage.authority==='authorized');
  const baseline = evaluateCapacity(study);
  const knownBreach = baseline.known.measurements.find(m=>m.firstBreach?.at===study.opening.at) ?? null;
  const expectedOnly=baseline.conservative.complete && !baseline.known.failure ? baseline.expected.failure?.reason : null;
  const gaps = [...new Set([...(!boundCoverage?['reconcile-movement-coverage']:[]),
    ...(!study.constraints.some(constraint=>constraint.mandatory)?['approved-warehouse-limits']:[]),
    ...(coverage?.gaps??[]), ...baseline.missing.filter(reason=>reason!==expectedOnly)])];
  if (gaps.length || !baseline.conservative.complete || !baseline.conservative.certifiedUpperBound)
    return {...result, state:'incomplete', knownBreach, missing:gaps};
  result.coverage='verified-through-cutoff';
  result.assumptions={movementCoverage:{reference:coverage.reference,revision:coverage.revision,
    from:coverage.from,through:coverage.through,horizon:coverage.horizon}, projected:'supported physical timing windows'};
  const current = baseline.known.measurements.map(m=>({id:m.id,dimension:m.dimension,unit:m.unit,occupancy:m.current?.occupancy}));
  const base = {...result, current, baseline:baseline.conservative, knownBreach};
  if (!text(candidate.id) || !text(candidate.revision) || !text(candidate.requirement) ||
      !text(candidate.product) || !text(candidate.unit) ||
      !instant(candidate.start) || !instant(candidate.finish) || candidate.finish<=candidate.start)
    return {...base,state:'candidate-unavailable',missing:['verified-production-proposal']};

  function scenario(plan, evidence) {
    if (!evidence || evidence.candidate!==plan.id || evidence.revision!==plan.revision ||
        evidence.study!==study.id || evidence.warehouse!==warehouse || evidence.zone!==zone ||
        !text(evidence.source) || !text(evidence.sourceRevision) || !instant(evidence.availableAt) ||
        evidence.availableAt>study.asOf || (study.evidence==='synthetic'?evidence.authority!=='controlled':evidence.authority!=='authorized'))
      return {missing:['verified-receipt-evidence']};
    const timing=evidence.timing;
    if (!instant(timing?.earliest) || !instant(timing?.latest) || timing.earliest<plan.finish ||
        timing.earliest<study.asOf || timing.latest>study.until || timing.earliest>timing.latest ||
        timing.expected!=null&&(!instant(timing.expected)||timing.expected<timing.earliest||timing.expected>timing.latest))
      return {missing:['verified-receipt-timing']};
    try {
      if (fixed(evidence.quantity)<=0n || fixed(evidence.quantity)>fixed(plan.quantity) ||
          evidence.product!==plan.product || evidence.unit!==plan.unit) return {missing:['verified-receipt-quantity']};
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return {missing:['verified-receipt-quantity']};
    }
    if (![evidence.id,evidence.group,evidence.packaging].every(text) ||
        study.movements.some(m=>m.id===evidence.id||m.movement===evidence.id))
      return {missing:['unique-receipt-and-packing-group']};

    const previous=study.movements.find(m=>m.id===evidence.replaces);
    if (evidence.replaces && (!previous || previous.classification!=='conditional' || previous.kind!=='inbound' ||
        previous.requirement!==plan.requirement || previous.zone!==zone ||
        !study.loads.some(x=>x.id===previous.load && x.product===plan.product && x.unit===plan.unit) ||
        study.movements.some(m=>m.after.includes(previous.id))))
      return {missing:['verified-hypothetical-replacement']};
    const group=study.loads.find(x=>x.id===evidence.group);
    if (group && (group.product!==plan.product || group.unit!==plan.unit || group.packaging!==evidence.packaging))
      return {missing:['verified-receipt-packing-group']};
    const loads=group?study.loads:[...study.loads,{factory,warehouse,id:evidence.group,product:plan.product,
      unit:plan.unit,packaging:evidence.packaging,source:evidence.source}];
    const movement={id:evidence.id,movement:evidence.id,factory,warehouse,zone,load:evidence.group,
      unit:plan.unit,quantity:evidence.quantity,kind:'inbound',classification:'conditional',
      timing,source:evidence.source,revision:evidence.sourceRevision,availableAt:evidence.availableAt,
      requirement:plan.requirement,after:evidence.after??[]};
    const proposed=freezeCapacityStudy({...studyInputs,loads,
      movements:[...study.movements.filter(m=>m.id!==evidence.replaces),movement]});
    const evaluated=evaluateCapacity(proposed);
    const impact=compareCapacityExceedance(proposed,study.movements);
    if (!impact) return {missing:evaluated.missing.length?evaluated.missing:['incomplete-candidate-projection']};
    const rows=evaluated.conservative.measurements.map((m,index)=>{
      const prior=baseline.conservative.measurements[index];
      return {...m,baselinePeak:prior.peak,incrementalPeak:exactOccupancy(decimal12(m.peak.occupancy)-decimal12(prior.peak.occupancy)),
        ...impact.find(x=>x.id===m.id)};
    });
    const state=impact.some(x=>x.baselineBreach&&x.worsens)?'worsens-breach':
      impact.some(x=>!x.baselineBreach&&x.candidateBreach)?'projected-breach':
      impact.some(x=>x.baselineBreach)?'existing-breach':'no-projected-breach';
    return {state, comparison:{revision:proposed.id,binding:evaluated.bindingConstraint, expected:evaluated.expected.complete?evaluated.expected:null,
      conservative:rows, recovery:evaluated.recovery}};
  }

  let comparison;
  try { comparison=scenario(candidate,receipt); }
  catch (error) {
    if (!(error instanceof RangeError)) throw error;
    comparison={missing:['incompatible-physical-evidence']};
  }
  if (!comparison.comparison) return {...base,state:'candidate-unavailable',missing:comparison.missing};
  const options = alternatives.slice(0,4).map(option=>{
    const descriptor={id:option.id,kind:option.kind};
    if (option.kind!=='later-receipt' || !instant(option.receipt?.timing?.earliest) ||
        option.receipt.timing.earliest<=receipt.timing.earliest || option.receipt.quantity!==receipt.quantity ||
        option.receipt.replaces!==receipt.replaces)
      return {...descriptor,state:'unsupported',reason:'unverified-alternative-evidence'};
    if (option.customerCommitment || option.protectedWork)
      return {...descriptor,state:'unsupported',reason:option.customerCommitment?'customer-commitment':'protected-production'};
    let trial;
    try { trial=scenario(candidate,option.receipt); }
    catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return {...descriptor,state:'unsupported',reason:'incompatible-physical-evidence'};
    }
    if (!trial.comparison) return {...descriptor,state:'unsupported',reason:trial.missing[0]};
    return {...descriptor,state:'capacity-only',outcome:trial.state,result:trial.comparison,
      requires:['verified-staging','independent-planning-feasibility','authorized-physical-receipt']};
  });
  return {...base,...comparison,alternatives:options};
}

export function reviewWarehouseCandidateSnapshot(snapshot, requested) {
  if (!snapshot.candidate || !snapshot.warehouse || !snapshot.line) return {state:'unauthorized-scope'};
  const {candidate, capacity, protectedPlan} = snapshot;
  const revision=advisoryDigest([candidate,capacity.approved,capacity.future,capacity.movements,capacity.truncated,protectedPlan]);
  const result={version:advisoryVersion,advisoryOnly:true,revision, snapshotId:advisoryDigest([revision,capacity.asOf,requested.proposal]),
    candidate:{...candidate,proposal:requested.proposal}, warehouse:snapshot.warehouse, resource:capacity.approved?.evidence?.scope??null,
    evidenceRevision:capacity.approved?.revision??null, coverage:'incomplete', missing:[], comparison:null,alternatives:[]};
  if (requested.expected && requested.expected!==revision) return {...result,state:'stale',missing:['capacity-revision-changed']};
  if (!capacity.approved) return {...result,state:'unconfigured',missing:['approved-warehouse-limits']};
  if (candidate.status!=='planned' || candidate.actual_start || candidate.planning_locked_at)
    return {...result,state:'candidate-unavailable',missing:['protected-production']};
  const {factory,warehouse}=requested;
  let review;
  try { review=reviewCapacityEvidence({...capacity,factory,warehouse}); }
  catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return {...result,state:'incomplete',missing:['incompatible-physical-evidence']};
  }
  return {...result,state:'incomplete',opening:review.opening,knownBreach:review.knownBreach,
    missing:[...new Set([...review.missing,'reconcile-movement-coverage','verified-receipt-evidence',
      ...(capacity.future?['future-capacity-revision']:[]), ...(protectedPlan.length>100?['protected-plan-truncated']:[])])]};
}

export function warehouseAdvisoryScope(input) {
  const uuid = value=>typeof value==='string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
  const {factory,warehouse,item,line,start,finish,expected} = input??{};
  if (!uuid(factory)||!uuid(warehouse)||!uuid(item)||!uuid(line) || !instant(start)||!instant(finish)||start>=finish ||
      Date.parse(finish)-Date.parse(start)>45*86400000 ||
      (expected!=null && (typeof expected!=='string'||!/^[\da-f]{64}$/i.test(expected))))
    throw Object.assign(Error('invalid Warehouse advisory scope'),{code:'22023'});
  return {factory,warehouse,item,line,proposal:{line,start,finish},expected:expected??null};
}
