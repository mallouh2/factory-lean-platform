import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readDemandEvidence,readNativeDemandCoverage} from '../src/services/aps3b-analysis-evidence.mjs';
import {describeRecordedDemand} from '../src/services/aps3b-descriptive.mjs';
import {historyFields,historyPreview,parseHistoryFile} from '../src/services/aps3b-import.mjs';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';
import {databaseGuard,quote as q} from './production-recording-full-app/local-policy.mjs';

const cfg=JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
assert.equal(cfg.root,'D:/FactoryLean/Preview/review-20261108');
assert.equal(cfg.databasePort,29719);
assert.equal(cfg.database,'factory_lean_quality_local');
const connect=run=>withDemandEvidenceConnection(path.join(cfg.bin,'psql.exe'),['-X','-qAt','-w','-h','127.0.0.1',
  '-p','29719','-U','quality_fixture','-d',cfg.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],run,
  Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key))));
const migration=fs.readFileSync('supabase/migrations/20261207115039_aps_phase_3b_native_demand_coverage.sql','utf8').trim();
assert.match(migration,/^begin;\s+[\s\S]*\bcommit;$/);
const ddl=migration.replace(/^begin;/,'').replace(/commit;$/,'');
assert.doesNotMatch(ddl,/^\s*(commit|rollback);/im);
const installed=process.argv.includes('--installed');
const {factory,owner,viewer}=cfg.context;
const product=randomUUID(),newProduct=randomUUID();
const f=q(factory),p=q(product),actor=q(owner);
const scope={factory,product,source:'native',origin:'2026-11-02T01:00:00Z'};
const role=id=>`do $$begin perform set_config('request.jwt.claim.sub',${q(id)},true);end$$;set local role authenticated;`;
const decide=(action,effective,head,opts={})=>`public.aps_demand_coverage_decide(${f},${q(opts.request??randomUUID())},${head},${q(action)},${effective},
  ${opts.through??'null'},${opts.incident?q(opts.incident):'null'},'Isolated rollback evidence')`;

