import {createHash} from 'node:crypto';
import {capableLines, workingCalendar, workingSegments} from '../utils/planning.mjs';
import {formatLocalInput} from '../utils/manufacturing.mjs';
import {reconcileDemandCoverage} from './aps3a-coverage.mjs';
import {assessWarehouseAdvisory} from './aps3c-advisory.mjs';
import {addExact, compareExact, formatExactDecimal, readExactDecimal} from './aps3d-capital.mjs';
import {advisoryContext, inventoryAdvisory, purchasingAdvisory} from './aps3d-financial-advisory.mjs';
import {verifyCanonicalShadowOpening} from './aps3b-shadow-opening.mjs';

const HOUR = 3_600_000;
const version = 'aps3e-opportunity-v1';
const zero = [0n, 1n];
const units = ['meter', 'piece', 'kg'];
const text = value => typeof value === 'string' && value.trim().length > 0;
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const amount = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/.test(value);
const quantity = (value, unit) => amount(value) &&
  (unit !== 'piece' || readExactDecimal(value)[1] === 1n);
const parse = readExactDecimal;
const fmt = formatExactDecimal;
const quotient = ([n, d], [a, b]) => n * b / (d * a);
const add = ([n, d], [a, b]) => [n * b + a * d, d * b];
const subtract = (a, [n, d]) => add(a, [-n, d]);
const times = ([n, d], [a, b]) => [n * a, d * b];
const sum = values => values.reduce((total, value) => addExact(total, parse(value)), zero);
const positive = value => amount(value) && parse(value)[0] > 0n;

function requireEvidence(condition, reason) {
  if (!condition) throw new RangeError(reason);
}

function frozenPlain(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(frozenPlain));
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.freeze(Object.fromEntries(Object.keys(value).sort().map(key => [key, frozenPlain(value[key])])));
  }
  requireEvidence(value === null || typeof value === 'string' || typeof value === 'boolean' ||
    Number.isSafeInteger(value), 'unsupported snapshot value');
  return value;
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const distinct = rows => rows.every(row => text(row?.id)) && new Set(rows.map(row => row.id)).size === rows.length;
const bounded = (rows, count) => Array.isArray(rows) && rows.length <= count;
const tied = (row, scope, asOf) => row?.factory === scope.factory && row.product === scope.product &&
  row.line === scope.line && row.run === scope.run && row.unit === scope.unit && row.basis === scope.basis &&
  text(row.source) && text(row.revision) && instant(row.availableAt) && row.availableAt <= asOf;

export function freezeControlledOpportunity(input) {
  const {scope, asOf, from, expires, through, trials} = input;
  requireEvidence(scope && ['factory','product','line','run','order','recipe','specification','configuration','basis']
    .every(key => text(scope[key])) && units.includes(scope.unit), 'opportunity identity');
  requireEvidence([asOf,from,expires,through].every(instant) && from >= asOf && from < expires &&
    expires <= through && Date.parse(through) - Date.parse(asOf) <= 366 * 24 * HOUR, 'opportunity horizon');
  requireEvidence(bounded(trials, 12) && trials.every(trial => quantity(trial?.quantity,scope.unit) &&
    positive(trial.quantity)) && new Set(trials.map(trial => fmt(parse(trial.quantity)))).size === trials.length,
  'opportunity candidate menu');
  const content = frozenPlain({...input, version, evidenceClass:'controlled-study'});
  return Object.freeze({...content, id:hash(content)});
}

