import assert from 'node:assert/strict';
import {test} from 'node:test';
import {advisoryContext,planningFinancialAdvisory,purchasingAdvisory} from '../src/services/aps3d-financial-advisory.mjs';

const factory='controlled-factory',candidate={id:'requirement',revision:'7',quantity:'100.000000000001',supplier:'fixture-supplier'};
const today='2026-12-12',end='2027-01-09';
const row=(start,inflows,supplier)=>({start,inflows,supplier,operating:'0'});
const snapshot=(changes={},localDate=today)=>{
  const input={effective:today,end,currency:'QAR',cash:'200000',reserve:'50000',budget:'60000',ceiling:'800000',ownedBalances:false,
    cadence:'weekly',obligations:[],periods:[row(today,'30000','60000'),row('2026-12-19','40000','50000'),
      row('2026-12-26','20000','30000'),row('2027-01-02','30000','30000')],...changes};
  return {today:localDate,active:{revision:3,input,effective_date:input.effective,period_end:input.end},positions:[]};
};
const scenario=(financial,changes={})=>({basis:advisoryContext(factory,candidate,financial).basis,total:'80000',date:'',
  inclusion:'additional',budgetTreatment:'additional',additional:'',alternative:'',...changes});
const purchase=(financial,changes={})=>purchasingAdvisory(factory,candidate,financial,scenario(financial,changes));

test('separate cash, reserve, budget and funding reproduce the reference purchase',()=>{
  const result=purchase(snapshot());
  assert.equal(result.state,'shortfall');
  assert.equal(result.immediateAvailable,'60000');
  assert.equal(result.reserveShortfall,'10000');
  assert.equal(result.budgetShortfall,'20000');
  assert.equal(result.extraHeadroom,'20000');
  assert.equal(result.fundingGap,'0');
  assert.equal(result.lowest,'40000');
  assert.equal(result.inventory.state,'incomplete');
  assert.equal(result.warehouse,'separate');
  for(const key of ['opening','obligations','periods','costs','positions']) assert.equal(key in result,false);
});

test('withdrawal fits both constraints, exceeds cash alone, or exceeds budget alone',()=>{
  assert.equal(purchase(snapshot(),{total:'55000'}).state,'within-cash-and-budget');
  const cash=purchase(snapshot({budget:'100000'}));
  assert.equal(cash.budgetShortfall,'0');assert.equal(cash.reserveShortfall,'10000');
  const budget=purchase(snapshot(),{total:'65000'});
  assert.equal(budget.budgetShortfall,'5000');assert.equal(budget.reserveShortfall,'0');
  assert.equal(purchase(snapshot({budget:null}),{total:'65000'}).state,'within-cash');
  const unknown=purchase(snapshot(),{total:'55000',budgetTreatment:'unknown'});
  assert.equal(unknown.state,'incomplete');assert.equal(unknown.reserveShortfall,'0');assert.equal(unknown.budgetShortfall,null);
});

test('explicit payment inclusion and independent treatment of commitments',()=>{
  const included=purchase(snapshot(),{inclusion:'included',budgetTreatment:'included'});
  assert.equal(included.incremental,'0');assert.equal(included.lowest,'120000');assert.equal(included.budgetShortfall,'0');
  const budgetOnly=purchase(snapshot(),{inclusion:'included'});
  assert.equal(budgetOnly.reserveShortfall,'0');assert.equal(budgetOnly.budgetShortfall,'20000');
  const partial=purchase(snapshot(),{inclusion:'partial',additional:'20000'});
  assert.equal(partial.incremental,'20000');assert.equal(partial.lowest,'100000');
  assert.equal(purchase(snapshot(),{inclusion:'partial',additional:'80000.000000000001'}).reason,'inclusion');
  assert.equal(purchase(snapshot(),{inclusion:'unknown'}).reason,'inclusion');
});

