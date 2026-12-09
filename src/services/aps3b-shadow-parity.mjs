import {capableLines,durationMs,plannedInterval,proposeSchedule,workingCalendar} from '../utils/planning.mjs';
import {maintenanceOccupancy} from '../utils/maintenance-planning-view.mjs';
import {verifyCanonicalShadowOpening} from './aps3b-shadow-opening.mjs';

const hour=3600000;
const byId=(rows,id)=>rows.find(row=>row.id===id);
const boolean=value=>value===true||value==='true';
const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Independent witnesses for the narrow hourly reference. The Basic side always
// calls the same pure functions as Planning. Nothing here admits a schedule.
export function reviewPlanningRules({order,lines,centers,capabilities,jobs,site,maintenance,now}){
  const rows=[];
  const add=(rule,classification,basic,shadow,detail)=>rows.push({rule,classification,basic,shadow,detail});
  const eligible=lines.filter(l=>!l.archived).filter(l=>centers.some(c=>!c.archived&&c.line_id===l.id&&
    capabilities.some(cap=>cap.work_center_id===c.id&&cap.product_id===order.product_id))).map(l=>l.id).sort();
  const actual=capableLines(order,lines,centers,capabilities).map(l=>l.id).sort();
  add('lineCompatibility',exact(eligible,actual)?'exact-agreement':'confirmed-implementation-discrepancy',actual,eligible,
    'Candidate membership from active capability records. Placement and materials remain separate.');
  const cal=workingCalendar(site);
  for(const id of actual){
    const line=byId(lines,id);
    const basic=durationMs(order,line,centers,capabilities);
    const candidate=centers.filter(c=>!c.archived&&c.line_id===id).flatMap(c=>
      capabilities.filter(cap=>cap.work_center_id===c.id&&cap.product_id===order.product_id));
    const supportedUnits=['meter','piece','kg'];
    const oneRate=candidate.length&&candidate.every(c=>c.rate_unit===order.unit&&supportedUnits.includes(order.unit)&&
      Number.isFinite(Number(c.rate))&&Number(c.rate)>0&&Number(c.rate)===Number(candidate[0].rate)&&
      Number(c.setup_minutes||0)===Number(candidate[0].setup_minutes||0));
    const quantity=Number(order.execution_interrupted_at?order.execution_remaining_quantity:order.target_quantity);
    const canWitness=oneRate&&Number.isFinite(quantity)&&quantity>0;
    if(basic.error||!canWitness){
      add(`duration:${id}`,basic.error&&!canWitness?'exact-agreement':'confirmed-implementation-discrepancy',
        basic.error??basic.totalMs,canWitness?'schedulable':'rejected','Both sides must reject an unsupported rate, setup, unit or quantity.');
      continue;
    }
    const rate=Number(candidate[0].rate),setup=Number(candidate[0].setup_minutes||0);
    const hours=Math.ceil(quantity/rate)+Math.ceil(setup/60);
    add(`duration:${id}`,basic.totalMs===hours*hour?'exact-agreement':'explained-policy-difference',
      {rate,productionMs:basic.productionMs,setupMs:basic.setupMs,totalMs:basic.totalMs},{hours},
      'Basic uses minute precision. The controlled shadow reference needs contiguous whole hours and independent end-to-end authority.');
    const placement=proposeSchedule(order,line,now,jobs,centers,capabilities,now,cal,site.timezone,maintenance);
    add(`requestedPlacement:${id}`,'manual-decision-dependency',placement.error??{start:placement.start,finish:placement.finish},null,
      'Read-only Basic calculation at the requested start. The reference does not resolve planner choice or backend admission.');
  }
  for(const job of jobs.filter(job=>['planned','active'].includes(job.status)&&job.line_id&&job.start_time)){
    const start=Date.parse(job.start_time), finish=Date.parse(job.expected_finish);
    const line=byId(lines,job.line_id);
    const basic=line?plannedInterval(job,line,centers,capabilities,cal,site.timezone):null;
    const documented=Number.isFinite(start)&&Number.isFinite(finish)&&finish>start;
    add(`protectedInterval:${job.id}`,!documented||!basic?'missing-authoritative-evidence':
      basic.start===start&&basic.finish===finish?'exact-agreement':'confirmed-implementation-discrepancy',
      basic?{start:basic.start,finish:basic.finish}:null,documented?{start,finish}:null,
      'Stored interval is protected. Running execution uses independent actual occupancy.');
  }
  return rows;
}