function demandBound(study) {
  const {scope, asOf, expires, through, demand, coverage} = study;
  if (!tied(demand, scope, asOf) || !instant(demand.consumeAt) || demand.consumeAt < expires ||
      demand.consumeAt > through || !quantity(demand.quantity, scope.unit)) return null;
  if (['experimental','descriptive','unknown'].includes(demand.kind)) return {reason:'qualified-optional-demand'};
  if (demand.kind === 'forecast') {
    const issue = demand.issue;
    const gate = study.forecastGate;
    if (!tied(gate, scope, asOf) || !tied(issue, scope, asOf) ||
        gate.qualification !== 'qualified' || gate.publication !== 'operationally-activated' ||
        gate.issueRevision !== issue.revision || issue.target !== 'delivery-requirements' ||
        !instant(issue.validThrough) || issue.validThrough < demand.consumeAt ||
        issue.quantity !== demand.quantity)
      return {reason:'qualified-optional-demand'};
  } else if (demand.kind !== 'controlled-consumption') return null;
  if (!tied(coverage,scope,asOf) || coverage.input?.product?.id !== scope.product ||
      coverage.input.product.unit !== scope.unit || !bounded(coverage.input.demand,100) ||
      !distinct(coverage.input.demand) || !bounded(coverage.input.links,500) ||
      ![coverage.input.items,coverage.input.events,coverage.input.purchased].every(Array.isArray) ||
      !coverage.input.stock) return null;
  const reconciled = reconcileDemandCoverage(coverage.input);
  // The current coverage API reports timing as unknown. A controlled dated
  // bridge accounts for that explicitly before using the reconciliation.
  if (reconciled.status !== 'ready' || reconciled.net === null || reconciled.otherUnits ||
      coverage.datedThrough !== through || !bounded(demand.confirmedIds,100) ||
      new Set(demand.confirmedIds).size !== demand.confirmedIds.length) return null;
  const confirmed = new Map(reconciled.orders.map(row => [row.id,row]));
  if (!demand.confirmedIds.every(id => confirmed.has(id)) ||
      (demand.kind === 'forecast' && (!Array.isArray(demand.issue.representedConfirmed) ||
        JSON.stringify([...demand.confirmedIds].sort()) !==
        JSON.stringify([...demand.issue.representedConfirmed].sort())))) return null;
  const required = coverage.required;
  const remainingSupply = coverage.remainingSupply;
  if (!bounded(required,100) || !bounded(remainingSupply,100) || !distinct([...required,...remainingSupply]) ||
      ![...required,...remainingSupply].every(row => tied(row,scope,asOf) && quantity(row.quantity,scope.unit) &&
        instant(row.at) && !confirmed.has(row.id))) return null;
  const allocatedItems = new Set(reconciled.supply.map(row => row.id));
  if (!remainingSupply.every(row => !allocatedItems.has(row.id) && row.disposition === 'unallocated-after-fixed')) return null;
  // Phase 3A protects every outstanding confirmed requirement first. This
  // residual adds only unused stock and distinct dated supply after fixed work.
  const openConfirmed = sum(demand.confirmedIds.map(id => confirmed.get(id).outstanding));
  const unusedStock = subtract(parse(reconciled.stock.free),parse(reconciled.categories.other));
  const protectedAndIncoming = sum([...required,...remainingSupply]
    .filter(row => row.at <= demand.consumeAt).map(row => row.quantity));
  const residual = subtract(subtract(subtract(parse(demand.quantity),openConfirmed),unusedStock),protectedAndIncoming);
  return {remaining:compareExact(residual,zero)>0n?residual:zero, consumeAt:demand.consumeAt};
}