test('dated alternative preserves price and budget and avoids unsupported dates',()=>{
  const financial=snapshot({periods:[row(today,'300000','160000'),row('2026-12-19','0','0'),row('2026-12-26','0','0'),row('2027-01-02','0','0')]});
  const immediate=purchase(financial,{alternative:'2026-12-19'});
  assert.equal(immediate.fundingGap,'40000');assert.equal(immediate.baselineReserveShortfall,'10000');
  assert.equal(immediate.alternative.state,'conditional');
  assert.equal(immediate.alternative.reserveShortfall,'10000');assert.equal(immediate.alternative.budgetShortfall,'20000');
  assert.equal(purchase(financial,{date:'2026-12-19'}).fundingGap,'0');
  assert.equal(purchase(financial,{date:end}).reason,'payment-date');
  assert.equal(purchase(financial,{date:'2026-12-11'}).reason,'payment-date');
  assert.equal(purchase(financial,{inclusion:'partial',additional:'20000',alternative:'2026-12-19'}).alternative.state,'unavailable');
});

test('stale settings, missing price, exact zero, changed revision and candidate identity',()=>{
  assert.equal(purchase(snapshot({},'2026-12-13')).reason,'finance');
  assert.equal(purchase(snapshot(),{total:''}).reason,'price');
  assert.equal(purchase(snapshot(),{total:'3e4'}).reason,'price');
  assert.equal(purchase(snapshot(),{total:'0'}).incremental,'0');
  const financial=snapshot();
  const old=scenario(financial);
  assert.deepEqual(purchasingAdvisory(factory,{...candidate,revision:'8'},financial,old),{state:'changed'});
  assert.deepEqual(purchasingAdvisory('other-factory',candidate,financial,old),{state:'changed'});
  assert.deepEqual(purchasingAdvisory(factory,{...candidate,supplier:'other'},financial,old),{state:'changed'});
  assert.deepEqual(purchasingAdvisory(factory,candidate,{...financial,active:{...financial.active,revision:4}},old),{state:'changed'});
});

test('Planning preserves unknown manufacturing cash, even if all materials are already owned',()=>{
  const financial=snapshot();
  const native=planningFinancialAdvisory(factory,candidate,financial);
  assert.equal(native.additionalAcquisition,null);assert.equal(native.incremental,null);
  const verified=planningFinancialAdvisory(factory,candidate,financial,{materials:{factory,candidate:candidate.id,revision:'7',allInputsOwned:true}});
  assert.equal(verified.additionalAcquisition,'0');assert.equal(verified.incremental,null);assert.equal(verified.state,'incomplete');
  assert.equal(verified.inventory.state,'incomplete');
});

test('the protected inventory model can breach its ceiling while the purchase fits cash and budget',()=>{
  const financial=snapshot({ceiling:'50'});
  const from='2026-12-12T00:00:00.000Z',to='2026-12-19T00:00:00.000Z';
  const arrival='2026-12-13T00:00:00.000Z';
  const ref={factory,source:'controlled',revision:'7',approval:'controlled',availableAt:from};
  const event={...ref,id:'receipt',claim:'receipt',state:'projected',kind:'acquire',requirement:candidate.id,at:arrival,order:0,
    slice:{id:'new-material',stage:'raw',item:'material',unit:'kg',pool:'raw'},quantity:'1',
    ownership:{...ref,state:'owned',effectiveAt:arrival},cost:{...ref,status:'estimate',currency:'QAR',amount:'75',recognizedAt:arrival,validFrom:from,expiresAt:to}};
  const evidence={revision:3,candidateRevision:'7',study:{factory,currency:'QAR',start:from,asOf:from,end:to,events:[],
    coverage:{...ref,scope:'whole-factory',complete:true,start:from,end:to},ceilings:[{...ref,currency:'QAR',at:from,amount:'50'}]},
  candidate:{...ref,requirement:candidate.id,events:[event]}};
  const result=purchasingAdvisory(factory,candidate,financial,scenario(financial,{total:'1000'}),evidence);
  assert.equal(result.state,'within-cash-and-budget');
  assert.equal(result.inventory.state,'breach');
  assert.equal(result.inventory.change,'75');
  assert.equal(result.inventory.headroom,'-25');
});