export function reviewCanonicalShadowParity(snapshot){
  verifyCanonicalShadowOpening(snapshot);
  const group=name=>snapshot.groups[name].rows;
  const report={snapshot:snapshot.id,evidence:snapshot.evidence,baseline:'simplified-conventional-reference',rules:[],operational:false};
  const required=['jobs','lines','centers','capabilities','maintenance','maintenanceResources','openStops','execution','transfers','routing'];
  if(snapshot.truncation.some(name=>required.includes(name))){
    report.rules.push({rule:'planningDependencies',classification:'missing-authoritative-evidence',detail:'One or more mandatory scope collections were truncated.'});
    return report;
  }
  const jobs=group('jobs');
  const site=snapshot.site;
  const focusJobs=jobs.filter(row=>row.product_id===snapshot.scope.product&&row.status==='planned');
  const order=focusJobs.find(row=>!row.line_id)??focusJobs[0];
  const now=Date.parse(snapshot.opening.firstStatement);
  const centers=group('centers').map(row=>({...row,archived:boolean(row.archived)}));
  const lines=group('lines').map(row=>({...row,archived:boolean(row.archived)}));
  const schedules=group('maintenance').map(s=>({...s,actual_hold:Boolean(s.hold_started_at&&!s.released_at),
    resources:group('maintenanceResources').filter(r=>r.schedule_id===s.id)}));
  const maintenance=maintenanceOccupancy(schedules,centers,group('transfers'),group('routing'),now,jobs);
  if(order) report.rules.push(...reviewPlanningRules({order,lines,centers,capabilities:group('capabilities'),jobs,site,maintenance,now}));
  else report.rules.push({rule:'representativePlanningItem',classification:'missing-authoritative-evidence'});
  if(!snapshot.truncation.includes('confirmed')) for(const demand of group('confirmed')){
    const values=[demand.confirmed,demand.dispatched,demand.reserved,demand.remaining,demand.unreserved];
    const normalized=values.every(value=>typeof value==='string'&&/^\d+(\.\d+)?$/.test(value));
    const places=normalized?Math.max(...values.map(value=>(value.split('.')[1]??'').length)):0;
    const [ordered,sent,reserved,remaining,unreserved]=normalized?values.map(value=>{
      const [whole,fraction='']=value.split('.');
      return BigInt(whole+fraction.padEnd(places,'0'));
    }):[];
    const outstanding=normalized&&ordered>=sent?ordered-sent:0n;
    const net=normalized&&outstanding>=reserved?outstanding-reserved:0n;
    report.rules.push({rule:`confirmedQuantity:${demand.id}`,classification:!normalized?'missing-authoritative-evidence':
      ordered>=sent&&outstanding>=reserved&&outstanding===remaining&&net===unreserved?'exact-agreement':'confirmed-implementation-discrepancy',
      basic:{unit:demand.unit,confirmed:demand.confirmed,remaining:demand.remaining,reserved:demand.reserved,unreserved:demand.unreserved},
      detail:'Exact decimal reconciliation of the confirmed line and existing reservation, before incoming or scheduling.'});
  }
  report.rules.push(
    {rule:'calendar',classification:'explained-policy-difference',basic:workingCalendar(site),detail:'Basic uses factory-local intervals. Hourly contiguous shadow placement is more restrictive.'},
    {rule:'confirmedDemandAndPriorDispatch',classification:'missing-authoritative-evidence',detail:'Opening line IDs, totals, prior dispatch and approval are captured. Canonical shadow order allocation is outside the supported comparison.'},
    {rule:'reservationsAndMaterialCustody',classification:'unsupported-simulation-feature',detail:'Customer reservations, lot attribution, material custody and shift reservations are distinct sources. Full operational feasibility remains gated.'},
    {rule:'openingExecutionAndAvailableCapacity',classification:'unsupported-simulation-feature',detail:'Active executions remain visible. No known future recovery is inferred, and this calculation is not a capacity certification.'},
    {rule:'maintenanceAdmissionAndOverrides',classification:'manual-decision-dependency',detail:'Stored maintenance reservations and holds are reused. Operational actions still require backend checks and person-specific approval.'},
    {rule:'replenishmentAndTransitionAuthority',classification:'missing-authoritative-evidence',detail:'Fixed Approved stock requirements and authoritative end-to-end replenishment and startup evidence must be validated before genuine comparison.'},
  );
  return report;
}

export function assessProspectiveShadowStudy(opening,parity){
  verifyCanonicalShadowOpening(opening);
  if(parity.snapshot!==opening.id) throw Error('parity is for a different opening snapshot');
  return {version:opening.operations?'aps3b-operational-study-v2':'aps3b-operational-study-v1',opening:opening.id,baseline:parity.baseline,state:'pending',
    required:[...opening.missing,'versionedComparatorPolicy','qualifiedForecastAndIssueReceipt','frozenOutcomePolicy','elapsedExogenousEvidence'],
    requiredBeforeIssue:['opening','scope','comparator','forecastTargetVersionAndIssue','policy','assumptions','observationCutoff','metrics','invalidation'],
    ...opening.operations&&{foundation:{technical:['descriptiveDemand','experimentalForecasts','chronologicalEvaluation','uncertaintyScoring',
      'qualificationContract','prospectiveForecastLedger','syntheticShadowComparison','canonicalOpening','ruleLevelParity'],
    pending:['representativeDemand','authoritativeReplenishmentHorizon','genuineProspectiveOutcomes','genuineUncertaintyCalibration',
      'approvedQualificationPolicy','cohortOperatingMapping','matchedStudyOutcomes','demonstratedUsefulness'],
    technicalStatus:'implemented-and-technically-verified',experimentalStatus:'experimentally-evaluated',evidenceStatus:'pending',
    qualification:'unqualified',activation:'disabled'}},
    evidence:'local-qa-capture',operational:false};
}
