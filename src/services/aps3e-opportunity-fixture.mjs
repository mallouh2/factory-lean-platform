import {freezeCapacityStudy} from './aps3c-capacity-contract.mjs';
import {freezeControlledOpportunity,idOfTrial} from './aps3e-opportunity.mjs';
import {bindControlledContinuity,fixedWorkRevision,replayControlledContinuity} from './aps3e-continuity.mjs';
import {compareControlledOpportunity} from './aps3e-comparison.mjs';

const time = hour => new Date(Date.UTC(2026,11,12,hour)).toISOString();
const day = '2026-12-12';
const financeEnd = '2026-12-19';
const scope = {factory:'factory',product:'pipe',unit:'meter',line:'line',run:'run',order:'required',
  specification:'pipe-32',recipe:'recipe-1',configuration:'configuration-1',basis:'case-v1'};
const reference = {...scope,source:'controlled-evidence',revision:'1',availableAt:time(0)};
const external = {factory:scope.factory,source:'controlled-evidence',revision:'1',authority:'controlled',
  approval:'controlled',availableAt:time(0)};
const warehouseRow = {factory:scope.factory,warehouse:'warehouse'};
const requirement = 'optional:run';
const fixed = (id,kind,from,until,due) => ({...reference,id,kind,from:time(from),until:time(until),due:time(due),
  serviceAt:time(until)});
const capitalEvent = (id,kind,at,extra) => ({...external,id,claim:id,kind,at,order:0,state:'projected',requirement,...extra});

