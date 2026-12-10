import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const config=JSON.parse(readFileSync(root+'/runtime.json','utf8').replace(/^\uFEFF/,''));
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(config.database,'factory_lean_quality_local');
assert.equal(path.resolve(config.root).toLowerCase(),path.resolve(root).toLowerCase());
const {factory:f, owner, viewer, finished_warehouse:w}=config.context;
const values=[f,owner,viewer,w];
assert.ok(values.every(value=>/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)));
const product='c785063a-2e2c-4eba-a081-53beb4921d3c';
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const args=['-X','-w','-qAt','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',config.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const connect=run=>withDemandEvidenceConnection(path.join(config.bin,'psql.exe'),args,run,env);
const file='supabase/migrations/20261209113650_aps_phase_3c2_warehouse_capacity_evidence.sql';
const migration=readFileSync(file,'utf8');
assert.match(migration,/^begin;[\s\S]+\ncommit;\s*$/);
assert.equal((migration.match(/^commit;/gim)??[]).length,1);
const q=value=>"'"+String(value).replaceAll("'","''")+"'";
const date=hour=>`2026-12-08T${String(hour).padStart(2,'0')}:00:00.000Z`;
const safeGuard=`do $$begin
 if current_database()<>'factory_lean_quality_local' or host(inet_server_addr())<>'127.0.0.1' or inet_server_port()<>29719
 or (pg_control_system()).system_identifier::text<>'7705305281178211340' or
 to_regclass('private.aps_capacity_revisions') is not null then raise exception 'unexpected capacity test target'; end if;
 end$$;`;
const role=id=>`reset role; do $$begin perform set_config('request.jwt.claim.sub',${q(id)},true); end$$; set local role authenticated;`;
const doc={scope:{kind:'warehouse'},limits:[
  {id:'positions',dimension:'positions',unit:'position',value:'100',source:'Controlled bay count'},
  {id:'mass',dimension:'mass',unit:'kg',value:'500',source:'Controlled load placard'}],
  conversions:[
    {constraint:'positions',product,unit:'meter',packaging:'pipe-bundle',source:'Controlled pack test',unitsPerPackage:'1',positionsPerPackage:'1',stackingRule:'Single layer'},
    {constraint:'mass',product,unit:'meter',packaging:'pipe-bundle',source:'Controlled gross weight',factor:'2.5'}],
  opening:{at:date(9),complete:true,reference:'Controlled one-time physical count',differences:'',loads:[
    {id:'group-A',label:'Controlled group A',product,unit:'meter',packaging:'pipe-bundle',quantity:'85',source:'Controlled physical count',kind:'finished'}]}};
const draft=(expected, evidence=doc, requested=randomUUID(), when=date(8))=>
  `public.aps_capacity_configure(${q(f)},${q(w)},'draft',${expected},${q(when)},${q(JSON.stringify(evidence))}::jsonb,'Controlled draft',${q(requested)})`;
const approve=(expected,requested=randomUUID())=>
  `public.aps_capacity_configure(${q(f)},${q(w)},'approve',${expected},null,null,'Controlled approval',${q(requested)})`;
const read=`public.aps_capacity_read(${q(f)},${q(w)})`;
const failure=(sql,message)=>`select pg_temp.capacity_error(${q('select '+sql)},${q(message)});`;

let reached=false;
await connect(async query=>{
  await query("begin;set local lock_timeout='2s';set local statement_timeout='8s';"+safeGuard);
  await query(migration.replace(/^begin;\s*/,'').replace(/\ncommit;\s*$/,''));
  await query(`create function pg_temp.capacity_error(statement text, expected text) returns jsonb language plpgsql as $$
  begin
    begin execute statement; exception when others then
      if sqlerrm=expected or sqlstate=expected then return to_jsonb(expected); end if;
      raise exception 'expected %, received % (%)',expected,sqlerrm,sqlstate;
    end;
    raise exception 'expected %, but succeeded',expected;
  end$$;`);
  await query(role(owner));
  const [empty]=await query(`select ${read};`);
  assert.equal(empty.approved,null);assert.equal(empty.head,null);assert.equal(empty.canEdit,true);assert.equal(empty.canApprove,true);
  assert.ok(empty.movements.some(m=>m.warehouse===w&&m.kind==='receipt'));
  assert.equal(empty.movements.filter(m=>m.kind==='departure'&&!m.warehouse).length,2);
  await query(failure('count(*) from private.aps_capacity_revisions','42501'));
  await query(failure(`public.aps_capacity_read(${q(randomUUID())},${q(w)})`,'42501'));

  const bad=structuredClone(doc);
  bad.conversions[0].unit='kg';
  await query(failure(draft(0,bad),'capacity_conversion'));
  bad.conversions[0].unit='meter';bad.conversions.push(bad.conversions[0]);
  await query(failure(draft(0,bad),'capacity_duplicate'));
  bad.conversions.pop();bad.opening.complete=false;
  await query(failure(draft(0,bad),'capacity_opening'));

  const pendingDraft=draft(0,doc);
  const [saved]=await query(`select ${pendingDraft};`);
  assert.equal(saved.state,'draft');assert.equal(saved.revision,1);assert.equal(saved.actor_id,owner);
  assert.deepEqual((await query(`select ${pendingDraft};`))[0],saved);
  assert.equal((await query(`select ${read};`))[0].approved,null);
  const request=randomUUID();
  const [approved]=await query(`select ${approve(1,request)};`);
  assert.equal(approved.state,'approved');assert.equal(approved.revision,2);
  assert.deepEqual((await query(`select ${approve(1,request)};`))[0],approved);
  await query(failure(approve(1),'capacity_revision'));
  const second=structuredClone(doc);second.scope={kind:'zone',name:'Controlled bay B'};
  await query(`select ${draft(2,second,randomUUID(),date(10))};`);
  assert.equal((await query(`select ${read};`))[0].approved.revision,2);

  const group=empty.movements.find(m=>m.kind==='departure');
  assert.ok(group);
  const sourceDoc=structuredClone(doc);
  sourceDoc.conversions.forEach(rule=>Object.assign(rule,{product:group.item,unit:group.unit}));
  sourceDoc.opening.loads.forEach(load=>Object.assign(load,{product:group.item,unit:group.unit}));
  const next=draft(3,sourceDoc,randomUUID(),date(11));
  await query(`select ${next};`);
  await query(`select ${approve(4)};`);
  const attribution={scope:doc.scope,at:new Date(group.posted_at).toISOString(),group:'group-A',packaging:'pipe-bundle',
    source:'Controlled dispatch proof',reason:'Verify bounded movement correction'};
  const bind=(expected,data=attribution,request=randomUUID())=>`public.aps_capacity_attribute(${q(f)},${q(w)},'finished',${q(group.movement)},
    ${expected},${q(JSON.stringify(data))}::jsonb,${q(request)})`;
  const original=bind(0);
  const [bound]=await query(`select ${original};`);
  assert.equal(bound.revision,1);
  assert.deepEqual((await query(`select ${original};`))[0],bound);
  await query(failure(bind(0),'capacity_revision'));
  await query(failure(bind(1,{...attribution,packaging:'different packaging'}),'capacity_attribution_load'));
  const [corrected]=await query(`select ${bind(1,{...attribution,reason:'Controlled correction'})};`);
  assert.equal(corrected.revision,2);
  const [current]=await query(`select ${read};`);
  assert.equal(current.movements.find(m=>m.movement===group.movement).attribution_revision,2);
  await query(role(viewer));
  await query(failure(draft(0),'42501'));
  await query(failure(approve(1),'42501'));
  await query(failure(bind(2),'42501'));
  await query('reset role;');
  const [stored]=await query(`select jsonb_build_object('revisions',(select count(*) from private.aps_capacity_revisions),
    'attributions',(select count(*) from private.aps_capacity_attributions),
    'anonymousExecute',has_function_privilege('anon','public.aps_capacity_read(uuid,uuid)','EXECUTE'));`);
  assert.deepEqual(stored,{revisions:5,attributions:2,anonymousExecute:false});
  const locked=await connect(q2=>q2(`select to_jsonb(pg_try_advisory_xact_lock(hashtextextended('aps-capacity-config:'||${q(f)}||':'||${q(w)},0)));`));
  assert.deepEqual(locked,[false]);
  await query('rollback;');
  reached=true;
});
assert.ok(reached);
const [destroyed]=await connect(query=>query(`select to_jsonb(to_regclass('private.aps_capacity_revisions') is null and
  to_regprocedure('public.aps_capacity_read(uuid,uuid)') is null);`));
assert.equal(destroyed,true);
console.log('PASS guarded rollback: canonical identity, scoped permissions, bounded native reads, draft/approval/replay, movement correction, lock contention and schema removal.');
