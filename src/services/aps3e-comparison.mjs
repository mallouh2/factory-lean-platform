import {compareExact, readExactDecimal} from './aps3d-capital.mjs';
import {fixedWorkRevision,replayControlledContinuity} from './aps3e-continuity.mjs';

const version='aps3e-comparison-v1';
const exact=readExactDecimal;
const text=value=>typeof value==='string'&&value.trim().length>0;
const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const sameScope=(a,b)=>['factory','product','unit','line','run','order','configuration','recipe','specification','basis']
  .every(key=>a?.[key]===b[key]);
const tied=(row,study)=>sameScope(row,study.scope)&&text(row.source)&&text(row.revision)&&
  instant(row.availableAt)&&row.availableAt<=study.asOf;

function numeric(value) {
  if (value==null) return null;
  if (typeof value==='number') return Number.isSafeInteger(value)?[BigInt(value),1n]:null;
  if (typeof value!=='string') return null;
  const ratio=/^(-?\d{1,90})\/([1-9]\d{0,89})$/.exec(value);
  if (ratio) return [BigInt(ratio[1]),BigInt(ratio[2])];
  const decimal=/^(-?)(0|[1-9]\d{0,89})(?:\.(\d{1,90}))?$/.exec(value);
  if (!decimal) return null;
  const [,sign,whole,part='']=decimal;
  return [BigInt(sign+whole+part),10n**BigInt(part.length)];
}

function fixedBaseline(study, currentRevision) {
  const evidence=study.fixedService;
  const fixed=study.production?.fixedWork;
  if (!tied(evidence,study)||!Array.isArray(fixed)||fixed.length>100||
      !text(currentRevision)||evidence.fixedRevision!==currentRevision||
      fixedWorkRevision(fixed)!==currentRevision||evidence.coverage!=='complete-fixed-service'||
      evidence.authority!=='controlled-checked-baseline'||
      !Array.isArray(evidence.shortages)||evidence.shortages.length>100) return {state:'unknown',issues:[]};
  const issues=evidence.shortages.map(row=>({id:row?.id,kind:row?.kind,reason:row?.reason}));
  if (issues.some(row=>!text(row.id)||!['customer','required'].includes(row.kind)||!text(row.reason)))
    return {state:'unknown',issues:[]};
  let unknown=false;
  for (const row of fixed) {
    if (!['customer','required','other-approved'].includes(row.kind)||!text(row.id)||
        row.factory!==study.scope.factory||!instant(row.from)||!instant(row.until)||row.from>=row.until) {
      unknown=true;
      continue;
    }
    if (row.kind==='other-approved') continue;
    if (!instant(row.due)||!instant(row.serviceAt)||row.serviceAt<row.until) unknown=true;
    else if (row.serviceAt>row.due) issues.push({id:row.id,kind:row.kind,reason:'late-fixed-service'});
  }
  if (new Set(fixed.map(row=>row.id)).size!==fixed.length) unknown=true;
  const lines = Map.groupBy(fixed.filter(row=>text(row.line)&&instant(row.from)&&instant(row.until)),row=>row.line);
  for (const intervals of lines.values()) {
    intervals.sort((a,b)=>a.from.localeCompare(b.from));
    if (intervals.some((row,i)=>i>0&&intervals[i-1].until>row.from))
      issues.push({id:intervals[0].line,kind:'approved-work',reason:'overlapping-fixed-work'});
  }
  const state=issues.length?'infeasible':unknown?'unknown':'feasible';
  return {state,issues,revision:currentRevision,unchanged:true,
    service:{customer:fixed.filter(row=>row.kind==='customer').length,required:fixed.filter(row=>row.kind==='required').length}};
}

const metrics={
  setup:{direction:1,values:row=>[row.benefit.setupMinutesAvoided]},
  scrap:{direction:1,values:row=>[row.benefit.startupScrapKgAvoided]},
  changeovers:{direction:1,values:row=>[row.benefit.changeoversAvoided]},
  futureProduction:{direction:1,values:row=>[row.benefit.futureProductionAvoided]},
  demandCoverage:{direction:1,values:row=>[row.demandCovered]},
  runtime:{direction:-1,values:row=>[row.runtimeMs]},
  inventory:{direction:-1,values:row=>[row.quantity]},
  holdingDuration:{direction:-1,values:row=>[row.benefit.holdingMs]},
  capital:{direction:-1,values:row=>[row.capitalExposure]},
  warehouse:{direction:-1,values:row=>row.warehouse?.map(point=>point.candidatePeak)??null},
  budget:{direction:-1,values:row=>[row.payment?.budgetConsumed]},
  cash:{direction:-1,values:row=>[row.payment?.incrementalCash]},
  acquisition:{direction:-1,values:row=>[row.materialAcquisition?.amount]},
  holdingCost:{direction:-1,values:row=>[row.benefit.costExposure?.holding]},
  conversion:{direction:-1,values:row=>[row.benefit.costExposure?.conversion]},
  handling:{direction:-1,values:row=>[row.benefit.costExposure?.handling]},
  obsolescence:{direction:-1,values:row=>[row.obsolescence]}
};

