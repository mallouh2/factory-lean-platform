import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compareLiquidity,projectLiquidity} from '../src/services/aps3d-liquidity.mjs';

const start='2026-12-12';
const part=(date,inflows,supplier,operating='0')=>({start:date,inflows,supplier,operating});
const snapshot=(override={},today=start)=>{
  const input={currency:'QAR',effective:start,end:'2026-12-19',cadence:'weekly',cash:'100000',reserve:'20000',budget:null,
    periods:[part(start,'0','30000','40000')],obligations:[{date:'2026-12-14',amount:'10000'}],...override};
  const active={revision:4,input,effective_date:input.effective,period_end:input.end};
  return {today,active,head:active};
};
const payment=(amount,date=start,coverage='incremental',id='proposal')=>({id,date,amount,coverage});
const candidate=(...payments)=>({revision:4,currency:'QAR',payments});

test('CF01 keeps reserve shortfall and negative cash funding separate',()=>{
  const {baseline,candidate:trial}=compareLiquidity(snapshot(),candidate(payment('25000')));
  assert.equal(baseline.periods[0].closing,'20000');
  assert.equal(trial.periods[0].closing,'-5000');
  assert.equal(trial.fundingGap,'5000');
  assert.equal(trial.reserveShortfall,'25000');
  assert.equal(trial.firstReserve,start);
  assert.equal(trial.firstNegative,start);
});

test('CF02 preserves supported collection order and otherwise assumes receipts may arrive later',()=>{
  const revision=snapshot({periods:[part(start,'120000','30000','40000')]});
  const proposal=candidate(payment('25000','2026-12-16'));
  const inflow={id:'verified-timing',currency:'QAR',amount:'120000'};
  const early=compareLiquidity(revision,proposal,[{...inflow,date:'2026-12-15'}]);
  const late=compareLiquidity(revision,proposal,[{...inflow,date:'2026-12-17'}]);
  const sameDay=compareLiquidity(revision,proposal,[{...inflow,date:'2026-12-16'}]);
  const undated=compareLiquidity(revision,proposal);
  assert.equal(early.candidate.periods[0].closing,'115000');
  assert.equal(early.candidate.fundingGap,'0');
  for(const result of [late,sameDay,undated]){
    assert.equal(result.candidate.periods[0].closing,'115000');
    assert.equal(result.candidate.fundingGap,'5000');
  }
});

test('CF03 imports the reconciled obligation and CF06 takes only unrestricted cash',()=>{
  const result=projectLiquidity(snapshot({cash:'60000',periods:[part(start,'50000','80000')],obligations:[]}));
  assert.equal(result.opening,'60000');
  assert.equal(result.periods[0].obligations,'80000');
  assert.equal(result.periods[0].closing,'30000');
  assert.equal(result.lowest,'-20000');
});

test('CF04 separates remaining budget from cash, including explicit zero budget',()=>{
  const input={cash:'115000',budget:'100000'};
  const result=compareLiquidity(snapshot(input),candidate(payment('25000')));
  assert.equal(result.baseline.cashHeadroom,'15000');
  assert.equal(result.baseline.affordability,'15000');
  assert.equal(result.candidate.reserveShortfall,'10000');
  assert.equal(result.candidate.fundingGap,'0');
  assert.equal(result.budgetShortfall,'0');
  assert.equal(projectLiquidity(snapshot({...input,budget:'0'})).affordability,'0');
  assert.equal(projectLiquidity(snapshot({...input,budget:null})).budgetConfigured,false);
  assert.equal(compareLiquidity(snapshot({...input,budget:'20000'}),candidate(payment('25000'))).budgetShortfall,'5000');
});

test('CF05 has no implicit inventory cash movement and included payments stay counted once',()=>{
  const revision=snapshot({inventoryTransfer:'40000'});
  const result=compareLiquidity(revision,candidate(payment('40000',start,'included')));
  assert.equal(result.incremental,'0');
  assert.deepEqual(result.candidate,result.baseline);
  assert.equal(compareLiquidity(revision,candidate(payment('1',start,'unknown'))).candidate,null);
  assert.equal(compareLiquidity(revision,candidate(payment('1'),payment('1'))).candidate,null);
});