await connect(async query=>{
  await query(`begin;${databaseGuard(cfg)}set local timezone='UTC';set local lock_timeout='3s';set local statement_timeout='12s';
    do $$begin if (pg_control_system()).system_identifier::text<>'7705305281178211340'
        or to_regclass('private.aps_demand_analysis_work') is null
        or (to_regclass('private.aps_demand_coverage_decisions') is not null) is distinct from ${installed}
        then raise exception 'Unexpected trial state';end if;end$$;
    ${installed?'':ddl}
    update private.aps_demand_analysis_work set ready_at='infinity';
    insert into public.products(id,factory_id,name,code,unit,stage,stock_unit,product_kind,created_at)
    values (${p},${f},'Isolated coverage pipe','RB-${product.slice(0,8).toUpperCase()}','meter','finished','meter','FINISHED_PRODUCT','2026-09-01');
    create temporary table bookings on commit drop as
      select * from (values(0,8),(2,10),(4,12),(6,9),(7,11)) r(week,qty)
      cross join lateral (select gen_random_uuid() order_id,gen_random_uuid() line_id,r.week as witness) ids;
    insert into public.sales_orders(id,factory_id,code,requested_by,created_by,requested_delivery,safety_buffer_days,created_at,approved_at,status)
    select order_id,${f},'RB-'||order_id,${actor},${actor},case when week<>0 then '2026-11-09'::timestamptz end,0,
      '2026-09-07T09:00:00Z'::timestamptz+week*interval '7 days','2026-09-08T09:00:00Z'::timestamptz+week*interval '7 days','approved' from bookings;
    insert into public.sales_order_lines(id,factory_id,order_id,product_id,quantity,unit)
    select line_id,${f},order_id,${p},qty,'meter' from bookings;
    insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
    select ${f},gen_random_uuid(),${actor},'create',jsonb_build_object('requested_delivery',s.requested_delivery,
      'lines',jsonb_build_array(jsonb_build_object('product_id',${p},'unit','meter','quantity',case when b.week=2 then 7 else b.qty end))),
      b.order_id,s.created_at from bookings b join public.sales_orders s on s.id=b.order_id;
    insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
    select ${f},gen_random_uuid(),${actor},'change',jsonb_build_object('changes',jsonb_build_object('lines',
        jsonb_build_array(jsonb_build_object('id',line_id,'quantity',qty)))),order_id,'2026-09-21T12:00:00Z' from bookings where week=2;
    insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
    select ${f},gen_random_uuid(),${actor},'approve','{}',b.order_id,s.approved_at from bookings b join public.sales_orders s on s.id=b.order_id;`);

  const evaluate=async patch=>{
    const input=await readDemandEvidence(query,scope);
    assert.equal(input.status,'complete');
    const policy=await readNativeDemandCoverage(query,scope);
    return {input,policy,result:describeRecordedDemand(patch?.input??input,'meter',patch?.policy??policy)};
  };
  const undeclared=(await evaluate()).result;
  assert.equal(undeclared.coverage.verified,0);
  assert.equal(undeclared.buckets[0].observed,'8');
  assert.equal(undeclared.undated,0);
  assert.equal(undeclared.delivery.undated,'8');
  await query(`insert into private.aps_demand_coverage_decisions
    (factory_id,revision,request_id,action,effective_on,zone,reason,actor_id,recorded_at)
    values(${f},1,gen_random_uuid(),'native_only','2026-09-07','Asia/Qatar','Isolated chronological fixture',${actor},'2026-09-06');`);
  const {input,policy,result}=await evaluate();
  assert.deepEqual(result.buckets.filter(week=>!week.open).map(week=>week.observed),['8','0','10','0','12','0','9','11']);
  assert.deepEqual(result.coverage,{verified:8,closed:8});
  assert.equal(result.state,'available');
  assert.equal(result.metrics.average,6.25);
  assert.equal(result.metrics.positiveAverage,10);
  assert.equal(result.metrics.occurrence,0.625);
  assert.equal(result.metrics.adi,1.6);
  assert.equal(result.buckets.at(-1).open,true);
  assert.equal(result.buckets.at(-1).observed,null);
  assert.deepEqual(result.delivery.dated,[['2026-11-09','42']]);
  assert.equal(input.native.find(row=>row.original==='7').firstConfirmed,'10');

  const expectedWeeks=['8','0','10','0','12','0','9','11'];
  const firstMonday=Date.parse('2026-09-07T01:00:00Z');
  for(let weeks=1;weeks<=expectedWeeks.length;weeks++){
    const origin=new Date(firstMonday+weeks*7*86400000).toISOString();
    const weekScope={...scope,origin};
    const weekInput=await readDemandEvidence(query,weekScope);
    const weekPolicy=await readNativeDemandCoverage(query,weekScope);
    const snapshot=describeRecordedDemand(weekInput,'meter',weekPolicy);
    assert.deepEqual(snapshot.coverage,{verified:weeks,closed:weeks});
    assert.deepEqual(snapshot.buckets.filter(bucket=>!bucket.open).map(bucket=>bucket.observed),expectedWeeks.slice(0,weeks));
  }

  const interruption={action:'suspected',from:'2026-09-14',through:'2026-09-14',incident:randomUUID()};
  const trial=change=>describeRecordedDemand(input,'meter',{...policy,...change});
  const interrupted=trial({events:[interruption,...policy.events]});
  assert.equal(interrupted.buckets[1].observed,null);
  assert.ok(interrupted.buckets[1].flags.includes('interrupted'));
  assert.equal(interrupted.metrics.average,50/7);
  assert.equal(interrupted.metrics.occurrence,5/7);
  assert.equal(interrupted.metrics.adi,null);
  assert.equal(trial({events:[{...interruption,action:'cleared'},interruption,...policy.events]}).coverage.verified,8);
  assert.equal(trial({events:[{action:'other_channels',from:'2026-09-07'},...policy.events]}).coverage.verified,0);
  assert.equal(trial({events:[{action:'withdrawn',from:'2026-10-05'},...policy.events]}).coverage.verified,4);
  assert.equal(trial({events:[{...policy.events[0],from:'2026-09-09'}]}).buckets[0].verified,false);
  assert.equal(trial({eligibleFrom:'2026-09-09'}).buckets[0].verified,false);
  assert.equal(describeRecordedDemand({status:'incomplete',reason:'historyEvidenceMismatch'},'meter',policy).state,'incomplete');
  const laterScope={...scope,origin:'2026-11-16T01:00:00Z'};
  const laterInput=await readDemandEvidence(query,laterScope);
  const laterPolicy=await readNativeDemandCoverage(query,laterScope);
  assert.deepEqual(describeRecordedDemand(laterInput,'meter',laterPolicy).buckets.slice(-3).map(row=>row.observed),['0','0',null]);
  assert.deepEqual(describeRecordedDemand({...input,imported:[{grain:'week',quantity:'800',due:null}]},'meter',policy).coverage,result.coverage);

  await query(`insert into public.finished_goods_movements(factory_id,product_id,unit,kind,stock_delta,sales_line_id,created_at)
    values(${f},${p},'meter','opening_balance',3,null,'2026-09-29T10:00:00Z');
    insert into public.finished_goods_movements(factory_id,product_id,unit,kind,stock_delta,sales_line_id,created_at)
    select ${f},${p},'meter','dispatch',-3,line_id,'2026-09-29T12:00:00Z' from bookings where week=4;
    insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
    select ${f},gen_random_uuid(),${actor},'change','{"changes":{"cancel":true}}',order_id,
      case week when 4 then '2026-10-07T09:00:00Z'::timestamptz else '2026-10-22T09:00:00Z'::timestamptz end
      from bookings where week in (4,6);
    insert into public.fulfillment_commands(factory_id,request_id,actor_id,operation,payload,result_id,created_at)
    select ${f},gen_random_uuid(),${actor},'change',jsonb_build_object('changes',jsonb_build_object('requested_delivery','2026-11-16T10:00:00Z',
      'lines',jsonb_build_array(jsonb_build_object('id',line_id,'quantity','15')))),order_id,'2026-10-08T09:00:00Z' from bookings where week=2;`);
  const changed=await evaluate();
  assert.equal(changed.result.metrics.average,6.25);
  assert.deepEqual(changed.result.delivery.dated,[['2026-11-09','11'],['2026-11-16','15']]);
  assert.ok(changed.input.native.some(row=>row.cancelled&&row.shipped==='3'&&row.demand==='3'&&row.open==='0'));
  assert.ok(changed.input.native.some(row=>row.cancelled&&row.shipped==='0'&&row.demand==='0'&&row.open==='0'));
  assert.ok(changed.input.native.some(row=>row.firstConfirmed==='10'&&row.original==='7'&&row.ordered==='15'&&row.open==='15'));
  assert.deepEqual(changed.result.revisions.net,[['2026-09-07','8'],['2026-09-21','15'],['2026-10-05','3'],['2026-10-19','0'],['2026-10-26','11']]);
  const preApproval=await readDemandEvidence(query,{...scope,origin:'2026-09-21T22:00:00Z'});
  assert.ok(preApproval.native.some(row=>row.original==='7'&&row.firstConfirmed===null));

  const first=(await query("select coalesce(private.aps_demand_analysis_claim(),'null');"))[0];
  assert.equal(first.product_id,product);
  const testRequest=randomUUID();
  const prospective=decide('all_recorded',"(clock_timestamp() at time zone 'Asia/Qatar')::date+1",1,{request:testRequest});
  const retroactive=decide('native_only',"date '2026-09-07'",1);
  await query(`${role(viewer)}do $$begin begin perform public.aps_demand_coverage_read(${f});
    raise exception 'Viewer reached coverage audit'; exception when insufficient_privilege then null;end;
    begin perform ${prospective};raise exception 'Viewer changed coverage';exception when insufficient_privilege then null;end;end$$;reset role;`);
  await query(`${role(owner)}do $$begin begin perform ${retroactive};raise exception 'Retroactive certification accepted';
    exception when invalid_parameter_value then null;end;
    begin perform public.aps_demand_coverage_read(${q(randomUUID())});raise exception 'Foreign scope read';
    exception when insufficient_privilege then null;end;end$$;`);
  assert.deepEqual(await query(`select to_jsonb(${prospective});select to_jsonb(${prospective});`),['2','2']);
  const [journal]=await query(`select public.aps_demand_coverage_read(${f});`);
  assert.equal(journal.revision,'2');
  await query(`reset role;select to_jsonb(private.aps_demand_analysis_finish(${q(first.lease)},null,null,null));`)
    .then(output=>assert.deepEqual(output,['stale']));
  const incidentRequest=randomUUID();
  const record=decide('suspected',"date '2026-10-05'",2,{request:incidentRequest,through:"date '2026-10-06'"});
  const clear=decide('cleared',"date '2026-10-05'",3,{incident:incidentRequest,through:"date '2026-10-06'"});
  await query(role(owner));
  assert.deepEqual(await query(`select to_jsonb(${record});select to_jsonb(${clear});`),['3','4']);
  const [revised]=await query(`select public.aps_demand_coverage_read(${f});`);
  assert.equal(revised.incidents[0].action,'cleared');
  await query('reset role;');
  await query(`update private.aps_demand_analysis_work set ready_at='infinity' where product_id<>${p};`);
  // The worker opens a fresh read transaction after claiming. Keep its valid timestamp order inside this rollback.
  await query(`update private.aps_demand_analysis_work set evidence_changed_at=transaction_timestamp()
    where factory_id=${f} and product_id=${p};`);
  const [nextJob]=await query("select coalesce(private.aps_demand_analysis_claim(),'null');");
  assert.equal(nextJob.product_id,product);
  const liveScope={factory,product,source:'native'};
  const liveInput=await readDemandEvidence(query,liveScope);
  assert.equal(liveInput.status,'complete');
  const livePolicy=await readNativeDemandCoverage(query,liveScope);
  const liveResult=describeRecordedDemand(liveInput,'meter',livePolicy);
  const capturedAt=q(liveInput.snapshot.asOf);
  const digest=q(liveInput.revision);
  const serialized=q(JSON.stringify(liveResult));
  assert.deepEqual(await query(`select to_jsonb(private.aps_demand_analysis_finish(
    ${q(nextJob.lease)},${digest},${capturedAt}::timestamptz,${serialized}::jsonb));`),['stored']);
  assert.deepEqual(await query(`select to_jsonb(lease is null and ready_at=
    ((date_trunc('week',${capturedAt}::timestamptz at time zone 'Asia/Qatar')+interval '7 days') at time zone 'Asia/Qatar'))
    from private.aps_demand_analysis_work where factory_id=${f} and product_id=${p};`),[true]);
  await query(`insert into public.products(id,factory_id,name,code,unit,stage,stock_unit,product_kind)
    values (${q(newProduct)},${f},'Isolated new pipe','RB-${newProduct.slice(0,8).toUpperCase()}','meter','finished','meter','FINISHED_PRODUCT');`);
  assert.deepEqual(await query(`select to_jsonb(exists(select from private.aps_demand_analysis_work where product_id=${q(newProduct)}));`),[true]);

  const code=`RB-${newProduct.slice(0,8).toUpperCase()}`;
  const setup={sheet:'CSV',source:`rollback-${newProduct}`,dateBasis:'registration',grain:'week',start:'2026-08-10',end:'2026-08-16',
    mapping:Object.fromEntries(historyFields.map((field,index)=>[field,index])),aliases:{},attested:true};
  const row=['BOOKINGS-1',code,'2026-08-10','','16','meter','positive','1','','','','complete','Approved isolated source totals'];
  const file=Buffer.from([historyFields,row].map(line=>line.join(',')).join('\n'));
  const importedScope={factory,product:newProduct,source:'imported'};
  const review=historyPreview(await parseHistoryFile('rollback.csv',file),setup,{products:[{id:newProduct,code,unit:'meter'}],
    native:[],today:'2026-12-08',asOf:'2026-12-08T00:00:00Z'});
  assert.equal(review.ready,true);
  const json=value=>`${q(JSON.stringify(value))}::jsonb`;
  await query(role(owner));
  const [batch]=await query(`select public.aps_demand_import_stage(${f},'rollback.csv',${q(file.toString('base64'))},${json(setup)},${json(review.rows)});`);
  const decideImport=decision=>`select public.aps_demand_import_decide(${f},${q(batch.id)},${q(batch.token)},${q(decision)},'Isolated acceptance');`;
  await query(decideImport('approved'));
  await query('reset role;');
  // Simulate the worker's later transaction cutoff inside the isolated fixture.
  await query(`update private.aps_demand_import_decisions set recorded_at=transaction_timestamp() where batch_id=${q(batch.id)};`);
  const accepted=await readDemandEvidence(query,importedScope);
  assert.equal(accepted.imported[0].dateBasis,'registration');
  const importedResult=describeRecordedDemand(accepted,'meter',{events:[],unwitnessed:0});
  assert.equal(importedResult.imports.registrations.metrics.average,16);
  assert.equal(importedResult.coverage.verified,0);
  await query(role(owner));
  await query(decideImport('invalidated'));
  await query('reset role;');
  await query(`update private.aps_demand_import_decisions set recorded_at=transaction_timestamp() where batch_id=${q(batch.id)} and decision='invalidated';`);
  assert.deepEqual((await readDemandEvidence(query,importedScope)).imported,[]);
  await query('rollback;');
});
assert.deepEqual(await connect(query=>query("select to_jsonb(to_regclass('private.aps_demand_coverage_decisions') is not null);")),[installed]);
console.log(`PASS ${installed?'installed':'unapplied'} native coverage, Sales replay, import approval and withdrawal, and eight-week reference in canonical rollback.`);
