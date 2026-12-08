import assert from 'node:assert/strict';
import {test} from 'node:test';
import {describeDemand,describeRecordedDemand} from '../src/services/aps3b-descriptive.mjs';

const start=Date.parse('2024-01-01T00:00:00Z');
const day=n=>new Date(start+n*86400000).toISOString().slice(0,10);
const observation=(quantity,index,options={})=>({unit:'meter',grain:'week',date:day(index*7),end:day(index*7+7),
  state:quantity===0?'zero':'positive',quantity:quantity===null?null:String(quantity),source:'verified',
  evidence:{completeness:'complete'},...options});
const example=(imported=[],native=[],asOf='2026-12-07T08:00:00Z')=>({status:'complete',
  snapshot:{asOf,zone:'Asia/Qatar'},imported,native});
const native=(quantity,due='2024-01-05',unit='meter')=>({confirmedAt:'2024-01-01T00:00:00Z',due,demand:quantity,unit});
const sizes=values=>describeDemand(example(values.map((quantity,index)=>observation(quantity,index))),'meter').metrics;
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,`${actual} ≠ ${expected}`);

test('keeps gross 100 while as-of net progresses 100, 120, 80 and revisions retain their own weeks',()=>{
  const row={unit:'meter',booked:'2024-01-01',confirmedAt:'2024-01-02T08:00:00Z',due:null,
    firstConfirmed:'100',ordered:'80',revisions:[{knownAt:'2024-01-09T08:00:00Z',quantity:'120'},
      {knownAt:'2024-01-16T08:00:00Z',quantity:'80',reason:'40 cancelled'}]};
  const policy={events:[],unwitnessed:0};
  for(const [asOf,net,count] of [['2024-01-07T12:00:00Z','100',1],['2024-01-14T12:00:00Z','120',2],['2024-01-21T12:00:00Z','80',3]]){
    const result=describeRecordedDemand(example([],[row],asOf),'meter',policy);
    assert.equal(result.buckets[0].observed,'100');
    assert.deepEqual(result.revisions.net,[['2024-01-01',net]]);
    assert.deepEqual(result.revisions.events,[
      {start:'2024-01-01',confirmed:'100',increased:'0',decreased:'0',cancelled:'0'},
      {start:'2024-01-08',confirmed:'0',increased:'20',decreased:'0',cancelled:'0'},
      {start:'2024-01-15',confirmed:'0',increased:'0',decreased:'40',cancelled:'0'}].slice(0,count));
  }
});

test('computes verified rates, sample variance, ADI, CV² and independent pattern examples',()=>{
  const stable=sizes([10,10,10,10]);
  assert.equal(stable.average,10);
  assert.equal(stable.positiveAverage,10);
  assert.equal(stable.standardDeviation,0);
  assert.equal(stable.adi,1);
  assert.equal(stable.candidate,'smooth');
  const intermittent=sizes([0,8,0,0,10,0,0,12]);
  assert.equal(intermittent.average,3.75);
  assert.equal(intermittent.positiveAverage,10);
  assert.equal(intermittent.occurrence,0.375);
  assert.equal(intermittent.longestZero,2);
  near(intermittent.standardDeviation,Math.sqrt((308-8*3.75**2)/7));
  near(intermittent.adi,8/3);
  near(intermittent.cvSquared,0.04);
  assert.equal(intermittent.candidate,'intermittent');
  assert.equal(sizes([1,1,25,1,1]).candidate,'erratic');
  assert.equal(sizes([0,1,0,0,25,0,0,1]).candidate,'lumpy');
});

