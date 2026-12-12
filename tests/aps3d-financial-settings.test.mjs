import assert from 'node:assert/strict';
import {test} from 'node:test';
import {estimateNativeInventory} from '../src/services/aps3d-financial-settings.mjs';
import {financialPeriodStart} from '../src/utils/financial-inputs.mjs';

const factory='fixture';
const today='2026-12-10';
const settings={currency:'QAR',effective:today,end:'2027-01-10',ownedBalances:true,costs:[
  {kind:'material',item:'resin',unit:'kg',value:'20',basis:'actual',effective:today},
  {kind:'product',item:'pipe',unit:'meter',value:'5',basis:'estimated',effective:today},
  {kind:'wip',item:'pipe',unit:'meter',value:'2',basis:'estimated',effective:today},
]};
const position=(stage,id,item,unit,quantity)=>({stage,id,item,unit,quantity,source:'controlled'});
const snapshot=(positions,input=settings)=>({today,active:{actor_id:'authorized',revision:1,input},positions});

test('weekly and monthly labels follow the same anchored calendar boundaries as persistence',()=>{
  assert.equal(financialPeriodStart('2026-01-31','monthly',1),'2026-02-28');
  assert.equal(financialPeriodStart('2026-01-31','monthly',2),'2026-03-31');
  assert.equal(financialPeriodStart('2028-01-31','monthly',1),'2028-02-29');
  assert.equal(financialPeriodStart('2026-12-28','weekly',1),'2027-01-04');
  assert.equal(financialPeriodStart('2026-02-30','weekly',1),'');
});

test('weighted positions use exact decimal costs and remain a partial estimate',()=>{
  const positions=[position('raw','raw','resin','kg','3'),position('wip','work','pipe','meter','4'),
    position('finished','finished','pipe','meter','5'),position('transit','owned-transit','resin','kg','1')];
  const report=estimateNativeInventory(factory,snapshot(positions));
  assert.equal(report.known,'113');
  assert.equal(report.classification,'authorized-estimate');
  assert.deepEqual(report.missing,['unreconciled-custody']);
  const exact={...settings,costs:[{...settings.costs[0],value:'0.000000000001'}]};
  const precise=position('raw','raw','resin','kg','0.000000000001');
  assert.equal(estimateNativeInventory(factory,snapshot([precise],exact)).known,'0.000000000000000000000001');
});

test('quantity, ownership, dated or unit cost gaps remain unknown and duplicate positions fail closed',()=>{
  const raw=position('raw','raw','resin','kg','3');
  assert.equal(estimateNativeInventory(factory,{active:null}).known,null);
  assert.equal(estimateNativeInventory(factory,snapshot([raw],{...settings,ownedBalances:false})).known,null);
  assert.deepEqual(estimateNativeInventory(factory,snapshot([raw,raw])).missing,['duplicate-position']);
  assert.deepEqual(estimateNativeInventory(factory,snapshot([raw,{...raw,stage:'transit'}])).missing,['duplicate-position']);
  const data=snapshot([raw,position('finished','pipe','pipe','meter','-1'),position('wip','work','pipe','piece','4')]);
  const result=estimateNativeInventory(factory,data);
  assert.equal(result.known,'60');
  assert.deepEqual(result.omitted,{missingCost:1,unknownQuantity:1});
  assert.equal(estimateNativeInventory(factory,snapshot([raw],{...settings,costs:[{...settings.costs[0],effective:'2027-01-09'}]})).known,null);
  assert.equal(estimateNativeInventory(factory,snapshot([raw],{...settings,costs:[{...settings.costs[0],value:'0'}]})).known,'0');
});
