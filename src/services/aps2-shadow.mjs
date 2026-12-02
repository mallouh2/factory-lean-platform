import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {lineRate,workingCalendar,workingSegments} from '../utils/planning.mjs';

const minute=60000, scale=1000n, maximum=2n**46n;
const tier=new Map([['urgent',0],['high',1],['normal',2],['medium',2],['low',3]]);
const by=(rows,key)=>new Map(rows.map(row=>[row[key],row]));

export function recommendationVersions(repo){
  const digest=file=>createHash('sha256').update(readFileSync(path.join(repo,file))).digest('hex');
  const modules={model:'solver.py',checker:'checker.py',runner:'shadow.py',contract:'contract.py',dispatcher:'baseline.py'};
  return {...Object.fromEntries(Object.entries(modules).map(([key,file])=>[key,digest('tools/aps_phase2/'+file)])),
    scope:digest('src/services/aps2-shadow.mjs'),projection:digest('src/services/aps2-local-read.mjs')};
}

function units(value) {
  if(typeof value!=='string'||!/^-?\d{1,13}(?:\.\d{1,3})?$/.test(value))return null;
  const [whole,fraction='']=value.replace(/^-/,'').split('.');
  const result=BigInt(whole)*scale+BigInt(fraction.padEnd(3,'0'));
  return result<maximum ? Number(value.startsWith('-')?-result:result):null;
}

function requirement(input,target,remaining) {
  const amount=units(input.quantity);
  if(amount===null||amount<0||target===null||target<=0||remaining===null||remaining<=0)return null;
  const staging=(BigInt(amount)*BigInt(remaining)+BigInt(target)-1n)/BigInt(target);
  return staging<maximum ? Number(staging):null;
}

function planningMaterial(source,stock) {
  const balances=new Map(), affected=new Set(), coverage=new Map();
  for(const [id,row] of stock){
    const onHand=units(row.quantity), reserved=units(row.reserved), returns=units(row.pending_return);
    if(row.unit==='kg'&&onHand!==null&&reserved!==null&&returns!==null&&reserved>=0&&returns>=0&&onHand>=reserved+returns)
      balances.set(id,onHand-reserved-returns);
  }
  let complete=Array.isArray(source.protected_sources)&&source.protected_sources.length<=100;
  for(const order of source.protected_sources??[]){
    const detail=order.requirements,remaining=units(order.remaining),target=units(order.target);
    if(remaining===0){coverage.set(order.id,[]);continue;}
    if(detail?.mode!=='DIRECT_RAW'||!detail.recipe||!detail.inputs?.length){
      // An unknown protected recipe might draw from any shared production stock.
      complete=false;continue;
    }
    const pools=[];
    for(const input of detail.inputs){
      pools.push(input.id);
      const debit=requirement(input,target,remaining);
      const assigned=units(order.assigned_stock?.[input.id]??'0');
      if(debit===null||input.kind!=='material'||input.unit!=='kg'||assigned===null||assigned<0||
        !balances.has(input.id)){affected.add(input.id);continue;}
      // Physical stock already excludes firm reservations. Reserve only the
      // uncovered protected quantity in this solver snapshot, without writes.
      balances.set(input.id,balances.get(input.id)-Math.max(0,debit-assigned));
    }
    coverage.set(order.id,pools);
  }
  for(const [id,balance] of balances)if(balance<0)affected.add(id);
  return {balances,affected,coverage,complete};
}

const rateEvidence=(row,line,source)=>{
  const throughput=lineRate(row,line,source.centers,source.capabilities);
  const rates=source.capabilities.filter(c=>c.product_id===row.product_id&&
    source.centers.some(w=>w.id===c.work_center_id&&w.line_id===line.id));
  const rate=rates.length&&rates.every(c=>c.rate===rates[0].rate)?units(rates[0].rate):null;
  const explicitSetup=rates.length>0&&rates.every(c=>
    (typeof c.setup_minutes==='number'||typeof c.setup_minutes==='string'&&/^\d+$/.test(c.setup_minutes))&&
    Number.isSafeInteger(Number(c.setup_minutes))&&Number(c.setup_minutes)>=0&&
    Number(c.setup_minutes)===throughput.setupMinutes);
  return {throughput,rate,display:rates[0]?.rate??null,explicitSetup};
};

const projectedEnd=(windows,start,duration,horizon)=>{
  for(const [a,b] of windows){
    const left=Math.max(a,start);
    if(left>=b)continue;
    if(duration<=b-left)return left+duration;
    duration-=b-left;
  }
  return horizon;
};