export function fixture({quantities=['8'], warehouseLimit='1000', openingOccupancy='0', stockMax='18', demand='11',
  rate='4', increment='4', available='500', limitHours=4, cash='200000', capitalLimit='100000', budget='60000',
  quote=()=> '0', conversion=()=> '10', start=4, cutoff=0, expiresAt=start+limitHours}={}) {
  const asOf = time(cutoff), from = time(start), expires = time(expiresAt), through = time(20);
  const physical = freezeCapacityStudy({
    evidence:'synthetic',scope:{...warehouseRow,zone:'zone'},asOf,until:through,locations:[{...warehouseRow,id:'zone'}],
    constraints:[{...warehouseRow,id:'positions',resource:'zone',dimension:'positions',unit:'position',mandatory:true}],
    limits:[{...warehouseRow,...external,id:'limit',zone:'zone',constraint:'positions',value:warehouseLimit,
      precision:0,coverage:'complete',from:asOf,until:time(21)}],
    loads:[{...warehouseRow,id:'storage',product:scope.product,unit:scope.unit,packaging:'rack',source:'controlled-evidence'}],
    conversions:[{...warehouseRow,...external,id:'packing',zone:'zone',constraint:'positions',product:scope.product,
      stockUnit:scope.unit,packaging:'rack',method:'packing',unitsPerPackage:'1',positionsPerPackage:'1',
      stackingRule:'one-layer',from:asOf,until:time(21)}],
    opening:{at:asOf,coverage:'complete',reference:'controlled-opening',positions:openingOccupancy==='0'?[]:[
      {...warehouseRow,...external,id:'opening-physical',zone:'zone',load:'storage',unit:scope.unit,
        quantity:openingOccupancy,physicallyPresent:true}]},
    movements:[]
  });
  const settings = {today:day, positions:[],active:{revision:1,effective_date:day,period_end:financeEnd,input:{
    effective:day,end:financeEnd,currency:'QAR',cash,reserve:'50000',budget,ceiling:capitalLimit,
    ownedBalances:false,cadence:'weekly',obligations:[],periods:[{start:day,inflows:'0',supplier:'0',operating:'0'}]
  }}};
  const rawSlice = {id:'raw-stock',stage:'raw',item:'plastic',unit:'kg',pool:'raw'};
  const capitalStudy = {factory:scope.factory,currency:'QAR',start:asOf,asOf,end:through,
    coverage:{...external,scope:'whole-factory',complete:true,start:asOf,end:through},
    events:[{...external,id:'opening-raw',claim:'owned-opening',state:'actual',kind:'opening',at:asOf,availableAt:asOf,order:0,
      slice:rawSlice,quantity:'1000',ownership:{...external,state:'owned',effectiveAt:asOf},
      cost:{...external,status:'actual',currency:'QAR',amount:'100',recognizedAt:asOf,availableAt:asOf}}],
    ceilings:capitalLimit===null?[]:[{...external,currency:'QAR',at:asOf,amount:capitalLimit}]
  };
  const trials = quantities.map(quantity => {
    const finishMs = Date.parse(from) + Math.ceil(Number(quantity)/Number(rate)*3600000);
    const finish = new Date(finishMs).toISOString();
    const cost = {...external,status:'estimate',currency:'QAR',amount:conversion(quantity),recognizedAt:finish,
      validFrom:asOf,expiresAt:through};
    return {quantity,receipt:{...reference,warehouse:'warehouse',zone:'zone',candidate:requirement,study:physical.id,
      revision:idOfTrial(scope.basis,quantity),id:'optional-receipt',group:'storage',packaging:'rack',quantity,
      authority:'controlled',sourceRevision:'receipt-v1',timing:{earliest:finish,latest:finish}},
    capital:{...reference,quantity,candidate:{...external,requirement,events:[
      capitalEvent('issue','transfer',new Date(Date.parse(from)+1).toISOString(),{from:rawSlice.id,
        slice:{...rawSlice,id:'optional-wip',stage:'wip',run:scope.run},quantity}),
      capitalEvent('conversion','conversion',finish,{from:'optional-wip',classification:'eligible-conversion',cost}),
      capitalEvent('completion','complete',finish,{order:1,from:'optional-wip',classification:'finished-run',quantity,
        outputQuantity:quantity,slice:{id:'optional-output',stage:'finished',item:scope.product,unit:scope.unit,
          pool:'finished',run:scope.run}})
    ]}},payment:{...reference,coverage:'all-candidate-cash-effects',quantity,total:quote(quantity),date:day,
      inclusion:'additional',budgetTreatment:'additional',additional:'',alternative:''}};
  });
  return {scope,asOf,from,expires,through,trials,
    continuity:{...reference,mode:'projected',state:'conditional',at:asOf,produced:'0'},
    risk:{...reference,policy:'controlled-holding',consumeBy:through},
    benefit:{...reference,future:{...reference,id:'future-optional-setup',role:'matched-discretionary-baseline',
      demandRevision:'1',from:time(18),until:time(19),setupSource:'future-transition',setupRevision:'2',
      setupMinutes:'25',startupScrapKg:'3.5',quantity:quantities.at(-1)??'0'}},
    demand:{...reference,kind:'controlled-consumption',quantity:demand,consumeAt:through,confirmedIds:[]},
    coverage:{...reference,datedThrough:through,input:{product:{id:scope.product,unit:scope.unit},asOf,
      stock:{onHand:'0',reserved:'0',free:'0',consistent:true},demand:[],links:[],items:[],events:[],purchased:[]},
      required:[],remainingSupply:[]},
    production:{...reference,increment,rate,calendar:{id:scope.factory,timezone:'UTC',working_days_mask:127,
      workday_start:'00:00',workday_end:'23:59'},lines:[{id:scope.line,archived:false,factory_id:scope.factory}],
      centers:[{id:'extruder',line_id:scope.line,archived:false,factory_id:scope.factory}],
      capabilities:[{factory_id:scope.factory,work_center_id:'extruder',product_id:scope.product,rate,rate_unit:scope.unit}],
      fixedWork:[fixed('customer','customer',0,2,3),fixed('required','required',2,start,start+1)],maintenance:[]},
    material:{...reference,inputs:[{id:'plastic',unit:'kg',perUnit:'1',supply:[
      {...reference,id:'raw-opening',material:'plastic',materialUnit:'kg',quantity:available,at:asOf,state:'usable'}],
      protectedAmounts:[]}]},
    stock:{...reference,maximum:stockMax,fixedWorkPeak:'0',through},
    warehouse:{...reference,study:physical,coverage:{study:physical.id,reference:'controlled-full-scope',
      revision:'1',authority:'controlled',from:asOf,through:asOf,horizon:through,gaps:[]}},
    finance:{...reference,settings,capitalStudy}
  };
}

