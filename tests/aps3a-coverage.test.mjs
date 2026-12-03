import test from 'node:test';
import assert from 'node:assert/strict';
import {demandCoverageScope,demandCoverageSelect,reconcileDemandCoverage} from '../src/services/aps3a-coverage.mjs';

const asOf='2026-12-03T08:00:00Z';
const requested='2026-12-06T08:00:00Z';
const line=(id,outstanding,reserved,blockedPhysical='0')=>({id,reference:id,outstanding,reserved,blockedPhysical,requested});
const link=(line,item,quantity,received='0',released='0')=>({line,item,quantity,received,released});
const item=(id,totalAllocated,available,patch={})=>({id,reference:id,totalAllocated,available,pending:'0',
  compatible:true,requiresCombination:false,combined:false,status:'planned',held:false,finish:null,...patch});
const input=(patch={})=>({product:{unit:'meter'},asOf,stock:{onHand:'0',reserved:'0',consistent:true,free:'0'},
  demand:[],links:[],items:[],events:[],purchased:[],...patch});
const report=(source,expected)=>{
  const result=reconcileDemandCoverage(source);
  assert.equal(result.status,'ready');
  assert.deepEqual(result.categories,expected);
  // Fixtures use integer hundredths independently of the model's exact decimal helpers.
  const hundredths = value => Math.round(Number(value)*100);
  assert.equal(Object.values(expected).reduce((a,b)=>a+hundredths(b),0),hundredths(result.outstanding));
  return result;
};

test('uses current allocation quantity once and uses shared remaining quantity only once',()=>{
  const result=report(input({
    stock:{onHand:'21',reserved:'21',consistent:true,free:'0'},demand:[line('a','30','0'),line('b','30','16'),line('c','30','5')],
    links:[link('a','first','19'),link('a','shared','11'),link('b','second','9.5','0','10'),link('b','shared','4.5','6'),
      link('c','third','25'),link('c','received','0','5')],
    items:[item('first','19','19'),item('second','9.5','9.5'),item('third','25','25'),
      item('shared','15.50','11.5',{combined:true,requiresCombination:true,status:'active',finish:'2026-11-25T06:23:00Z'}),
      item('received','0','0',{combined:true,status:'completed'})],
    events:[{kind:'production_receipt',quantity:'15'},{kind:'production_receipt',quantity:'6'}]
  }),{physical:'21',incoming:'65',other:'0',uncovered:'0',unresolved:'4'});
  assert.equal(result.net,null);
  assert.equal(result.quantityCovered,'86');
  assert.equal(result.timelyCoverage,null);
  assert.equal(result.supply.find(row=>row.id==='shared').finish,null);
  assert.equal(result.supply.find(row=>row.id==='shared').overdue,true);
  assert.equal(result.supply.find(row=>row.id==='received').covered,'0');
  assert.equal(result.events.length,2);
  assert.ok(result.orders.slice(0,2).every(row=>row.links.some(l=>l.item==='shared'&&l.sharedUnresolved)));
});

test('counts eligible free stock once against the aggregate shortfall, with exact partial quantities',()=>{
  const result=report(input({demand:[line('a','3.350','0.25'),line('b','2.1','0')],links:[link('a','one','1.10')],
    stock:{onHand:'0.3',reserved:'0.25',consistent:true,free:'0.05'},items:[item('one','1.10','1.1')]}),
    {physical:'0.25',incoming:'1.1',other:'0.05',uncovered:'4.05',unresolved:'0'});
  assert.equal(result.net,'4.05');
});

test('holds, incomplete dedicated allocations and unverified purchases withhold net demand',()=>{
  const result=report(input({demand:[line('a','9','3','2')],links:[link('a','held','2'),link('a','missing','1')],
    stock:{onHand:'3',reserved:'3',consistent:true,free:'0'},items:[item('held','2','2',{held:true})],
    purchased:[{code:'PR-x',quantity:'4'}]}),
    {physical:'1',incoming:'0',other:'0',uncovered:'0',unresolved:'8'});
  assert.equal(result.net,null);
  assert.equal(result.supply[0].state,'held');
});

test('an unallocated Sales-linked production candidate prevents an exact shortfall',()=>{
  const result=report(input({demand:[line('a','3','0')],otherCandidate:true}),
    {physical:'0',incoming:'0',other:'0',uncovered:'0',unresolved:'3'});
  assert.equal(result.net,null);
});

test('does not count a shared source outside the scope or an unconfirmed combination',()=>{
  for(const rows of [
    [item('shared','12','12')],
    [item('shared','5','5',{requiresCombination:true})],
    [item('shared','5','5',{compatible:false})]
  ]) {
    report(input({demand:[line('a','5','0')],links:[link('a','shared','5')],items:rows}),
      {physical:'0',incoming:'0',other:'0',uncovered:'0',unresolved:'5'});
  }
});

test('distinguishes dated production, pending receipt, unknown receipt date and exact net',()=>{
  const result=report(input({demand:[line('a','6','0')],
    links:[link('a','scheduled','2'),link('a','receipt','2')],items:[
      item('scheduled','2','2',{finish:requested,starts:asOf,line:'line'}),
      item('receipt','2','2',{status:'completed',pending:'2'})
    ]}),{physical:'0',incoming:'4',other:'0',uncovered:'2',unresolved:'0'});
  assert.equal(result.supply[0].finish,requested);
  assert.equal(result.supply[1].state,'awaitingReceipt');
  assert.equal(result.supply[1].finish,null);
  assert.equal(result.supply[1].productionState,'completed');
  const heldForQuality=reconcileDemandCoverage(input({demand:[line('a','2','0')],links:[link('a','quality','2')],
    items:[item('quality','2','2',{status:'completed',pending:'2',awaitingQuality:true})]}));
  assert.equal(heldForQuality.supply[0].state,'awaitingQuality');
  assert.equal(heldForQuality.supply[0].finish,null);
  assert.equal(result.net,'2');
  assert.equal(result.timelyCoverage,null);
});

test('fails closed on truncated, overcommitted or inconsistent stock evidence',()=>{
  assert.equal(reconcileDemandCoverage(input({demand:Array.from({length:101},(_,i)=>line(String(i),'1','0'))})).reason,'scope');
  assert.equal(reconcileDemandCoverage(input({demand:[line('a','1','1')],links:[link('a','one','1')]})).reason,'data');
  report(input({demand:[line('a','4','1')],stock:{onHand:'1',reserved:'1',consistent:false,free:'1'}}),
    {physical:'0',incoming:'0',other:'0',uncovered:'0',unresolved:'4'});
});

test('the local source contract only accepts exact UUID identifiers and has no refresh or allocation commands',()=>{
  const scope={factory:'aaaaaaaa-0000-0000-0000-000000000001',product:'bbbbbbbb-0000-0000-0000-000000000002'};
  assert.deepEqual(demandCoverageScope(scope),scope);
  assert.throws(()=>demandCoverageScope({...scope,apply:true}),{code:'22023'});
  assert.throws(()=>demandCoverageScope({...scope,product:'any'}),{code:'22023'});
  const sql=demandCoverageSelect(scope);
  assert.match(sql,/private\.quality_production_remaining/);
  assert.match(sql,/private\.output_stock_free/);
  assert.doesNotMatch(sql,/production_start_readiness|stock_refresh|allocate_sales_line|\b(insert|update|delete)\b/i);
});
