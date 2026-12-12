import assert from 'node:assert/strict';
import test from 'node:test';
import {controlledIntegratedReview,liveIntegratedReview,matchesReviewEvidence} from '../src/services/aps-integrated-review.mjs';

const metric=(report,key)=>report.metrics.find(row=>row.key===key);

test('the recovery comparison separates estimated cost from realized results and withholds finance rows',async()=>{
  const report=await controlledIntegratedReview('recovery',true);
  assert.equal(report.preferred,'combined');
  assert.equal(report.recovered,'60');
  assert.equal(report.replacement,'40');
  assert.equal(metric(report,'work').delta,'120');
  assert.equal(metric(report,'material').delta,'110');
  assert.equal(metric(report,'covered').delta,'0');
  assert.equal(metric(report,'cost').delta,'900');
  assert.equal(metric(report,'cash').delta,'0');
  assert.deepEqual([report.measurement.approved,report.measurement.observed,report.measurement.realizedCash],[null,null,null]);
  const redacted=await controlledIntegratedReview('recovery');
  assert.ok(redacted.metrics.every(row=>row.unit!=='QAR'));
  assert.equal(redacted.financialVisible,false);
});

test('customer timing takes priority and shared or restricted resources cannot claim a comparison benefit',async()=>{
  const delivery=await controlledIntegratedReview('delivery');
  assert.equal(delivery.preferred,'replacement');
  assert.equal(metric(delivery,'covered').delta,'-60');
  const budget=await controlledIntegratedReview('budget',true);
  assert.deepEqual(budget.blockers,['reserve','budget']);
  assert.equal(metric(budget,'budgetUsed').reference,'5500');
  assert.equal(metric(budget,'cash').delta,null);
  const shared=await controlledIntegratedReview('shared');
  assert.deepEqual(shared.blockers,['protected-material-availability']);
  assert.equal(shared.state,'blocked');
  assert.equal(metric(shared,'material').delta,null);
});

test('the live coverage fingerprint ignores read time and rejects changed source evidence',()=>{
  const input={asOf:'cutoff1',product:{id:'p',unit:'meter'},outstanding:'6',categories:{physical:'2'},net:null};
  const first=liveIntegratedReview(input);
  const readAgain=liveIntegratedReview({...input,asOf:'cutoff2'});
  const changed=liveIntegratedReview({...input,outstanding:'7'});
  assert.equal(first.coverage.incoming,null);
  assert.equal(first.coverage.net,null);
  assert.ok(matchesReviewEvidence(first.evidence,readAgain.evidence));
  assert.ok(!matchesReviewEvidence(first.evidence,changed.evidence));
});