function productionBounds(study) {
  const {scope, asOf, from, expires, production} = study;
  if (!tied(production,scope,asOf) || production.recipe !== scope.recipe ||
      production.configuration !== scope.configuration || production.specification !== scope.specification ||
      !positive(production.increment) || !quantity(production.increment,scope.unit) ||
      !positive(production.rate) || production.calendar?.id !== scope.factory ||
      !text(production.calendar?.timezone) ||
      ![production.lines,production.centers,production.capabilities].every(rows => bounded(rows,100) &&
        rows.every(row => row.factory_id === scope.factory))) return {missing:'rate-increment-or-configuration'};
  const order = {product_id:scope.product,unit:scope.unit};
  if (!capableLines(order,production.lines,production.centers,production.capabilities).some(line => line.id===scope.line))
    return {limit:'line-compatibility'};
  const centers = new Set(production.centers.filter(row => row.line_id===scope.line && !row.archived).map(row => row.id));
  const rates = production.capabilities.filter(row => centers.has(row.work_center_id) && row.product_id===scope.product);
  if (!rates.every(row => row.rate_unit===scope.unit && positive(row.rate) &&
      compareExact(parse(row.rate),parse(production.rate))===0n)) return {missing:'verified-continuous-rate'};
  const calendar = workingCalendar(production.calendar);
  if (!calendar) return {missing:'working-calendar'};
  let segments;
  try {
    segments = workingSegments(Date.parse(from), Date.parse(expires), calendar, production.calendar.timezone);
  } catch (error) {
    if (error instanceof RangeError) return {missing:'working-calendar'};
    throw error;
  }
  const work = segments.find(row => row.start===Date.parse(from));
  if (!work) return {limit:'working-calendar'};
  const baseline = production.fixedWork;
  const holds = production.maintenance;
  if (!bounded(baseline,100) || !bounded(holds,100) || !distinct([...baseline,...holds]) ||
      ![...baseline,...holds].every(row => row?.factory===scope.factory && instant(row.from) &&
        instant(row.until) && row.until>row.from && text(row.line) && text(row.revision)) ||
      !baseline.every(row => ['customer','required','other-approved'].includes(row.kind) &&
        (row.kind==='other-approved' || instant(row.due)) &&
        (row.serviceAt==null || instant(row.serviceAt) && row.serviceAt>=row.until)) ||
      !holds.every(row => row.kind==='maintenance'))
    return {missing:'fixed-work-or-maintenance'};
  const predecessor = baseline.find(row => row.id===scope.order && row.line===scope.line);
  const predecessorEnd = study.continuity?.mode==='observed' && instant(study.sourceBoundary) &&
    study.sourceBoundary<=from ? study.sourceBoundary : from;
  if (!predecessor || predecessor.product!==scope.product || predecessor.unit!==scope.unit ||
      predecessor.configuration!==scope.configuration || predecessor.recipe!==scope.recipe ||
      predecessor.specification!==scope.specification || predecessor.until!==predecessorEnd)
    return {missing:'adjacent-source-production'};
  const limits = [{at:work.finish, rule:work.finish===Date.parse(expires)?'continuous-time':'working-calendar'}];
  for (const row of [...baseline,...holds]) {
    if (row.line===scope.line && row.until>from && Date.parse(row.from)<work.finish) {
      limits.push({at:Math.max(Date.parse(from),Date.parse(row.from)), rule:row.kind==='customer'?'confirmed-customer':
        row.kind==='required'?'required-replenishment':row.kind==='other-approved'?'approved-work':'maintenance'});
    }
  }
  limits.sort((a,b) => a.at-b.at);
  return {baseline, time:limits[0], rate:parse(production.rate), step:parse(production.increment)};
}

function materialBound(study, step) {
  const {scope, asOf, from, material} = study;
  if (!tied(material,scope,asOf) || material.recipe!==scope.recipe || !bounded(material.inputs,30) ||
      !distinct(material.inputs) || material.inputs.length===0) return null;
  const seen = new Set(material.inputs.map(input => input.id));
  const available = [];
  for (const input of material.inputs) {
    const {unit, perUnit, supply, protectedAmounts} = input;
    if (!units.includes(unit) || !positive(perUnit) || !bounded(supply,100) || !bounded(protectedAmounts,100) ||
        !distinct([...supply,...protectedAmounts]) ||
        ![...supply,...protectedAmounts].every(row => !seen.has(row.id) && row.material===input.id &&
          row.materialUnit===unit && tied(row,scope,asOf) && quantity(row.quantity,unit) && instant(row.at)) ||
        !supply.every(row => ['usable','held','unverified'].includes(row.state))) return null;
    [...supply,...protectedAmounts].forEach(row => seen.add(row.id));
    const received = sum(supply.filter(row => row.state==='usable' && row.at<=from).map(row => row.quantity));
    // Do not borrow any of this opening pool from protected reservations.
    const protectedUse = sum(protectedAmounts.map(row => row.quantity));
    const free = compareExact(received,protectedUse)>0n?subtract(received,protectedUse):zero;
    available.push({id:input.id,unit,perUnit, steps:quotient(free,times(parse(perUnit),step))});
  }
  return available;
}

