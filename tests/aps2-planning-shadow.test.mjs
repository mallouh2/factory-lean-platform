import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {buildPlanningShadow,evaluatePlanningShadow} from '../src/services/aps2-shadow.mjs';
import {shadowScope,shadowSelect} from '../src/services/aps2-local-read.mjs';

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const scope={factory:id(1),start:'2026-12-01T06:00:00.000Z',end:'2026-12-01T12:00:00.000Z',
  lines:[id(2)],orders:[id(3)]};
function controlled() {
  return {
    factory:{id:scope.factory,timezone:'Asia/Qatar'}, read_at:'2026-12-01T05:55:00Z',
    advanced:{planning_enabled:false,automatic_opt_in:false},
    orders:[{id:id(3),code:'CONTROLLED-1',product_id:id(4),status:'planned',unit:'meter',stock_eligible:true,
      target:'25.125',remaining:'25.125',produced:'0',priority:'high',request_type:'STOCK_REPLENISHMENT',
      created_at:'2026-12-01T05:00:00Z'}],
    lines:[{id:id(2),code:'CONTROLLED-L1'}],
    centers:[{id:id(5),line_id:id(2)}],
    capabilities:[{work_center_id:id(5),product_id:id(4),rate:'100',rate_unit:'meter',setup_minutes:3}],
    boards:[{id:id(2),board:{factory:scope.factory,line:id(2),scope_complete:true,has_more:false,total:0,
      rows:[],context_hash:'controlled-board'}}],
    holds:[{id:id(2),approved:[],execution:[],open_stops:[]}],
    evidence:[{item:id(3),line:id(2),restart:{state:'controlledVerifiedContinuity',continuityVerified:true,basicSeconds:'180'},
      requirements:{mode:'DIRECT_RAW',recipe:id(6),recipe_version:1,inputs:[{id:id(7),kind:'material',unit:'kg',quantity:'12.500'}]}}],
    sales:[],combined:{},stock:[{id:id(7),unit:'kg',quantity:'20.001',reserved:'4.000',pending_return:'0',revision:{controlled:true}}],
    stock_enabled:true,protected_sources:[]
  };
}

test('strict bounded request and exact per-snapshot staging',()=>{
  assert.deepEqual(shadowScope(scope),scope);
  for(const value of [{...scope,start:'today'},{...scope,lines:[id(2),id(2)]},{...scope,orders:[id(1),null]},
    {...scope,mutation:'plan'}])assert.throws(()=>shadowScope(value));
  assert.match(shadowSelect(scope),/planning_operational_board/);
  const input=controlled();
  const result=buildPlanningShadow(scope,input);
  assert.equal(result.solverInput.orders[0].quantity,25125);
  assert.equal(result.solverInput.materials[0].opening,16001);
  assert.deepEqual(result.solverInput.orders[0].shapes[0][0].staging,[[id(7),12500]]);
  assert.equal(result.solverInput.capabilities[0].basic.scrap,null);
  assert.deepEqual(result.solverInput.capabilities[0].basic.blocking,[[0,3]]);
  assert.equal(result.identity,buildPlanningShadow(scope,input).identity);
  input.stock[0].reserved='4.001';
  assert.notEqual(result.identity,buildPlanningShadow(scope,input).identity);
});

test('withholds unknown restart, incomplete board, open production and shortage without running solver',async()=>{
  for(const [update,reason] of [
    [d=>delete d.evidence[0].restart.continuityVerified,'future_physical_context_blocked'],
    [d=>d.boards[0].board.scope_complete=false,'incomplete_planning_board'],
    [d=>d.holds[0].execution.push({state:'ACTIVE'}),'open_production_execution'],
    [d=>d.stock[0].reserved='19','material_shortage'],
    [d=>d.orders[0].request_type='APS_COMBINED','unverified_customer_allocation'],
  ]){
    const data=controlled();update(data);
    const report=await evaluatePlanningShadow(scope,data,{python:'unused'},()=>assert.fail('incomplete data reached solver'));
    assert.equal(report.status,'evidence_withheld');
    assert.equal(report.recommendation,null);
    assert.ok(JSON.stringify(report).includes(reason));
  }
});