export function buildPlanningShadow(scope,source) {
  const start=Date.parse(scope.start), horizon=(Date.parse(scope.end)-start)/minute;
  const tick=value=>(Date.parse(value)-start)/minute;
  const now=Date.parse(source.read_at);
  const snapshotId=createHash('sha256').update(JSON.stringify([scope,source])).digest('hex');
  if(source.factory?.id!==scope.factory||source.lines.length!==scope.lines.length||
    source.orders.length!==scope.orders.length||!Number.isFinite(now))throw {code:'42501'};
  if(start<Math.floor(now/minute)*minute)throw {code:'22023'};
  const selected=by(source.orders,'id'),boards=by(source.boards,'id'),physical=by(source.holds,'id'),stock=by(source.stock,'id');
  const protectedOrders=by(source.protected_sources??[],'id');
  const net=planningMaterial(source,stock);
  const lines=[], exclusions=[], explanation=[], capabilities=new Map(), orders=[], demands=[], materials=new Map();
  const approved=new Map();
  for(const line of source.lines) {
    const board=boards.get(line.id)?.board, evidence=physical.get(line.id);
    for(const item of evidence?.approved||[])approved.set(item.item,item);
    const limits=[];
    const holds=[];
    const active=evidence?.execution??[];
    const blocked=(left,right)=>{
      const a=tick(left),b=tick(right);
      if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a){limits.push('invalid_occupied_interval');return;}
      if(a<horizon&&b>0)holds.push([Math.max(0,Math.floor(a)),Math.min(horizon,Math.ceil(b))]);
    };
    if(line.archived||line.paused_at)limits.push('line_unavailable');
    const unresolved=board?.rows?.filter(row=>row.uncertain)??[];
    const onlyActive=board?.reason==='UNKNOWN_OCCUPANCY'&&unresolved.length>0&&unresolved.every(row=>
      row.kind==='PRODUCTION'&&active.some(run=>run.item===row.id));
    if(!board||board.factory!==scope.factory||board.line!==line.id||(!board.scope_complete&&!onlyActive)||board.has_more||
      !Array.isArray(board.rows)||board.total!==board.rows.length)limits.push(board?.reason||'incomplete_planning_board');
    if(!evidence||evidence.approved.length>100||evidence.execution.length>100||evidence.open_stops.length>100)
      limits.push('incomplete_physical_evidence');
    if(evidence?.open_stops.length)limits.push('open_physical_stop');
    for(const item of evidence?.approved||[]) {
      if(item.status==='planned'&&Date.parse(item.end)<=start)limits.push('overdue_approved_work');
      else if(item.status==='planned')blocked(item.start,item.end);
    }
    for(const row of board?.rows||[]) {
      if(row.kind!=='MAINTENANCE')continue;
      if(row.uncertain)limits.push('unknown_maintenance_occupancy');
      const occupancy=row.payload?.schedule?.occupancy;
      if(occupancy?.reserved)blocked(occupancy.start,occupancy.finish);
    }
    const calendar=workingCalendar(source.factory);
    if(!calendar&&[source.factory.working_days_mask,source.factory.workday_start,source.factory.workday_end].some(value=>value!=null))
      limits.push('unverified_factory_calendar');
    const windows=workingSegments(start,Date.parse(scope.end),calendar,source.factory.timezone)
      .map(row=>[Math.ceil((row.start-start)/minute),Math.floor((row.finish-start)/minute)])
      .filter(([left,right])=>Number.isFinite(left)&&right>left);
    if(!windows.length)limits.push('no_verified_working_window');
    let protectedExecution=null;
    if(active.length||evidence?.approved.some(row=>row.status==='active')){
      const run=active[0],work=run&&protectedOrders.get(run.item);
      const remaining=units(work?.remaining);
      const rate=work&&rateEvidence(work,line,source).rate;
      const pools=work&&net.coverage.get(work.id);
      const blockingCenters=source.centers.filter(c=>c.line_id===line.id&&
        c.dependency_mode==='blocking'&&c.impact_scope==='whole_line');
      if(active.length!==1||run.state!=='ACTIVE'||work?.line!==line.id||!remaining||!rate||
        !work.stock_eligible||!net.complete||!pools||pools.some(id=>net.affected.has(id))||
        !blockingCenters.length||blockingCenters.some(center=>center.status!=='running')||
        evidence.open_stops.length||limits.length){
        limits.push('open_production_execution');
      }else{
        // This is an evidence-based forecast, not the old approved finish or a
        // release instruction. Protect all intervening ticks, including closures.
        const duration=Number((BigInt(remaining)*60n+BigInt(rate)-1n)/BigInt(rate));
        const release=projectedEnd(windows,Math.max(0,Math.ceil((now-start)/minute)),duration,horizon);
        if(holds.some(([left,right])=>left<release&&right>0)){
          limits.push('active_run_conflicts_with_reserved_work');
        }else{
          protectedExecution={item:work.id,reference:work.code,run:run.id,remaining:work.remaining,
            unit:work.unit,rate:rateEvidence(work,line,source).display,release,forecastOnly:true};
          holds.push([0,release]);
          if(release>=horizon)limits.push('active_run_occupies_horizon');
        }
      }
    }
    explanation.push({line:line.id,reference:line.code,status:limits.length?'withheld':'bounded',
      limitations:[...new Set(limits)],boardRevision:board?.context_hash??null,windows,holds,
      protectedExecution,
      occupancy:board?.rows?.filter(row=>row.kind==='MAINTENANCE').map(row=>({
        id:row.id,reserved:row.payload?.schedule?.occupancy?.reserved===true,
        start:row.payload?.schedule?.occupancy?.start??null,end:row.payload?.schedule?.occupancy?.finish??null
      }))??[]});
    if(!limits.length)lines.push({id:line.id,initial:'verified-scope',windows,holds});
  }
  const sourceRows=[];
  const shipmentLines=source.shipment_lines??[];
  for(const row of selected.values()){
    const reasons=[];
    const remaining=protectedOrders.get(row.id)?.remaining??row.remaining;
    const quantity=units(remaining), target=units(row.target);
    const original=approved.get(row.id);
    const sales=source.sales.filter(a=>a.item===row.id&&units(a.quantity)>0);
    const salesScope=new Set(sales.map(a=>a.sales_order));
    const shipment=shipmentLines.filter(item=>salesScope.has(item.order_id));
    const combined=source.combined[row.id]?.demands??[];
    const evidence=source.evidence.filter(e=>e.item===row.id);
    if(row.status!=='planned'||row.actual_start||row.execution_interrupted_at||row.produced!=='0')
      reasons.push('active_or_previously_executed');
    if(original||row.start_time||row.expected_finish||row.line_id||row.planning_locked_at)reasons.push('approved_or_protected_work');
    if(quantity===null||quantity<=0||target===null||!['piece','meter','kg'].includes(row.unit))
      reasons.push('unverified_remaining_quantity');
    else if(target!==quantity)reasons.push('partially_executed_slice_unsupported');
    if(!row.stock_eligible||!source.stock_enabled)reasons.push('unverified_material_custody');
    if(!tier.has(row.priority))reasons.push('unverified_priority');
    if(source.sales.length>100||shipmentLines.length>100||shipment.some(item=>
      units(item.outstanding)===null||units(item.outstanding)<=0||
      units(item.warehouse_reserved)===null||units(item.warehouse_reserved)<0)||
      sales.some(a=>a.status!=='approved'||
      !shipment.some(item=>item.id===a.line_id&&item.product_id===row.product_id&&item.unit===row.unit)))
      reasons.push('customer_allocation_unverified');
    if(!['SALES_PRODUCTION','STOCK_REPLENISHMENT','APS_COMBINED'].includes(row.request_type))
      reasons.push('unsupported_work_type');
    const salesQuantity=sales.reduce((sum,a)=>sum+units(a.quantity),0);
    if((row.request_type==='SALES_PRODUCTION'&&(!sales.length||salesQuantity!==quantity))||
      row.request_type==='APS_COMBINED'&&(!combined.length||salesQuantity>quantity))
      reasons.push('unverified_customer_allocation');
    if(evidence.length===0)reasons.push('no_eligible_product_line');
    const allowed=[], continuous=[], nominal=[], perLine=[];
    let needed, recipe;
    for(const item of evidence){
      const line=source.lines.find(l=>l.id===item.line);
      if(!line)continue;
      const {throughput,rate,display,explicitSetup}=rateEvidence(row,line,source);
      const basic=item.restart?.basicSeconds;
      const seconds=typeof basic==='string'&&/^\d+$/.test(basic)?Number(basic):null;
      const per=[];
      if(throughput.error||!rate)per.push('unverified_product_line_rate_or_setup');
      if(!lines.some(l=>l.id===line.id))per.push('line_capacity_withheld');
      const basicKnown=explicitSetup&&Number.isSafeInteger(seconds)&&seconds===throughput.setupMinutes*60;
      if(!basicKnown)per.push('basic_allowance_unverified');
      const hardState=['maintenanceHold','physicalStopOpen','sequenceAmbiguous','restartEvidenceIncomplete',
        'planChanged','planUnverified','physicalEvidenceUnavailable'].includes(item.restart?.state);
      const verified=item.restart?.continuityVerified===true&&!hardState;
      const conditional=!verified&&['outsidePilot','verifiedFutureContextRequired','continuousCurrentRun']
        .includes(item.restart?.state);
      if(!verified&&!conditional)per.push('future_physical_context_blocked');
      const inputs=item.requirements?.inputs;
      const staging=[];
      if(item.requirements?.mode!=='DIRECT_RAW'||!item.requirements.recipe||!inputs?.length||
        source.stock.length>100)per.push('recipe_or_material_requirements_unverified');
      else for(const input of inputs){
        const supply=stock.get(input.id);
        const debit=requirement(input,target,quantity);
        const free=net.balances.get(input.id);
        if(input.kind!=='material'||input.unit!=='kg'||supply?.unit!=='kg'||debit===null||!net.complete||
          free===undefined||net.affected.has(input.id))per.push('material_pool_unverified');
        else{
          staging.push([input.id,debit]);
          if(debit>free)per.push('material_shortage');
          materials.set(input.id,{pool:input.id,opening:free});
        }
      }
      staging.sort(([a],[b])=>a.localeCompare(b));
      if(new Set(staging.map(p=>p[0])).size!==staging.length)per.push('duplicate_material_requirement');
      if(!per.length&&(needed&&JSON.stringify(needed)!==JSON.stringify(staging)||recipe&&recipe!==item.requirements.recipe))
        per.push('alternative_line_changes_material_contract');
      perLine.push({line:item.line,reference:line.code,rate:display,unit:row.unit,
        recipe:item.requirements?.recipe??null,recipeRevision:item.requirements?.recipe_version??null,
        material:staging,materialRevision:staging.map(([id])=>stock.get(id)?.revision??null),
        basicSeconds:basicKnown?seconds:null,restartState:item.restart?.state??null,
        eligibility:per.length?'ineligible':conditional?'conditional':'basic',
        limitations:[...new Set([...per,...(conditional?['future_restart_or_transition_unverified']:[])])]});
      if(!per.length){
        allowed.push(line.id);(conditional?nominal:continuous).push(line.id);
        needed=staging;recipe=item.requirements.recipe;
        capabilities.set(line.id+':'+row.product_id,{line:line.id,product:row.product_id,rate_quantity:rate,rate_ticks:60,
          increment:row.unit==='piece'?1000:1,basic:{source:'basic',revision:snapshotId,blocking:seconds?[[0,Math.ceil(seconds/60)]]:[],scrap:null}});
      }
    }
    if(!allowed.length)reasons.push('no_verified_placement_context');
    sourceRows.push({id:row.id,reference:row.code,status:row.status,remaining,recordedRemaining:row.remaining,
      unit:row.unit,revision:row.revision,
      priority:row.priority,sourceRequiredBy:row.required_by,allocations:sales,combined,shipment,
      eligibility:reasons.length?'ineligible':nominal.length?'conditional':'basic',
      deliveryLead:null,split:'unverified',observedChangeover:source.changeover?.[row.id]?.state??null,
      lines:perLine,limitations:[...new Set(reasons)]});
    if(reasons.length){
      exclusions.push({order:row.id,reference:row.code,remaining,unit:row.unit,reasons:[...new Set(reasons)]});continue;
    }
    const allocations=sales.map(a=>[a.line_id,units(a.quantity)]);
    for(const member of shipment){
      const a=sales.find(item=>item.sales_order===member.order_id);
      const external=Math.min(units(member.outstanding),units(member.warehouse_reserved));
      const existing=demands.find(item=>item.id===member.id);
      const requested=a?.requested_delivery&&Number.isFinite(tick(a.requested_delivery))?
        Math.floor(tick(a.requested_delivery)):null;
      if(!existing)demands.push({id:member.id,product:member.product_id,quantity:units(member.outstanding),
        priority:tier.get(row.priority),requested_delivery:requested,external_quantity:external,
        ...(external?{external_ready:0}:{}),
        shipment:shipment.some(line=>line.order_id===member.order_id&&!line.release_when_ready)?member.order_id:null});
      else existing.priority=Math.min(existing.priority,tier.get(row.priority));
    }
    orders.push({id:row.id,product:row.product_id,configuration:recipe,quantity,priority:tier.get(row.priority),
      age:Math.max(0,Math.floor((start-Date.parse(row.created_at))/minute)),
      purpose:row.request_type==='STOCK_REPLENISHMENT'?'replenishment':'customer',
      shapes:[[{id:row.id,quantity,allocations,staging:needed,allowed_lines:allowed,
        continuous_lines:continuous,basic_nominal_lines:nominal}]]});
  }
  // Independent portions can share demand, but never exceed the published
  // outstanding obligation already netted against physical reservation.
  const overallocated=demands.filter(demand=>demand.external_quantity+orders.reduce((total,order)=>
    total+(order.shapes[0][0].allocations.find(([id])=>id===demand.id)?.[1]??0),0)>demand.quantity);
  if(overallocated.length)for(let i=orders.length-1;i>=0;i--){
    const order=orders[i];
    if(!order.shapes[0][0].allocations.some(([id])=>overallocated.some(d=>d.id===id)))continue;
    const sourceRow=sourceRows.find(row=>row.id===order.id),reasons=['shared_customer_allocation_conflict'];
    sourceRow.eligibility='ineligible';sourceRow.limitations.push(...reasons);
    exclusions.push({order:order.id,reference:sourceRow.reference,remaining:sourceRow.remaining,unit:sourceRow.unit,reasons});
    orders.splice(i,1);
  }
  const used=new Set(orders.flatMap(order=>order.shapes[0][0].allowed_lines));
  const materialScope=source.stock.map(row=>({...row,availableForScenario:net.complete&&!net.affected.has(row.id)
    ? (net.balances.get(row.id)??null):null}));
  return {version:'aps2-shadow-v1',identity:snapshotId,readAt:source.read_at,scope,tickSeconds:60,
    approvedPlan:[...approved.values()],sourceOrders:sourceRows,lineEvidence:explanation,
    advancedPlanning:source.advanced?.planning_enabled??null,automaticAdoption:source.advanced?.automatic_opt_in??null,
    currentMaterial:materialScope,excluded:exclusions,
    solverInput:{revision:snapshotId,horizon,tick_seconds:60,quantity_quantum:'0.001',
      lines:lines.filter(line=>used.has(line.id)),capabilities:[...capabilities.values()].filter(cap=>used.has(cap.line)),
      orders,demands,materials:[...materials.values()]}};
}

