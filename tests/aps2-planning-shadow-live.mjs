// Canonical preview probe. Credentials stay in memory and the route is advisory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const runtimePath=process.argv[2];
const installed=process.argv.includes('--installed');
assert.ok(runtimePath,'Pass the existing canonical runtime JSON');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const config=read(runtimePath);
assert.equal(path.resolve(config.root),path.resolve('D:/FactoryLean/Preview/review-20261108'));
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.database,'factory_lean_quality_local');
assert.equal(config.backendPort,29720);
assert.equal(config.applicationPort,29721);
assert.equal(config.databasePort,29719);
assert.equal(path.resolve(config.repo).toLowerCase(),path.resolve(import.meta.dirname,'..').toLowerCase());
const accounts=read(path.join(config.root,'local-credentials.json')).accounts;
const base='http://127.0.0.1:29721';
const start=new Date(Math.ceil((Date.now()+15*60000)/60000)*60000).toISOString();
const scope={factory:config.context.factory,start,end:new Date(Date.parse(start)+86400000).toISOString(),
  lines:['c1bb5ceb-c025-4b8c-b005-592115a15224','0d412199-b82c-4dab-8aa0-0f8d0b20aee5'],
  orders:['27d8a3c4-379b-4cc2-8ce1-255c180ad247','3876b593-34a5-463d-a187-6c91695f1c6f',
    '6107da4e-cab5-4315-b84e-686a6ecec232','ae8117d9-e301-4206-a71d-72755c7a8d59']};
const post=(route,body,cookie)=>fetch(base+route,{method:'POST',headers:{origin:base,'content-type':'application/json',
  ...(cookie?{cookie}:{})},body:JSON.stringify(body)});
const login=async id=>{
  const account=accounts.find(row=>row.id===id);assert.ok(account);
  const reply=await post('/api/auth',{email:account.email,password:account.password});
  assert.equal(reply.status,200);
  return reply.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
};
const endpoint='/api/planning-shadow',owner=await login(config.context.owner);
const viewer=await login(config.context.viewer);
async function verifyReview(recommendation,comparison){
  assert.match(recommendation,/^[a-f0-9-]{36}$/);
  const reviewScope={factory:scope.factory,recommendation};
  const detail=await post(endpoint+'/review',{...reviewScope,operation:'read'},owner);
  assert.equal(detail.status,200);
  const saved=await detail.json();
  assert.equal(saved.classification,'conditional');
  assert.ok(['presented','stale'].includes(saved.state));
  if(comparison){
    assert.equal(saved.identity,comparison.identity);
    assert.deepEqual(saved.check,comparison.verification);
  }
  assert.match(saved.versions.checker,/^[a-f0-9]{64}$/);
  assert.equal((await post(endpoint+'/review',{...reviewScope,operation:'read'},viewer)).status,403);
  assert.equal((await post(endpoint+'/review',{...reviewScope,operation:'approve',expected:1,
    request:crypto.randomUUID(),explanation:'Verify the conditional approval guard'},owner)).status,400);
  assert.equal((await post(endpoint+'/review',{...reviewScope,operation:'apply',expected:2,
    request:crypto.randomUUID(),explanation:'Verify the application boundary'},owner)).status,400);
  console.log(`PASS existing live advisory ${saved.id}, authorized read, conditional and unauthorized approval guards.`);
}
const existing=process.argv.find(value=>value.startsWith('--review-id='))?.slice('--review-id='.length);
if(existing){
  await verifyReview(existing);
  process.exit(0);
}
assert.equal((await post(endpoint,scope)).status,401);
assert.equal((await post(endpoint,scope,viewer)).status,403);
assert.equal((await post(endpoint,{...scope,factory:'8364ccf3-3364-4c59-b34b-258ad449f2cf'},owner)).status,403);
assert.equal((await post(endpoint,{...scope,apply:true},owner)).status,400);
const response=await post(endpoint,scope,owner);
assert.equal(response.status,200);
const result=await response.json();
assert.equal(result.advisoryOnly,true);
assert.equal(result.advancedPlanning,false);
assert.equal(result.automaticAdoption,false);
assert.equal(result.recommendationClass,'conditional');
if(installed){
  assert.equal(result.review.classification,'conditional');
  assert.equal(result.review.state,'presented');
  assert.equal(result.review.revision,1);
  await verifyReview(result.review.id,result);
}else{
  assert.deepEqual(result.review,{classification:'conditional',state:'presented',revision:null,id:null});
}
const blocked=await post(endpoint+'/review',{factory:scope.factory,recommendation:scope.orders[0],
  operation:'apply',expected:2,request:scope.orders[1],explanation:'Cannot apply from preview'},owner);
assert.equal(blocked.status,400);
assert.ok(result.baseline.runs.length>=2);
assert.ok(result.optimized.runs.length>=2);
assert.deepEqual(result.verification,['baseline','optimized']);
assert.ok(result.approvedPlan.some(plan=>plan.reference==='PO-0001205'&&plan.status==='active'));
const active=result.lineEvidence.find(line=>line.protectedExecution?.reference==='PO-0001205');
assert.equal(active.protectedExecution.remaining,'11.5');
assert.equal(active.protectedExecution.forecastOnly,true);
for(const schedule of [result.baseline,result.optimized]){
  assert.ok(schedule.runs.filter(run=>run.line===active.line).every(run=>run.staging>=active.protectedExecution.release));
  assert.ok(schedule.demand.every(row=>row.estimated_delivery===null&&row.actual_warehouse_readiness===null));
}
assert.ok(result.sourceOrders.some(order=>order.reference==='PO-0001205'&&order.combined.length));
assert.ok(result.sourceOrders.every(order=>order.deliveryLead===null));
assert.ok(result.currentMaterial.some(row=>row.unit==='kg'&&typeof row.quantity==='string'&&row.revision));
const score=s=>Object.fromEntries(s.score).makespan;
console.log(`PASS canonical permissions and populated conditional shadow: checked dispatch ${score(result.baseline)} min, checked CP-SAT ${score(result.optimized)} min; active hold ${active.protectedExecution.release} min.`);
