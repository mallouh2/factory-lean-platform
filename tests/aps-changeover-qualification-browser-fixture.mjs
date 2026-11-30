// Browser sessions need committed data to perform real reads. This fixture owns
// only temporary, clearly synthetic analytical rows. It never enables a pilot
// or writes production, Quality, inventory, downtime or observation records.
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {databaseGuard,quote,verifyDatabase} from './production-recording-full-app/local-policy.mjs';

export async function withQualificationBrowserFixture(config,line,check) {
  assert.equal(config.marker,'FACTORY_LEAN_DISPOSABLE_LOOPBACK_ONLY');
  assert.equal(config.databaseHost,'127.0.0.1');
  assert.equal(config.databasePort,29719);
  assert.equal(config.database,'factory_lean_quality_local');
  assert.equal(path.resolve(config.root).toLowerCase(),path.resolve('D:/FactoryLean/Preview/review-20261108').toLowerCase());
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^PG/i.test(key)));
  const guard=databaseGuard(config);
  const sql=(query,readOnly=false)=>{
    const p=spawnSync(path.join(config.bin,'psql.exe'),['-X','-qAt','-w','-h','127.0.0.1','-p','29719','-U','quality_fixture',
      '-d','factory_lean_quality_local','-v','ON_ERROR_STOP=1'],{encoding:'utf8',windowsHide:true,env,
      input:`begin${readOnly?' read only':''};${guard}set local lock_timeout='4s';set local statement_timeout='10s';${query}commit;`});
    assert.equal(p.status,0,p.stderr||p.error?.message);
    return p.stdout.trim();
  };
  const identity=JSON.parse(sql(`select json_build_object('host',inet_server_addr(),'port',inet_server_port(),
    'database',current_database(),'data',current_setting('data_directory'),'cluster',(pg_control_system()).system_identifier::text);`,true));
  verifyDatabase(config,identity);
  assert.equal(identity.cluster,'7705305281178211340');
  const {factory,owner}=config.context;
  const f=quote(factory),actor=quote(owner),context=randomUUID(),standard=randomUUID(),freeze=randomUUID(),seal=randomUUID();
  const site=quote('CONTROLLED BROWSER TEST '+context);
  const exact='0.125000000000000000000001';
  const version=sql(`select 1 from public.factories where id=${f} and is_demo for update;
    do $$begin if not exists(select from public.factories where id=${f} and is_demo)
      or exists(select from private.aps_changeover_settings where factory_id=${f})
      or exists(select from private.aps_changeover_policy where factory_id=${f})
      or exists(select from private.aps_changeover_estimate where factory_id=${f})
      then raise exception 'Fixture requires the unconfigured local demo factory';end if;end$$;
    insert into private.aps_changeover_context(factory_id,id,line_id,predecessor,successor,equipment_revision,epoch)
      values(${f},${quote(context)},${quote(line)},'{"fixture":"A"}','{"fixture":"B"}',${site},${site});
    insert into private.aps_changeover_rule(factory_id,line_id,id,revision,metric,scope,coverage,value,effective_at,approved_by)
      values(${f},${quote(line)},${quote(standard)},1,'scrap',jsonb_build_object('context.id',jsonb_build_array(${quote(context)})),
        array['Controlled browser sample'],${exact},now(),${actor});
    insert into private.aps_changeover_policy(factory_id,version,metric,epoch,train_through,validate_through,confidence,
      min_training,min_holdout,absolute_error,maximum_mae,maximum_baseline_deterioration,approved_by)
      values(${f},1,'scrap',${site},now()-interval '2 days',now()-interval '1 day',0.9,2,1,1,1,1,${actor});
    insert into private.aps_changeover_qualification_protocol(factory_id,context_id,metric,revision,policy_version,model_version,
      train_through,validate_through,review_days,baseline,baseline_reference,groups,reason,frozen_at,actor_id,request_id,intent)
      values(${f},${quote(context)},'scrap',1,1,'FL-MM-APS1C-05@0.1',now()-interval '2 days',now()-interval '1 day',90,
        ${exact},${site},'[]',${site},now()-interval '3 days',${actor},${quote(freeze)},'{}');
    insert into private.aps_changeover_qualification_snapshot(factory_id,context_id,metric,revision,observations,review,sealed_at,actor_id,request_id)
      values(${f},${quote(context)},'scrap',1,jsonb_build_array(jsonb_build_object('id',${quote(randomUUID())},'value',${quote(exact)},
        'eligible',false,'site_evidence','demonstration','source_kind','measured','exclusion','nonoperational')),
        jsonb_build_object('reason',${site}),now(),${actor},${quote(seal)});
    select version from private.aps_changeover_policy where (factory_id,metric,epoch)=(${f},'scrap',${site});`).split(/\r?\n/).at(-1);
  try {
    await check({context,exact,version});
  } finally {
    const removed=sql(`select 1 from public.factories where id=${f} for update;
      with removed as (delete from private.aps_changeover_qualification_snapshot where (factory_id,context_id,request_id)=(${f},${quote(context)},${quote(seal)}) returning 1) select count(*) from removed;
      with removed as (delete from private.aps_changeover_qualification_protocol where (factory_id,context_id,request_id)=(${f},${quote(context)},${quote(freeze)}) returning 1) select count(*) from removed;
      with removed as (delete from private.aps_changeover_rule where (factory_id,id)=(${f},${quote(standard)}) returning 1) select count(*) from removed;
      with removed as (delete from private.aps_changeover_policy where (factory_id,metric,epoch)=(${f},'scrap',${site}) returning 1) select count(*) from removed;
      with removed as (delete from private.aps_changeover_context where (factory_id,id,epoch)=(${f},${quote(context)},${site}) returning 1) select count(*) from removed;`);
    assert.deepEqual(removed.split(/\r?\n/),['1','1','1','1','1','1']);
  }
}