test('trends, repeat correlation and verified zero runs remain separate from classification',()=>{
  assert.equal(sizes([4,7,10,13]).slope,3);
  assert.equal(sizes([20,15,10,5]).slope,-5);
  assert.equal(sizes([10,0,0,0]).trailingVerifiedZero,3);
  assert.equal(sizes([0,0,0]).adi,null);
  assert.equal(sizes([0,0,0]).candidate,null);
  assert.equal(sizes([0,0,0]).occurrence,0);
  assert.equal(sizes([0,10,0]).cvSquared,null);
  assert.equal(sizes([0,10,0]).candidate,null);
  assert.equal(sizes(Array.from({length:103},(_,i)=>i%52+1)).seasonalCorrelation,null);
  near(sizes(Array.from({length:104},(_,i)=>i%52+1)).seasonalCorrelation,1);
  assert.equal(sizes(Array(104).fill(10)).seasonalCorrelation,null);
});

test('retains native positive demand with incomplete coverage, unresolved dates, exact sums and no import',()=>{
  const described=describeDemand(example([],[native('0.1'),native('0.2'),native('10','2024-01-19'),native('100','2030-01-01')]),'meter');
  assert.equal(described.evidence,'native');
  assert.equal(described.state,'insufficient');
  assert.deepEqual(described.coverage,{verified:0,closed:3});
  assert.deepEqual(described.buckets.map(week=>week.observed),['0.3',null,'10']);
  assert.deepEqual(described.buckets[1].flags,['missing']);
  assert.equal(described.metrics.average,null);
  near(described.metrics.recordedPositiveAverage,5.15);
  assert.equal(describeDemand(example(),'meter').state,'collecting');
  const unresolved=describeDemand(example([observation(10,0),observation(20,1)],[native('2',null),native('7','2024-01-13','piece')]),'meter');
  assert.equal(unresolved.state,'incomplete');
  assert.equal(unresolved.undated,1);
  assert.equal(unresolved.unitMismatch,1);
  assert.deepEqual(unresolved.buckets.map(week=>week.observed),['10','20']);
  assert.equal(unresolved.metrics.occurrence,null);
});

test('keeps positive quantities and simultaneous censoring, exceptional evidence and partial Qatar weeks distinct',()=>{
  const censor=observation(7,1,{state:'censored',evidence:{completeness:'partial'}});
  const exceptional=observation(18,3,{state:'exceptional'});
  const imported=[observation(0,0),censor,exceptional];
  const described=describeDemand(example(imported,[native('5','2024-01-10'),native('20','2024-01-23')],
    '2024-01-27T21:30:00Z'),'meter');
  assert.equal(described.evidence,'combined');
  assert.deepEqual(described.coverage,{verified:1,closed:3});
  assert.deepEqual(described.buckets.map(week=>[week.observed,week.flags]),[
    ['0',[]],['5',['censored','partial']],[null,['missing']],['38',['exceptional','partial']],
  ]);
  assert.equal(described.metrics.adi,null);
  assert.equal(described.metrics.trailingVerifiedZero,0);
  const boundary=describeDemand(example(imported,[],'2024-01-28T21:00:00Z'),'meter');
  assert.deepEqual(boundary.coverage,{verified:2,closed:4});
  assert.equal(boundary.buckets.at(-1).observed,'18');
  assert.equal(boundary.buckets.at(-1).verified,true);
});

test('requires a certified full week, keeps monthly grain, retains cancelled fulfilled demand and rejects incomplete reads',()=>{
  const month=observation(120,0,{grain:'month',end:'2024-02-01'});
  const monthly=describeDemand(example([month]),'meter');
  assert.equal(monthly.months[0].quantity,'120');
  assert.equal(monthly.buckets.length,0);
  const daily=Array.from({length:7},(_,i)=>observation(i,0,{grain:'day',date:day(i),end:day(i+1)}));
  assert.equal(describeDemand(example(daily),'meter').buckets[0].observed,'21');
  assert.equal(describeDemand(example(daily),'meter').buckets[0].verified,true);
  assert.equal(describeDemand(example(daily.slice(1)),'meter').buckets[0].verified,false);
  const event=observation(100,1,{grain:'event',state:'cancelled',shipped:'30',due:'2024-01-15'});
  assert.equal(describeDemand(example([event]),'meter').buckets[0].observed,'30');
  assert.equal(describeDemand({status:'incomplete',reason:'historyEvidenceLimit'},'meter').state,'incomplete');
});