test('canonical adapter feeds one checked baseline and candidate from the same authorized scope',
  {skip:!process.env.FACTORY_LEAN_APS2_PYTHON},async()=>{
    const report=await evaluatePlanningShadow(scope,controlled(),{
      python:process.env.FACTORY_LEAN_APS2_PYTHON,repo:path.resolve(import.meta.dirname,'..')});
    assert.equal(report.status,'optimal',JSON.stringify(report));
    assert.deepEqual(report.verification,['baseline','optimized']);
    assert.equal(report.baseline.runs[0].production,3);
    assert.equal(report.optimized.runs[0].end,19);
    assert.equal(report.optimized.occupancy[0].scrap_quanta,null);
    assert.deepEqual(report.approvedPlan,[]);
    assert.equal(report.advisoryOnly,true);
    assert.equal(report.occupancyBasis,'basic');
    assert.deepEqual(report.approvalBlockers,[]);
  });

test('configured Basic zero remains a candidate without advanced data and keeps the application limit',
  {skip:!process.env.FACTORY_LEAN_APS2_PYTHON},async()=>{
    const data=controlled();
    data.capabilities[0].setup_minutes=0;
    data.evidence[0].restart={state:'outsidePilot',basicSeconds:'0'};
    const report=await evaluatePlanningShadow(scope,data,{
      python:process.env.FACTORY_LEAN_APS2_PYTHON,repo:path.resolve(import.meta.dirname,'..')});
    assert.equal(report.baseline.runs[0].production,0);
    assert.equal(report.baseline.occupancy[0].physical_context,'basic_nominal');
    assert.equal(report.occupancyBasis,'basic');
    assert.equal(report.review.classification,'conditional');
    assert.deepEqual(report.approvalBlockers,['prospective_occupancy']);
  });

test('unknown Basic allowance cannot become zero through the compatibility reader',()=>{
  const data=controlled();
  data.capabilities[0].setup_minutes=null;
  data.evidence[0].restart={state:'outsidePilot',basicSeconds:'0'};
  const report=buildPlanningShadow(scope,data);
  assert.equal(report.solverInput.orders.length,0);
  assert.equal(report.sourceOrders[0].lines[0].basicSeconds,null);
  assert.ok(report.sourceOrders[0].lines[0].limitations.includes('basic_allowance_unverified'));
});

test('a mandatory physical hold takes precedence over a continuity indication',()=>{
  const data=controlled();
  data.evidence[0].restart.state='restartEvidenceIncomplete';
  const report=buildPlanningShadow(scope,data);
  assert.equal(report.solverInput.orders.length,0);
  assert.ok(report.sourceOrders[0].lines[0].limitations.includes('future_physical_context_blocked'));
});

test('verified active quantity protects capacity and shared raw stock, while conflicting holds withhold capacity',()=>{
  const data=controlled();
  data.centers[0]={...data.centers[0],status:'running',dependency_mode:'blocking',impact_scope:'whole_line'};
  data.holds[0].execution=[{id:id(10),state:'ACTIVE',item:id(11)}];
  data.protected_sources=[{id:id(11),line:id(2),code:'ACTIVE-1',unit:'meter',stock_eligible:true,
    product_id:id(4),remaining:'25',target:'25',requirements:{mode:'DIRECT_RAW',recipe:id(6),
      inputs:[{id:id(7),kind:'material',unit:'kg',quantity:'1.500'}]},assigned_stock:{[id(7)]:'0.500'}}];
  const snapshot=buildPlanningShadow(scope,data);
  assert.equal(snapshot.lineEvidence[0].protectedExecution.release,15);
  assert.deepEqual(snapshot.solverInput.lines[0].holds,[[0,15]]);
  assert.equal(snapshot.solverInput.materials[0].opening,15001);
  data.boards[0].board.total=1;
  data.boards[0].board.rows=[{id:id(12),kind:'MAINTENANCE',payload:{schedule:{occupancy:{
    reserved:true,start:'2026-12-01T06:02:00Z',finish:'2026-12-01T06:20:00Z'
  }}}}];
  const conflict=buildPlanningShadow(scope,data);
  assert.equal(conflict.solverInput.orders.length,0);
  assert.ok(conflict.lineEvidence[0].limitations.includes('active_run_conflicts_with_reserved_work'));
});