function checks(study, trial, candidate, demand, detailed) {
  const {scope, asOf, through, warehouse, finance} = study;
  const report = {warehouse:'unknown', inventoryCapital:'unknown', cash:'unknown', reserve:'unknown', budget:'unknown'};
  const impact = {warehouse:null, inventoryChange:null, payment:null};
  if (tied(warehouse,scope,asOf) && warehouse.study?.scope.factory===scope.factory &&
      warehouse.study.evidence==='synthetic' && warehouse.study.asOf===asOf && warehouse.study.until===through &&
      tied(trial.receipt,scope,asOf) && trial.receipt.quantity===candidate.quantity &&
      trial.receipt.timing?.latest<=demand.consumeAt) {
    const {warehouse:site,zone} = warehouse.study.scope;
    const candidateScope = {...candidate,warehouse:site,zone,evidenceRevision:warehouse.study.id};
    const result = assessWarehouseAdvisory({study:warehouse.study, coverage:warehouse.coverage,
      candidate:candidateScope, receipt:trial.receipt});
    if (result.state==='no-projected-breach') report.warehouse='within';
    else if (['projected-breach','existing-breach','worsens-breach'].includes(result.state)) report.warehouse='breach';
    impact.warehouse = result.comparison?.conservative.map(row => ({...(detailed?{id:row.id}:{}),dimension:row.dimension,unit:row.unit,
      baselinePeak:row.baselinePeak.occupancy,candidatePeak:row.peak.occupancy,at:row.peak.at,
      minimumHeadroom:row.minimumHeadroom}))??null;
  }
  if (!tied(finance,scope,asOf) || !finance.settings?.active)
    return {report,impact};
  const settings = finance.settings;
  const zone = study.production.calendar.timezone;
  if (settings.today!==formatLocalInput(asOf,zone).slice(0,10)) return {report,impact};
  const context = advisoryContext(scope.factory,candidate,settings);
  const capital = trial.capital;
  if (tied(capital,scope,asOf) && finance.capitalStudy?.asOf===asOf && finance.capitalStudy.end===through &&
      capital.candidate?.requirement===candidate.id && capital.quantity===candidate.quantity &&
      !capital.candidate.replace?.length &&
      capital.candidate.events?.filter(row => row.kind==='complete' && row.slice?.item===scope.product &&
        row.slice.unit===scope.unit && row.slice.run===scope.run && row.outputQuantity===candidate.quantity &&
        row.at===candidate.finish).length===1 &&
      finance.capitalStudy.ceilings?.every(limit => limit.amount===settings.active.input.ceiling)) {
    try {
      const estimate = inventoryAdvisory(scope.factory,candidate,settings,{
        revision:context.financeRevision,candidateRevision:candidate.revision,study:finance.capitalStudy,candidate:capital.candidate
      },{includeDatedExposure:detailed});
      impact.inventoryChange = estimate.change;
      if (detailed) impact.capitalExposure = estimate.maximumDatedIncrease??null;
      if (estimate.state==='breach') report.inventoryCapital='breach';
      else if (estimate.state==='within' && context.currency && settings.active.input.ceiling!==null &&
          estimate.change!==null) report.inventoryCapital='within';
      else if (estimate.state==='unconfigured' && settings.active.input.ceiling===null && estimate.change!==null)
        report.inventoryCapital='unconfigured';
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }

  // Dated outgoings use the same 3D.4 inclusion and budget contract.
  // Require an explicit date and a finance horizon containing the study.
  if (!tied(trial.payment,scope,asOf) || trial.payment.quantity!==candidate.quantity ||
      trial.payment.coverage!=='all-candidate-cash-effects' || !text(trial.payment.date) || !text(context.end) ||
      formatLocalInput(through,zone).slice(0,10)>=context.end) return {report,impact};
  const cash = purchasingAdvisory(scope.factory,candidate,settings,{...trial.payment,basis:context.basis});
  if (amount(cash.fundingGap)) report.cash = positive(cash.fundingGap)?'breach':'within';
  if (amount(cash.reserveShortfall)) report.reserve = positive(cash.reserveShortfall)?'breach':'within';
  if (amount(cash.budgetShortfall)) report.budget = positive(cash.budgetShortfall)?'breach':'within';
  else if (cash.total!==undefined && !context.hasBudget && settings.active.input.budget===null)
    report.budget='unconfigured';
  if (cash.paymentDate) impact.payment = {date:cash.paymentDate,currency:cash.currency,incrementalCash:cash.incremental,
    reserveShortfall:cash.reserveShortfall,fundingGap:cash.fundingGap,budgetShortfall:cash.budgetShortfall};
  if (detailed && impact.payment) impact.payment.budgetConsumed = report.budget==='within'||report.budget==='breach'?
    (trial.payment.budgetTreatment==='included'?'0':cash.total):null;
  return {report,impact};
}

function matchesFuture(study,candidate,demand,future) {
  const {scope,asOf,through}=study;
  return tied(future,scope,asOf) && text(future.id) && future.demandRevision===study.demand.revision &&
    future.role==='matched-discretionary-baseline' && future.id!==scope.order &&
    !study.production.fixedWork.some(row=>row.id===future.id) &&
    future.recipe===scope.recipe && future.specification===scope.specification && future.configuration===scope.configuration &&
    instant(future.from) && future.from>candidate.finish && instant(future.until) && future.until>future.from &&
    future.until<=demand.consumeAt && future.until<=through && text(future.setupSource) &&
    text(future.setupRevision) && quantity(future.quantity,scope.unit) && positive(future.quantity);
}

function benefits(study, candidate, demand) {
  const {scope, asOf, benefit, risk} = study;
  const future = benefit?.future;
  const matched = tied(benefit,scope,asOf) && matchesFuture(study,candidate,demand,future) &&
    compareExact(parse(future.quantity),parse(candidate.quantity))===0n;
  const setup = matched && amount(future.setupMinutes)?future.setupMinutes:null;
  const scrap = matched && amount(future.startupScrapKg)?future.startupScrapKg:null;
  const holdingMs = Date.parse(demand.consumeAt)-Date.parse(candidate.finish);
  const riskSupported = tied(risk,scope,asOf) && risk.policy==='controlled-holding' &&
    instant(risk.consumeBy) && demand.consumeAt<=risk.consumeBy;
  const economics = benefit?.economics;
  let expectedFinancialSavings = null;
  if (matched && tied(economics,scope,asOf) && economics.futureRevision===future.revision &&
      /^[A-Z]{3}$/.test(economics.currency) && economics.currency===study.finance?.settings?.active?.input.currency &&
      [economics.avoidedSetupCost,economics.holdingPerUnitPeriod,economics.otherIncrementalCost].every(amount) &&
      Number.isSafeInteger(economics.holdingPeriodMs) && economics.holdingPeriodMs>0) {
    const periods = BigInt(Math.ceil(holdingMs/economics.holdingPeriodMs));
    const carryingCost = times(times(parse(economics.holdingPerUnitPeriod),parse(candidate.quantity)),[periods,1n]);
    expectedFinancialSavings = fmt(subtract(subtract(parse(economics.avoidedSetupCost),carryingCost),
      parse(economics.otherIncrementalCost)));
  }
  return {setupMinutesAvoided:setup, startupScrapKgAvoided:scrap, holdingMs,
    expectedFinancialSavings, savingsCurrency:expectedFinancialSavings===null?null:economics.currency, realizedSavings:null,
    justified:riskSupported&&(positive(setup)||positive(scrap)||positive(expectedFinancialSavings)) &&
      (expectedFinancialSavings===null||!expectedFinancialSavings.startsWith('-'))};
}

function menuBenefits(study, candidate, demand, trial) {
  const {scope,asOf,benefit,risk}=study;
  const holdingMs=Date.parse(demand.consumeAt)-Date.parse(candidate.finish);
  const holdingSupported=tied(risk,scope,asOf) && risk.policy==='controlled-holding' &&
    instant(risk.consumeBy) && demand.consumeAt<=risk.consumeBy;
  const {costExposure,holdingValue,costComplete}=menuCosts(study,candidate,trial,holdingMs);
  const missing={setupMinutesAvoided:null,startupScrapKgAvoided:null,changeoversAvoided:null,
    futureProductionAvoided:null,holdingMs,holdingSupported,costExposure,expectedFinancialSavings:null,realizedSavings:null};
  if (!tied(benefit,scope,asOf)) return missing;
  const replacements=trial.replacements;
  const population=benefit.futures??(benefit.future?[benefit.future]:[]);
  const ids=replacements??(benefit.future?.quantity===candidate.quantity?[benefit.future.id]:null);
  if (!bounded(population,12) || !distinct(population) || !bounded(ids,12) || new Set(ids).size!==ids.length)
    return missing;
  const future=ids.map(id=>population.find(row=>row.id===id));
  if (!future.every(row=>matchesFuture(study,candidate,demand,row) &&
      instant(trial.receipt?.timing?.latest) && trial.receipt.timing.latest<=row.from) ||
      new Set(future.map(row=>row.setupRevision+'/'+row.setupSource)).size!==future.length ||
      new Set(future.map(row=>row.requirement??row.id)).size!==future.length) return missing;
  const replaced=sum(future.map(row=>row.quantity));
  if (compareExact(replaced,parse(candidate.quantity))>0n) return missing;
  const aggregate=key=>future.every(row=>amount(row[key]))?fmt(sum(future.map(row=>row[key]))):null;
  const setupMinutesAvoided=aggregate('setupMinutes'),startupScrapKgAvoided=aggregate('startupScrapKg');
  const changeoversAvoided=aggregate('changeovers'),futureProductionAvoided=fmt(replaced);
  let economics=null;
  if (costComplete && future.every(row=>amount(row.avoidedSetupCost))) {
    const {conversion,handling,other}=costExposure;
    const savings=sum(future.map(row=>row.avoidedSetupCost));
    const net=subtract(subtract(savings,holdingValue),sum([conversion,handling,other]));
    economics={modelRevision:benefit.model.revision,...costExposure,net:fmt(net)};
  }
  return {...missing,setupMinutesAvoided,startupScrapKgAvoided,changeoversAvoided,futureProductionAvoided,
    operations:future.map(row=>row.id),economics,expectedFinancialSavings:economics?.net??null,
    justified:[setupMinutesAvoided,startupScrapKgAvoided,changeoversAvoided,futureProductionAvoided].some(positive)};
}

function menuCosts(study,candidate,trial,holdingMs) {
  const {scope,asOf}=study;
  const model=study.benefit?.model,cost=trial.economics;
  if (tied(model,scope,asOf) && model.authority==='controlled-complete-cost' &&
      /^[A-Z]{3}$/.test(model.currency) && model.currency===study.finance?.settings?.active?.input.currency) {
    const matchedCost=tied(cost,scope,asOf) && cost.modelRevision===model.revision && cost.quantity===candidate.quantity;
    const holding=Number.isSafeInteger(model.periodMs) && model.periodMs>0 && amount(model.holdingPerUnitPeriod)?
      times(times(parse(model.holdingPerUnitPeriod),parse(candidate.quantity)),[BigInt(Math.ceil(holdingMs/model.periodMs)),1n]):null;
    const supportedCost=key=>matchedCost && amount(cost[key])?cost[key]:null;
    const conversion=supportedCost('conversion'),handling=supportedCost('handling'),other=supportedCost('other');
    return {costExposure:{currency:model.currency,holding:holding?fmt(holding):null,conversion,handling,other},holdingValue:holding,
      costComplete:matchedCost && cost.coverage==='all-incremental-costs' && Boolean(holding) &&
        [conversion,handling,other].every(amount)};
  }
  return {costExposure:null,costComplete:false};
}

export function evaluateControlledOpportunity(study, {factory, currentSnapshot, compareMenu=false, remaining, observeChecks}) {
  const {id, ...input} = study;
  const base = {version, evidenceClass:'controlled-study', advisoryOnly:true, operational:false, snapshot:id};
  if (factory!==input.scope?.factory) return {state:'outside-factory'};
  if (id!==currentSnapshot || hash(frozenPlain(input))!==id) return {...base,state:'stale'};
  const {scope, asOf, from, expires, continuity, stock} = input;
  const expired = evaluateOpportunityContinuity(study,continuity);
  if (expired.state!=='open') return {...base,...expired};
  const demand = demandBound(input);
  if (!demand?.remaining) return {...base,state:'incomplete',missing:[demand?.reason??'dated-demand-and-stock-coverage']};
  if (demand.remaining[0]===0n) return {...base,state:'unavailable',binding:'eligible-demand',quantity:'0'};
  const work = productionBounds(input);
  if (work.missing) return {...base,state:'incomplete',missing:[work.missing]};
  if (work.limit) return {...base,state:'unavailable',binding:work.limit,quantity:'0'};
  const {step,rate,time,baseline} = work;
  const materials = materialBound(input, step);
  if (!materials) return {...base,state:'incomplete',missing:['dated-material-and-protected-allocations']};
  if (!tied(stock,scope,asOf) || stock.through!==input.through || !quantity(stock.maximum,scope.unit) ||
      !quantity(stock.fixedWorkPeak,scope.unit)) return {...base,state:'incomplete',missing:['dated-stock-maximum']};
  const room = subtract(parse(stock.maximum),parse(stock.fixedWorkPeak));
  const upper = [['eligible-demand',quotient(demand.remaining,step)],
    ['stock-maximum',room[0]>0n?quotient(room,step):0n],
    [time.rule,quotient(times(rate,[BigInt(time.at-Date.parse(from)),BigInt(HOUR)]),step)],
    ...materials.map(row => ['materials:'+row.id,row.steps])];
  if (compareMenu && remaining!=null) upper.push(['unproduced-opportunity',quotient(parse(remaining),step)]);
  upper.sort((a,b) => a[1]<b[1]?-1:a[1]>b[1]?1:0);
  const [binding,steps] = upper[0];
  const upperQuantity = fmt(times(step,[steps,1n]));
  const fixed = baseline.map(({id,kind,line,from,until,due,serviceAt})=>({id,kind,line,from,until,due:due??null,
    serviceAt:serviceAt??null,onTime:due&&serviceAt?serviceAt<=due:null}));
  const matchedBaseline = {through:input.through, fixed, unchanged:true};
  const result = {...base,scope,continuity:continuity.mode,upperQuantity,binding,baseline:matchedBaseline,
    availableMs:time.at-Date.parse(from), eligibleDemand:fmt(demand.remaining)};
  if (compareMenu) result.quantityLimits=Object.fromEntries(upper.map(([key,count])=>[key,fmt(times(step,[count,1n]))]));
  if (steps===0n && !compareMenu) return {...result,state:'unavailable',quantity:'0'};

  const evaluated = [];
  const menu = [...input.trials].sort((a,b)=>Math.sign(Number(compareExact(parse(b.quantity),parse(a.quantity)))));
  for (const trial of menu) {
    const quantity = fmt(parse(trial.quantity));
    const q = parse(quantity);
    const exclusion = compareExact(q,times(step,[quotient(q,step),1n]))!==0n?'production-increment':
      compareExact(q,parse(upperQuantity))>0n?binding:null;
    if (exclusion) {
      if (compareMenu) evaluated.push({quantity,blockers:[exclusion],missing:[]});
      continue;
    }
    const [n,d] = times(q,[BigInt(HOUR)*rate[1],rate[0]]);
    const runtimeMs = Number((n+d-1n)/d);
    if (runtimeMs>time.at-Date.parse(from)) {
      if (compareMenu) evaluated.push({quantity,blockers:[time.rule],missing:[]});
      continue;
    }
    const candidate = {factory,product:scope.product,unit:scope.unit,id:'optional:'+scope.run,requirement:'optional:'+scope.run,
      revision:idOfTrial(scope.basis,quantity),quantity,start:from,finish:new Date(Date.parse(from)+runtimeMs).toISOString()};
    const started = observeChecks?performance.now():0;
    const {report,impact} = checks(input,trial,candidate,demand,compareMenu);
    if (observeChecks) observeChecks(performance.now()-started);
    const blockers = Object.keys(report).filter(key=>report[key]==='breach');
    const missing = Object.keys(report).filter(key=>report[key]==='unknown');
    const evaluation = {quantity, finish:candidate.finish, runtimeMs, checks:report, blockers, missing, ...impact};
    evaluated.push(evaluation);
    if (blockers.length || missing.length) continue;
    const use = materials.map(row => ({id:row.id,unit:row.unit,quantity:fmt(times(parse(row.perUnit),q))}));
    if (compareMenu) {
      evaluation.materialUse=use;
      const acquisition=trial.acquisition, loss=trial.obsolescence;
      evaluation.materialAcquisition=tied(acquisition,scope,asOf) && acquisition.quantity===quantity &&
        acquisition.coverage==='all-additional-material' && acquisition.currency===impact.payment?.currency &&
        amount(acquisition.amount)?{amount:acquisition.amount,currency:acquisition.currency}:null;
      evaluation.obsolescence=tied(loss,scope,asOf) && loss.quantity===quantity && loss.unit===scope.unit &&
        loss.through===input.through && amount(loss.exposedQuantity) &&
        compareExact(parse(loss.exposedQuantity),q)<=0n?loss.exposedQuantity:null;
      evaluation.demandCovered=quantity;
      evaluation.benefit=menuBenefits(input,candidate,demand,trial);
      continue;
    }
    const expected = benefits(input,candidate,demand);
    const limitingTrial = evaluated.find(row => row.blockers.length);
    return {...result,state:expected.justified?'supported-controlled':'scenario',quantity,evaluated,
      binding:quantity===upperQuantity?binding:limitingTrial?.blockers[0]??'tested-candidate-menu',
      comparison:{...matchedBaseline,additionalProduction:quantity,finish:candidate.finish,productiveRuntimeMs:runtimeMs,
        materialUse:use, demandCovered:quantity, downtimeImpact:null, ...impact,
        financial:report, benefit:expected}};
  }
  if (compareMenu) return {...result,state:'menu-evaluated',evaluated,quantity:null};
  const breach = evaluated.find(row=>row.blockers.length);
  const gaps = [...new Set(evaluated.flatMap(row=>row.missing))];
  return {...result,evaluated, state:gaps.length||evaluated.length===0?'incomplete':'unavailable',quantity:null,
    binding:breach?.blockers[0]??binding, missing:gaps.length?gaps:evaluated.length===0?['supported-candidate-menu']:[]};
}

export const idOfTrial = (basis, quantity) => hash([basis,fmt(parse(quantity))]);

export function evaluateOpportunityContinuity(study, event, commitment=null) {
  const {scope,asOf,from,expires} = study;
  const withheld = {state:'incomplete',missing:['physical-continuity']};
  if (!tied(event,scope,asOf) || event.configuration!==scope.configuration ||
      !instant(event.at) || event.at>asOf || event.at>event.availableAt) return withheld;
  const actual = event.produced;
  const accepted = commitment?.quantity ?? '0';
  if (commitment && (!tied(commitment,scope,asOf) || commitment.mode!=='observed' ||
      !quantity(commitment.quantity,scope.unit) || !text(commitment.admission) ||
      event.admission!==commitment.admission || event.mode!=='observed')) return withheld;
  if (!quantity(actual,scope.unit) || !quantity(accepted,scope.unit) ||
      compareExact(parse(actual),parse(accepted))>0n || (positive(actual)&&!text(event.outputRevision))) return withheld;
  const remaining = fmt(subtract(parse(accepted),parse(actual)));
  if (['shutdown','breakdown','configuration-change','ended'].includes(event.state)||asOf>=expires)
    return {state:'expired',produced:actual,expired:remaining};
  if (event.state==='ambiguous') return {state:'incomplete',missing:['physical-continuity'],produced:actual,remaining};
  if (event.mode==='observed' && event.state==='continuous' && asOf===event.at && asOf>=from)
    return {state:'open',mode:'observed',produced:actual,remaining};
  if (event.mode==='projected' && event.state==='conditional' && asOf<=from && !positive(actual) && !commitment)
    return {state:'open',mode:'projected',produced:actual,remaining};
  return withheld;
}

export function reviewCanonicalOpportunity(opening, scope, coverage) {
  if (opening.reason==='productOutsideScope') return {state:'outside-factory',operational:false};
  verifyCanonicalShadowOpening(opening);
  if (opening.scope.factory!==scope.factory || opening.scope.product!==scope.product)
    return {state:'outside-factory',operational:false};
  const {jobs,lines,execution} = opening.groups;
  const line = lines.rows.find(row => row.id===scope.line && row.archived==='false');
  const order = jobs.rows.find(row => row.id===scope.order && row.product_id===scope.product &&
    row.unit===scope.unit && (row.actual_line_id??row.line_id)===scope.line);
  const run = execution.rows.find(row => row.id===scope.run && row.item_id===scope.order &&
    row.line_id===scope.line && row.state==='ACTIVE');
  if (!opening.truncation.some(group=>['jobs','lines','execution'].includes(group)) &&
      (!line || !order || scope.run!==null && !run)) return {state:'outside-source-scope',operational:false};
  const missing = ['approved-holding-and-risk-policy','verified-recipe-specification-and-rate',
    'dated-residual-demand-and-material-custody','measured-warehouse-and-dated-finance','matched-future-setup-evidence'];
  if (!opening.evidenceStatus.forecastQualified || opening.evidenceStatus.operational!==true)
    missing.unshift('qualified-and-activated-demand');
  if (!run || !line || !order || opening.truncation.length) missing.unshift('physical-continuity-and-scope');
  if (coverage?.status!=='ready' || coverage.product.id!==scope.product || coverage.product.unit!==scope.unit || coverage.net===null)
    missing.push('exact-unit-stock-first-coverage');
  return {version, snapshot:opening.id,evidenceClass:opening.evidence, state:'incomplete', missing,
    continuity:run?'observed-run-continuity-unverified':order&&line?'projected-only':'unverified',
    forecastQualified:opening.evidenceStatus.forecastQualified, verifiedWeeks:opening.evidenceStatus.verifiedWeeks,
    coverage:coverage?.status??'unavailable', quantity:null, advisoryOnly:true, operational:false};
}
