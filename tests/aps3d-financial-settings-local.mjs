import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {withDemandEvidenceConnection} from './production-recording-full-app/demand-evidence-connection.mjs';
import {estimateNativeInventory} from '../src/services/aps3d-financial-settings.mjs';
import {financialPeriodStart} from '../src/utils/financial-inputs.mjs';
import {exportDatasets} from '../src/utils/factory-export.mjs';

const root='D:/FactoryLean/Preview/review-20261108';
const config=JSON.parse(readFileSync(root+'/runtime.json','utf8').replace(/^\uFEFF/,''));
const migration='supabase/migrations/20261210105648_aps_phase_3d2_financial_settings.sql';
const out='D:/FactoryLean/Reports/Project-Continuity/APS-3D2-20261210';
assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
assert.equal(config.databaseHost,'127.0.0.1');
assert.equal(config.databasePort,29719);
assert.equal(config.database,'factory_lean_quality_local');
assert.equal(path.resolve(config.root).toLowerCase(),path.resolve(root).toLowerCase());
const {factory,owner,viewer,worker}=config.context;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
assert.ok([factory,owner,viewer,worker].every(id=>uuid.test(id)));
const quote=value=>`'${String(value).replaceAll("'","''")}'`;
const wire=doc=>`${quote(JSON.stringify(doc))}::jsonb`;
const sql=readFileSync(migration,'utf8');
assert.match(sql,/^begin;[\s\S]+\ncommit;\s*$/);
assert.equal((sql.match(/^commit;/gim)??[]).length,1);
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
const args=['-X','-w','-qAt','-h','127.0.0.1','-p','29719','-U','quality_fixture','-d',config.database,'-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const connect=run=>withDemandEvidenceConnection(path.join(config.bin,'psql.exe'),args,run,env);
const guard=`do $$begin
 if current_database()<>'factory_lean_quality_local' or host(inet_server_addr())<>'127.0.0.1' or inet_server_port()<>29719
   or (pg_control_system()).system_identifier::text<>'7705305281178211340' or session_user<>'quality_fixture'
   or to_regclass('private.aps_finance_revisions') is not null
 then raise exception 'unexpected finance rollback target';end if;end $$;`;
const role=id=>`reset role; do $$begin perform set_config('request.jwt.claim.sub',${quote(id)},true); end$$; set local role authenticated;`;
const read=`public.aps_finance_read(${quote(factory)})`;
const save=(doc,expected=0,request=randomUUID())=>`public.aps_finance_update(${quote(factory)},${expected},${quote(request)},${wire(doc)})`;
const reject=(sql,state,message='')=>`select pg_temp.finance_denial(${quote(sql)},${quote(state)},${quote(message)});`;
const checks=[];

const fixture=await connect(async query=>{
  await query("begin;set local lock_timeout='2s';set local statement_timeout='8s';"+guard);
  await query(sql.replace(/^begin;\s*/,'').replace(/\ncommit;\s*$/,''));
  await query(`create function pg_temp.finance_denial(statement text,wanted text,reason text) returns jsonb language plpgsql as $$
  begin
    begin execute statement; exception when others then
      if sqlstate=wanted and (reason='' or sqlerrm=reason) then return to_jsonb(wanted);end if;
      raise exception 'expected %, received % (%)',wanted,sqlstate,sqlerrm;
    end;
    raise exception 'expected %, statement succeeded',wanted;
  end$$;`);
  await query(`grant execute on function pg_temp.finance_denial(text,text,text) to authenticated,anon;`);
  await query(role(owner));
  await query(reject(`select ${read}`,'42501'));
  await query('reset role;');
  checks.push('Existing owner receives no automatic financial grant');

  const [context]=await query(`select jsonb_build_object('other',(select id from public.factories where id<>'${factory}' order by id limit 1),
    'product',(select jsonb_build_object('id',id,'unit',stock_unit) from public.products where factory_id='${factory}' and stock_unit is not null order by id limit 1),
    'material',(select jsonb_build_object('id',id,'unit',unit) from public.materials where factory_id='${factory}' order by id limit 1),
    'today',(statement_timestamp() at time zone timezone)::date) from public.factories where id='${factory}';`);
  assert.match(context.other,uuid);
  const pkg=randomUUID(), supplier=randomUUID(), po=randomUUID();
  await query(`insert into public.user_permissions(factory_id,user_id,module,action) values
    ('${factory}','${owner}','finance','view'),('${factory}','${owner}','finance','edit');
    insert into public.permission_packages(id,factory_id,name) values('${pkg}','${factory}','Controlled financial read');
    insert into public.permission_package_permissions(factory_id,package_id,module,action) values('${factory}','${pkg}','finance','view');
    insert into public.member_permission_packages(factory_id,user_id,package_id) values('${factory}','${viewer}','${pkg}');
    insert into public.cost_estimates(factory_id,product_id,version,currency,raw_material) values('${factory}','${context.product.id}',999999,'QAR',123456.77);
    insert into public.suppliers(id,factory_id,name) values('${supplier}','${factory}','Controlled rollback');
    insert into public.purchase_orders(id,factory_id,supplier_id) values('${po}','${factory}','${supplier}');
    insert into public.goods_receipts(factory_id,purchase_order_id,material_id,quantity,unit_cost)
      values('${factory}','${po}','${context.material.id}',1,123456.79);`);

  await query(role(owner));
  const [empty]=await query(`select ${read};`);
  assert.equal(empty.head,null);assert.equal(empty.active,null);assert.equal(empty.canEdit,true);
  const firstDay=context.today;
  const next=financialPeriodStart(firstDay,'weekly',1);
  const end=financialPeriodStart(firstDay,'weekly',8);
  const settings={currency:'QAR',cash:'999999999999999999.000000000001',reserve:'0',budget:null,ceiling:'120000',
    effective:firstDay,end,cadence:'weekly',transitionDays:7,ownedBalances:true,
    periods:[{start:firstDay,inflows:'10.000000000001',supplier:null,operating:'0'},{start:next,inflows:null,supplier:'25',operating:'3'}],
    obligations:[{date:next,amount:'100',label:'Controlled extra obligation'}],
    costs:[{kind:'product',item:context.product.id,unit:context.product.unit,value:'12.123456789012',basis:'actual',effective:firstDay,source:'Controlled source'},
      {kind:'material',item:context.material.id,unit:context.material.unit,value:'0',basis:'estimated',effective:firstDay,source:'Controlled source'}]};
  const writeId=randomUUID();
  const mutation=save(settings,0,writeId);
  assert.deepEqual(await query(`select ${mutation};`),[{revision:1}]);
  assert.deepEqual(await query(`select ${mutation};`),[{revision:1}]);
  await query(reject(`select ${save({...settings,cash:'1'},0,writeId)}`,'40001','finance_request_conflict'));
  await query(reject(`select ${save(settings)}`,'40001','finance_revision'));
  const [saved]=await query(`select ${read};`);
  assert.deepEqual(saved.head.input,settings);assert.deepEqual(saved.active.input,settings);
  assert.equal(saved.head.actor_id,owner);
  checks.push('Optional, exact decimal text, explicit zero and null, actor audit, idempotent save, stale rejection and reload');

  for(const [input,cause] of [
    [{...settings,cash:20},'finance_invalid_amount'],[{...settings,reserve:'0.0000000000001'},'finance_invalid_amount'],
    [{...settings,end:'2026-02-30'},'finance_invalid_date'],
    [{...settings,currency:'USD'},'finance_currency_reset'],
    [{...settings,periods:[settings.periods[1]]},'finance_invalid_period'],
    [{...settings,costs:[...settings.costs,settings.costs[0]]},'finance_duplicate_cost'],
    [{...settings,costs:[{...settings.costs[0],item:randomUUID()}]},'finance_cost_scope'],
    [{...settings,costs:[{...settings.costs[0],unit:'mismatched-unit'}]},'finance_cost_scope'],
    [{...settings,obligations:[...settings.obligations,...settings.obligations]},'finance_invalid_obligation'],
  ]) await query(reject(`select ${save(input,1)}`,'22023',cause));
  const future={...settings,effective:next,end,cadence:'monthly',periods:[{...settings.periods[1],start:next}]};
  assert.deepEqual(await query(`select ${save(future,1)};`),[{revision:2}]);
  const [modified]=await query(`select ${read};`);
  assert.equal(modified.head.revision,2);assert.equal(modified.active.revision,1);
  checks.push('Effective revision, weekly and monthly periods, currency reset, date, item scope, unit and duplicate validation');

  await query(role(viewer));
  const [permitted]=await query(`select ${read};`);
  assert.equal(permitted.canEdit,false);assert.deepEqual(permitted.active.input,settings);
  await query(reject(`select ${save(settings,2)}`,'42501'));
  await query(reject(`select public.aps_finance_read('${context.other}')`,'42501'));
  await query(reject('select input from private.aps_finance_revisions','42501'));
  const [granted]=await query(`select jsonb_build_array(
    exists(select from public.cost_estimates where factory_id='${factory}' and raw_material=123456.77),
    exists(select from public.goods_receipts where factory_id='${factory}' and unit_cost=123456.79));`);
  assert.deepEqual(granted,[true,true]);

  await query(role(worker));
  await query(reject(`select ${read}`,'42501'));
  await query(reject(`select ${save(settings,2)}`,'42501'));
  const [counts]=await query(`select jsonb_build_array(
    (select count(*) from public.cost_estimates where factory_id='${factory}'),
    (select count(*) from public.goods_receipts where factory_id='${factory}'));`);
  assert.deepEqual(counts,[0,0]);
  await query('reset role;set local role anon;');
  await query(reject(`select ${read}`,'42501'));
  await query(reject(`select ${save(settings,2)}`,'42501'));
  await query('reset role;');
  assert.ok(!exportDatasets.some(entry=>['cost_estimates','goods_receipts','aps_finance_revisions'].includes(entry.table)));
  const valuation=estimateNativeInventory(factory,saved);
  assert.ok(['authorized-estimate','unknown'].includes(valuation.classification));
  assert.ok(valuation.missing.includes('unreconciled-custody'));
  checks.push('Populated protected RPCs, legacy RLS, anonymous and cross-factory denial, permission package view, export schema isolation');
  await query('rollback;');
  return {installed:true,canEdit:saved.canEdit,today:saved.today,head:saved.head,active:saved.active,
    items:saved.items.slice(0,10),valuation};
});

await connect(async query=>{
  await query('begin read only;'+guard);
  const [rolledBack]=await query(`select jsonb_build_object('ledgerAbsent',to_regclass('private.aps_finance_revisions') is null,
    'actionsAbsent',not exists(select from public.permissions where module='finance'),
    'rpcAbsent',to_regprocedure('public.aps_finance_read(uuid)') is null);`);
  assert.deepEqual(rolledBack,{ledgerAbsent:true,actionsAbsent:true,rpcAbsent:true});
  await query('rollback;');
});
writeFileSync(out+'/controlled-browser-fixture.json',JSON.stringify(fixture,null,2));
console.log(JSON.stringify({checks,rollback:true},null,2));