export function continuityFixture(options={}) {
  const initial = fixture({quantities:['250'],increment:'10',rate:'50',demand:'250',expiresAt:14,
    stockMax:'500',...options});
  const opportunity = bindControlledContinuity(freezeControlledOpportunity(initial));
  const event = (kind,hour,extra={})=>({...reference,...opportunity.scope,opportunity:opportunity.id,
    id:kind,kind,at:time(hour),availableAt:time(hour),...extra});
  const recording = (good,hour=5,extra={})=>event('recording',hour,{entry:'recording',allocation:'optional-share',
    purpose:'optional',allocationSource:'controlled-optional-allocation',sequence:1,qualityRevision:'quality-v1',
    good,rejected:'0',unfinished:'0',usableFinished:'0',scrapKg:'0',...extra});
  const observed = (hour,quantity='120',options={})=>{
    const data = fixture({quantities:[quantity],increment:initial.production.increment,rate:initial.production.rate,
      demand:quantity,start:hour,cutoff:hour,expiresAt:14,stockMax:'500',...options});
    data.production.fixedWork=structuredClone(initial.production.fixedWork);
    data.sourceBoundary=initial.from;
    data.continuity={...reference,mode:'observed',state:'continuous',at:time(hour),availableAt:time(hour),produced:'0'};
    return data;
  };
  const evidence = (hour, overrides={})=>{
    const {assessment,...changes}=overrides;
    const reassessment=assessment?freezeControlledOpportunity(assessment):null;
    return {scope:opportunity.scope,cutoff:time(hour),
      events:[event('physical-start',4),event('continuity-span',hour,{from:time(4)})],
      output:[recording('100')],outputCoverage:event('complete-optional-attribution',hour,{from:time(4)}),
      reassessment,currentSnapshot:reassessment?.id,currentBaseline:fixedWorkRevision(reassessment?.production.fixedWork),
      ...changes};
  };
  const review = (hour, overrides)=>replayControlledContinuity(opportunity,evidence(hour,overrides));
  return {opportunity,event,recording,observed,evidence,review};
}

export function rankingFixture(options={}) {
  const run=continuityFixture({quantities:['400'],increment:'10',rate:'100',demand:'400',stockMax:'500'});
  const data=run.observed(7,'100',{quantities:['100','200','300'],demand:'400',
    conversion:q=>String(Number(q)*20),...options});
  const next=extra=>({...data.benefit.future,quantity:'100',id:'future-a',requirement:'sell-through-a',
    setupSource:'change-a',setupMinutes:'45',startupScrapKg:'8',changeovers:'1',avoidedSetupCost:'100',...extra});
  data.benefit.futures=[next()];
  for(const trial of data.trials) trial.replacements=['future-a'];
  data.rankingPolicy={...reference,authority:'controlled-comparison-policy',mode:'dominance',
    dimensions:['setup','scrap','changeovers','futureProduction','capital','inventory','runtime','warehouse']};
  function capture(changes={}) {
    data.fixedService={...reference,authority:'controlled-checked-baseline',coverage:'complete-fixed-service',
      fixedRevision:fixedWorkRevision(data.production.fixedWork),shortages:[],...changes.fixedService};
    const {fixedService,...overrides}=changes;
    return run.evidence(7,{assessment:data,output:[],...overrides});
  }
  return {data,run,next,capture,compare:changes=>compareControlledOpportunity(run.opportunity,capture(changes))};
}

export {time,scope,reference,fixed};