let pending=false;
function placementAssumptions(scope,source,chosen){
  const ordered=[...(chosen?.runs??[])].sort((a,b)=>a.line.localeCompare(b.line)||a.staging-b.staging||
    a.lot.localeCompare(b.lot));
  const previous=new Map(), continuation=new Map(), bindings=[];
  const items=by(source.orders,'id');
  const time=tick=>Date.parse(scope.start)+tick*minute;
  let missing=false;
  for(const run of ordered){
    const predecessor=previous.get(run.line);
    previous.set(run.line,run);
    const checked=chosen.occupancy.find(row=>row.lot===run.lot&&row.line===run.line);
    const specific=source.prospectiveOccupancy?.find(row=>row.item_id===run.lot&&row.line_id===run.line&&
      Date.parse(row.slot_start)===time(run.staging));
    const direct=specific?.withdrawn===false&&Date.parse(specific.slot_finish)===time(run.end)&&
      specific.basic_minutes===run.production-run.staging&&
      specific.predecessor_id===(predecessor?.lot??null)&&(!predecessor||predecessor.end===run.staging)?specific:null;
    if(!predecessor&&direct?.continuous_through)continuation.set(run.line,direct);
    const opening=predecessor&&continuation.get(run.line);
    const evidence=source.evidence.find(row=>row.item===run.lot&&row.line===run.line);
    const item=items.get(run.lot);
    const carries=opening&&predecessor.end===run.staging&&run.production===run.staging&&
      Date.parse(opening.continuous_through)>=time(run.end)&&
      item?.product_id===opening.context.product&&item.unit===opening.context.unit&&
      evidence?.requirements?.recipe===opening.context.recipe&&
      String(evidence.requirements.recipe_version)===opening.context.recipeRevision&&evidence.restart?.basicSeconds==='0';
    if(predecessor&&!carries)continuation.delete(run.line);
    if(checked?.physical_context!=='basic_nominal')continue;
    const assumption=direct??(!specific&&carries?opening:null);
    if(assumption)bindings.push({item_id:run.lot,line_id:run.line,predecessor_id:predecessor?.lot??null,
      request_id:assumption.request_id,revision:assumption.revision});
    else missing=true;
  }
  return {bindings,missing};
}

