import {createHash} from 'node:crypto';
import {compareLiquidity,projectLiquidity} from './aps3d-liquidity.mjs';
import {compareInventoryCapital,compareExact,readExactDecimal,subtractExact,formatExactDecimal} from './aps3d-capital.mjs';
import {estimateNativeInventory} from './aps3d-financial-settings.mjs';
import {financialAmount,financialPeriodStart} from '../utils/financial-inputs.mjs';

const date=value=>typeof value==='string'&&financialPeriodStart(value,'weekly',0)===value;
const amount=value=>typeof value==='string'&&financialAmount.test(value);
const positive=value=>value!==null&&value!==undefined&&compareExact(readExactDecimal(value),readExactDecimal('0'))>0n;
const difference=(a,b)=>formatExactDecimal(subtractExact(readExactDecimal(a),readExactDecimal(b)));
const max=(a,b)=>compareExact(readExactDecimal(a),readExactDecimal(b))>=0n?a:b;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function advisoryContext(factory,candidate,snapshot){
  const input=snapshot.active?.input;
  const financeRevision=snapshot.active?.revision??null;
  return {basis:digest([factory,candidate,financeRevision,snapshot.today,input?.currency,input?.end,snapshot.positions]),
    financeRevision,today:snapshot.today,currency:input?.currency??null,end:input?.end??null,
    hasBudget:input?.budget!=null};
}

export function inventoryAdvisory(factory,candidate,snapshot,evidence,{includeDatedExposure=false}={}){
  const approved=snapshot.active?.input;
  const estimate=estimateNativeInventory(factory,snapshot);
  const ceiling=approved?.ceiling??null;
  const unresolved={state:ceiling===null?'unconfigured':'incomplete',estimate:estimate.classification,ceiling,change:null,headroom:null};
  // The live callers have no reconciled ownership/receipt study. A separately
  // evidenced study can use the exact capital engine without treating a quote
  // or a payment as an acquisition.
  if(!evidence||evidence.revision!==snapshot.active?.revision||evidence.candidate.requirement!==candidate.id||
    evidence.candidateRevision!==candidate.revision||evidence.study.factory!==factory||evidence.study.currency!==approved?.currency)
    return unresolved;
  const result=compareInventoryCapital(evidence.study,evidence.candidate);
  return {state:result.candidate.status,estimate:'supported-comparison',ceiling,change:result.endingChange,
    ...(includeDatedExposure?{maximumDatedIncrease:result.maximumDatedIncrease}:{}),
    headroom:result.candidate.minimumHeadroom};
}

export function purchasingAdvisory(factory,candidate,snapshot,scenario,evidence){
  const context=advisoryContext(factory,candidate,snapshot);
  if(scenario.basis!==context.basis) return {state:'changed'};
  const inventory=inventoryAdvisory(factory,candidate,snapshot,evidence);
  const baseline=projectLiquidity(snapshot);
  const ready=baseline.affordability!=null;
  const base={...context,inventory,liquidityState:baseline.status,warehouse:'separate',
    immediateAvailable:baseline.affordability??null,budget:baseline.budget??null};
  const missing=reason=>({...base,state:'incomplete',reason});
  if(!amount(scenario.total)) return missing('price');
  if(!ready) return missing('finance');
  const payDate=scenario.date===''?context.today:scenario.date;
  if(!date(payDate)||payDate<context.today||payDate>=context.end) return missing('payment-date');
  if(!['additional','included','partial'].includes(scenario.inclusion)) return missing('inclusion');
  const incremental=scenario.inclusion==='included'?'0':scenario.inclusion==='additional'?scenario.total:scenario.additional;
  if(!amount(incremental)||compareExact(readExactDecimal(incremental),readExactDecimal(scenario.total))>0n) return missing('inclusion');
  const budgetUnknown=context.hasBudget&&!['additional','included'].includes(scenario.budgetTreatment);
  const budgetCharge=scenario.budgetTreatment==='included'?'0':scenario.total;
  const compare=date=>compareLiquidity(snapshot,{revision:context.financeRevision,currency:context.currency,budgetCharge,
    payments:[{id:candidate.id,date,amount:incremental,coverage:'incremental'}]});
  const result=compare(payDate);
  if(result.status!=='compared') return missing('finance');
  const outcome=row=>({lowest:row.candidate.lowest,reserveShortfall:row.candidate.reserveShortfall,
    fundingGap:row.candidate.fundingGap,budgetShortfall:row.budgetShortfall});
  const trial=outcome(result);
  if(budgetUnknown) trial.budgetShortfall=null;
  const hasShortfall=positive(trial.reserveShortfall)||positive(trial.budgetShortfall);
  const state=hasShortfall?'shortfall':budgetUnknown?'incomplete':
    context.hasBudget?'within-cash-and-budget':'within-cash';
  let alternative=null;
  if(scenario.alternative){
    if(!date(scenario.alternative)||scenario.alternative<=payDate||scenario.alternative>=context.end||scenario.inclusion!=='additional')
      alternative={state:'unavailable'};
    else{
      const later=compare(scenario.alternative);
      if(later.status==='compared') alternative={state:'conditional',date:scenario.alternative,...outcome(later),
        budgetShortfall:budgetUnknown?null:later.budgetShortfall};
    }
  }
  return {...base,state,...(budgetUnknown?{reason:'budget-treatment'}:{}),total:scenario.total,incremental,paymentDate:payDate,...trial,
    baselineReserveShortfall:result.baseline.reserveShortfall,
    additionalReserveShortfall:difference(trial.reserveShortfall,result.baseline.reserveShortfall),
    extraHeadroom:budgetUnknown?null:trial.budgetShortfall===null?trial.reserveShortfall:max(trial.reserveShortfall,trial.budgetShortfall),alternative};
}

export function planningFinancialAdvisory(factory,candidate,snapshot,evidence){
  const context=advisoryContext(factory,candidate,snapshot);
  const inventory=inventoryAdvisory(factory,candidate,snapshot,evidence?.capital);
  // Existing stock ownership alone can support zero acquisition. Conversion,
  // other purchases and settlement remain unknown without independent evidence.
  const owned=evidence?.materials?.factory===factory&&evidence.materials.candidate===candidate.id&&
    evidence.materials.revision===candidate.revision&&evidence.materials.allInputsOwned===true;
  return {...context,state:'incomplete',reason:'planning-costs',inventory,warehouse:'separate',
    additionalAcquisition:owned?'0':null,incremental:null};
}