function compareMetric(a,b,key) {
  if (key==='cash' && a.payment?.date!==b.payment?.date &&
      !(a.payment?.incrementalCash==='0'&&b.payment?.incrementalCash==='0')) return null;
  if (key==='warehouse' && JSON.stringify(a.warehouse?.map(row=>[row.id,row.dimension,row.unit]))!==
      JSON.stringify(b.warehouse?.map(row=>[row.id,row.dimension,row.unit]))) return null;
  const {direction,values}=metrics[key];
  const x=values(a), y=values(b);
  if (!x?.length||x.length!==y?.length) return null;
  const left=x.map(numeric),right=y.map(numeric);
  if (left.includes(null)||right.includes(null)) return null;
  return left.map((value,i)=>Math.sign(Number(compareExact(value,right[i])))*direction);
}

function dominates(a,b,dimensions) {
  const comparisons=dimensions.map(key=>compareMetric(a,b,key));
  if (comparisons.includes(null)) return false;
  const signs=comparisons.flat();
  return signs.every(sign=>sign>=0)&&signs.some(sign=>sign>0);
}

function priorityFrontier(frontier,priorities) {
  let rows=frontier;
  for (const key of priorities) {
    if (rows.length<2) break;
    const comparable=rows.every(a=>rows.every(b=>compareMetric(a,b,key)!==null));
    if (!comparable) return rows;
    const next=rows.filter(a=>!rows.some(b=>dominates(b,a,[key])));
    // Multi-axis trade-offs remain open. A later priority can break exact ties only.
    if (next.some(a=>next.some(b=>compareMetric(a,b,key).some(sign=>sign!==0)))) return next;
    rows=next;
  }
  return rows;
}

function policyFor(study) {
  const policy=study.rankingPolicy;
  if (!tied(policy,study)||policy.authority!=='controlled-comparison-policy') return null;
  if (policy.mode==='economics') return policy;
  const dimensions=policy.dimensions,priorities=policy.priorities??[];
  if (policy.mode!=='dominance'||!Array.isArray(dimensions)||!dimensions.length||
      !dimensions.every(key=>Object.hasOwn(metrics,key))||new Set(dimensions).size!==dimensions.length||
      !Array.isArray(priorities)||new Set(priorities).size!==priorities.length||
      !priorities.every(key=>dimensions.includes(key))) return null;
  const applicable=dimensions.filter(key=>key!=='budget'||study.finance?.settings?.active?.input.budget!==null);
  if (!applicable.length) return null;
  return {...policy,dimensions:applicable,priorities:priorities.filter(key=>applicable.includes(key))};
}

const noLot=baseline=>({quantity:'0',state:baseline.state==='feasible'?'feasible':'baseline-unverified',
  additionalInventory:'0',productiveRuntimeMs:0,incrementalNetBenefit:'0'});