export async function evaluatePlanningShadow(scope,source,{python,repo,saveRecommendation},run=runSolver){
  const {solverInput,...snapshot}=buildPlanningShadow(scope,source);
  const response={...snapshot,advisoryOnly:true,baseline:null,optimized:null,recommendation:null,
    limitations:['no_authorized_delivery_lead_source','future_context_requires_verified_coverage']};
  if(!solverInput.orders.length)return {...response,status:'evidence_withheld'};
  if(!python||pending)return {...response,status:python?'busy':'solver_runtime_unavailable'};
  pending=true;
  try{
    const result=await run(solverInput,python,repo);
    if(result.sourceRevision!==snapshot.identity)throw Error('Snapshot mismatch');
    const choice=result.recommendation==='optimized'?'optimized':
      result.recommendation==='checked_dispatch'?'baseline':null;
    const chosen=choice?result[choice]:null;
    const forecast=new Set(snapshot.lineEvidence.filter(line=>line.protectedExecution).map(line=>line.line));
    const sources=new Set(chosen?.occupancy.flatMap(run=>run.sources.map(([kind])=>kind))??[]);
    const usesBasic=sources.has('basic'), usesAdvanced=[...sources].some(kind=>kind!=='basic');
    const occupancyBasis=usesBasic?(usesAdvanced?'mixed':'basic'):usesAdvanced?'advanced':null;
    const {bindings,missing}=placementAssumptions(scope,source,chosen);
    const approvalBlockers=missing?['prospective_occupancy']:[];
    if(chosen?.runs.some(run=>forecast.has(run.line)))approvalBlockers.push('forecast_release');
    const parentIds=new Set(solverInput.orders.map(order=>order.id));
    if(chosen?.runs.length&&(new Set(chosen.runs.map(row=>row.lot)).size!==chosen.runs.length||
      chosen.runs.some(row=>!parentIds.has(row.lot)||!chosen.occupancy.some(block=>
        block.lot===row.lot&&block.line===row.line&&['continuous','basic_nominal'].includes(block.physical_context)))))
      approvalBlockers.push('unsupported_application_shape');
    const conditional=approvalBlockers.length>0;
    const report={...response,status:result.status,baseline:result.baseline,optimized:result.optimized,
      recommendation:result.recommendation,recommendationClass:chosen?(conditional?'conditional':'basic'):null,
      occupancyBasis,approvalBlockers,occupancyBindings:bindings,verification:result.verification,solver:result};
    if(!chosen?.runs.length||!result.verification?.includes(choice))return report;
    const classification=conditional?'conditional':
      snapshot.excluded.length||chosen.runs.length<parentIds.size?'limited':'verified';
    report.review={classification,state:'presented',revision:null,id:null};
    if(saveRecommendation){
      report.review=await saveRecommendation({scope,source,input:solverInput,result,
        identity:snapshot.identity,classification,choice,occupancyBasis,approvalBlockers,
        occupancyBindings:bindings,origin:report.version});
    }
    return report;
  }finally{pending=false;}
}

function runSolver(snapshot,python,repo) {
  return new Promise((resolve,reject)=>{
    if(!path.isAbsolute(python))return reject(Error('Explicit local solver runtime required'));
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
      ['systemroot','windir','path','temp','tmp'].includes(key.toLowerCase())));
    const processHandle=spawn(python,['-I','-B',path.join(repo,'tools','aps_phase2','shadow.py')],
      {cwd:repo,windowsHide:true,stdio:['pipe','pipe','ignore'],env});
    const timer=setTimeout(()=>processHandle.kill(),8500);
    let output='';
    processHandle.stdin.on('error',reject);
    processHandle.stdout.setEncoding('utf8').on('data',part=>{
      output+=part;if(output.length>1_000_000)processHandle.kill();
    });
    processHandle.on('error',error=>{clearTimeout(timer);reject(error);});
    processHandle.on('close',code=>{
      clearTimeout(timer);
      try{if(code!==0)throw Error('Solver failed');resolve(JSON.parse(output));}catch(error){reject(error);}
    });
    processHandle.stdin.end(JSON.stringify(snapshot));
  });
}