test('owner four-week case matches all closings, minima and budget-limited headroom',()=>{
  const result=projectLiquidity(snapshot({cash:'200000',reserve:'50000',budget:'60000',end:'2027-01-09',obligations:[],
    periods:[part(start,'30000','60000'),part('2026-12-19','40000','50000'),part('2026-12-26','20000','30000'),part('2027-01-02','30000','30000')]}));
  assert.deepEqual(result.periods.map(p=>p.closing),['170000','160000','150000','150000']);
  assert.deepEqual(result.periods.map(p=>p.minimum),['140000','120000','130000','120000']);
  assert.equal(result.lowest,'120000');
  assert.equal(result.cashHeadroom,'70000');
  assert.equal(result.affordability,'60000');
});

test('exact fractions survive roll-forward and cash at reserve has zero headroom',()=>{
  const result=projectLiquidity(snapshot({cash:'100000000000000000.000000000001',reserve:'100000000000000000',
    periods:[part(start,'0.000000000002','0.000000000001')],obligations:[]}));
  assert.equal(result.periods[0].closing,'100000000000000000.000000000002');
  assert.equal(result.lowest,'100000000000000000');
  assert.equal(result.cashHeadroom,'0');
  assert.equal(result.status,'within-reserve');
});

test('monthly clamping, partial horizon end and installments retain their boundaries',()=>{
  const revision=snapshot({effective:'2027-01-31',end:'2027-04-03',cadence:'monthly',cash:'100',reserve:'20',obligations:[],
    periods:[part('2027-01-31','50','0'),part('2027-02-28','0','0'),part('2027-03-31','0','10')]},'2027-01-31');
  const result=compareLiquidity(revision,candidate(payment('40','2027-02-28','incremental','a'),payment('5','2027-04-02','incremental','b')));
  assert.deepEqual(result.candidate.periods.map(p=>p.end),['2027-02-28','2027-03-31','2027-04-03']);
  assert.deepEqual(result.candidate.periods.map(p=>p.candidatePayments),['0','40','5']);
  assert.deepEqual(result.candidate.periods.map(p=>p.closing),['150','110','95']);
  assert.equal(compareLiquidity(revision,candidate(payment('1','2027-04-03'))).candidate,null);
});

test('missing periods, opening, reserve, inputs, invalid dates and currency withhold affordability',()=>{
  const incomplete=projectLiquidity(snapshot({end:'2026-12-26',periods:[part(start,'0',null,'0')]}));
  assert.equal(incomplete.status,'incomplete');
  assert.equal(incomplete.periods[0].inflows,'0');
  assert.equal(incomplete.periods[0].obligations,null);
  assert.equal(incomplete.periods[1].inflows,null);
  assert.equal(incomplete.affordability,null);
  assert.deepEqual(incomplete.missing,['amounts','periods']);
  for(const config of [{cash:null},{reserve:null},{currency:'bad'},{obligations:[{date:'2026-12-19',amount:'100'}]}]){
    assert.equal(projectLiquidity(snapshot(config)).affordability,null);
  }
  assert.equal(compareLiquidity(snapshot(),{...candidate(payment('1')),currency:'USD'}).candidate,null);
  assert.equal(compareLiquidity(snapshot(),{...candidate(payment('1')),revision:3}).candidate,null);
});

test('only server-local today matching the effective opening can produce an estimate',()=>{
  for(const today of ['2026-12-13','2026-12-18']){
    const stale=projectLiquidity(snapshot({},today));
    assert.equal(stale.status,'stale');assert.equal(stale.opening,null);assert.deepEqual(stale.periods,[]);
  }
  const elapsed=snapshot({},'2026-12-19');
  assert.equal(projectLiquidity({...elapsed,active:null}).status,'expired');
  assert.equal(projectLiquidity(snapshot({},'2026-12-11')).status,'future');
  assert.equal(projectLiquidity({today:start,active:null,head:null}).status,'unconfigured');
  const inconsistent=snapshot();
  inconsistent.active.period_end='2026-12-20';
  assert.equal(projectLiquidity(inconsistent).status,'incomplete');
  const revision=snapshot();
  assert.equal(projectLiquidity({...revision,head:{revision:5,input:{effective:'2026-12-13'}}}).revision,4);
});