export function compareControlledOpportunity(opportunity, evidence, {observeChecks}={}) {
  const replay=replayControlledContinuity(opportunity,evidence,{compareMenu:true,observeChecks});
  const result={version,advisoryOnly:true,operational:false,evidenceClass:'controlled-study',opportunity:replay.opportunity,
    cutoff:replay.cutoff,evidenceRevision:replay.evidenceRevision??null,continuity:{state:replay.state,
      reason:replay.reason,remaining:replay.remaining,terminal:replay.terminal},
    maxSupportedTestedQuantity:null,preferred:null,action:null,alternatives:[noLot({state:'unknown'})],frontier:[]};
  if (replay.state!=='comparison-ready') return {...result,state:'evidence-incomplete',reason:replay.constraint??replay.reason};
  const study=evidence.reassessment;
  const baseline=fixedBaseline(study,evidence.currentBaseline);
  const {menu}=replay;
  const tested=menu.evaluated??study.trials.map(trial=>({quantity:trial.quantity,
    blockers:menu.state==='unavailable'?[menu.binding]:[],missing:menu.missing??[]}));
  const alternatives=tested.map(row=>({...row,state:row.blockers.length?'infeasible':row.missing.length||
    !row.benefit?'unsupported':'feasible'})).sort((a,b)=>Math.sign(Number(compareExact(exact(a.quantity),exact(b.quantity)))));
  const feasible=alternatives.filter(row=>row.state==='feasible');
  const max=feasible.at(-1)?.quantity??null;
  const nextBlocked=max===null?null:alternatives.find(row=>compareExact(exact(row.quantity),exact(max))>0n &&
    row.blockers.length);
  const base={...result,continuity:{...result.continuity,state:'verified'},baseline,
    alternatives:[noLot(baseline),...alternatives],testedCount:alternatives.length,
    eventCheckCount:alternatives.filter(row=>row.checks).length,quantityLimits:menu.quantityLimits??null,
    limitingConstraint:nextBlocked?.blockers[0]??menu.binding??null,
    maxSupportedTestedQuantity:baseline.state==='feasible'?max:null};
  if (baseline.state!=='feasible') return {...base,state:baseline.state==='infeasible'?'opportunity-infeasible':'evidence-incomplete',
    reason:'fixed-service-baseline'};
  if (!feasible.length) {
    const incomplete=alternatives.some(row=>row.state==='unsupported')||menu.state==='incomplete';
    const noDemand=menu.binding==='eligible-demand'&&menu.quantity==='0';
    const chooseZero=!incomplete&&(noDemand||alternatives.length>0);
    return {...base,state:incomplete?'evidence-incomplete':noDemand?'no-opportunity-justified':'opportunity-infeasible',
      reason:menu.missing?.[0]??menu.binding??'no-supported-tested-candidate',
      action:chooseZero?'no-optional-production':null,preferred:chooseZero?'0':null,frontier:chooseZero?['0']:[]};
  }

  const riskAccepted=feasible.filter(row=>row.benefit.holdingSupported);
  const policy=policyFor(study);
  if (!policy||riskAccepted.length!==feasible.length)
    return {...base,state:'evidence-incomplete',reason:!policy?'comparison-policy':'holding-risk'};
  if (policy.mode==='economics') {
    const supported=riskAccepted.filter(row=>row.benefit.economics?.modelRevision===policy.modelRevision&&
      row.benefit.economics?.currency===policy.currency&&numeric(row.benefit.economics?.net)!==null);
    if (supported.length!==feasible.length)
      return {...base,state:'evidence-incomplete',reason:'comparable-economic-evidence'};
    const positive=supported.filter(row=>numeric(row.benefit.economics.net)[0]>0n);
    if (!positive.length) return {...base,state:'no-opportunity-justified',preferred:'0',action:'no-optional-production',
      reason:'nonpositive-incremental-net-benefit',frontier:['0']};
    const best=positive.reduce((value,row)=>compareExact(value,numeric(row.benefit.economics.net))>=0n?
      value:numeric(row.benefit.economics.net),[0n,1n]);
    return decision(base,positive.filter(row=>compareExact(numeric(row.benefit.economics.net),best)===0n),
      'expected-incremental-net-benefit',true);
  }

  const supported=riskAccepted.filter(row=>row.benefit.justified);
  const missingBenefit=riskAccepted.some(row=>!row.benefit.justified &&
    [row.benefit.setupMinutesAvoided,row.benefit.startupScrapKgAvoided,row.benefit.futureProductionAvoided].includes(null));
  if (missingBenefit) return {...base,state:'evidence-incomplete',reason:'matched-operational-benefit'};
  if (!supported.length) return {...base,state:'no-opportunity-justified',preferred:'0',action:'no-optional-production',
    reason:'no-supported-operational-benefit',frontier:['0']};
  const withDominance=base.alternatives.map(row=>row.benefit?{...row,dominatedBy:
    supported.filter(other=>dominates(other,row,policy.dimensions)).map(other=>other.quantity)}:row);
  const frontier=supported.filter(row=>!supported.some(other=>dominates(other,row,policy.dimensions)));
  const complete=frontier.every(row=>policy.dimensions.every(key=>compareMetric(row,row,key)!==null));
  if (!complete) return {...base,alternatives:withDominance,frontier:frontier.map(row=>row.quantity),
    state:'evidence-incomplete',reason:'applicable-comparison-dimension'};
  const narrowed=priorityFrontier(frontier,policy.priorities);
  return decision({...base,alternatives:withDominance},narrowed,
    narrowed.length<frontier.length?'approved-decision-priority':'supported-dominance',false);
}

function decision(base, choices, reason, monetary) {
  if (choices.length!==1) return {...base,state:'multiple-supported-alternatives',reason:'unresolved-trade-off',
    frontier:choices.map(row=>row.quantity)};
  const row=choices[0];
  return {...base,state:'supported-preferred-alternative',reason,frontier:[row.quantity],preferred:row.quantity,
    action:monetary?'supported-advisory':'operational-scenario',summary:{quantity:row.quantity,
      setupMinutesAvoided:row.benefit.setupMinutesAvoided,startupScrapKgAvoided:row.benefit.startupScrapKgAvoided,
      demandCovered:row.demandCovered}};
}

export function reviewCanonicalComparison(continuity) {
  return {version,state:continuity.state.startsWith('outside-')?continuity.state:'evidence-incomplete',
    snapshot:continuity.snapshot??null,continuity:continuity.state,reason:continuity.reason??'canonical-source-scope',
    preferred:null,maxSupportedTestedQuantity:null,operational:false,missing:continuity.missing??[]};
}
