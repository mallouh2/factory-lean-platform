# Verify the forecast lifecycle in isolated rollback factories.
param([switch]$Installed)
$ErrorActionPreference = 'Stop'
$p='D:/FactoryLean/Preview/review-20261108'
$path='supabase/migrations/20261209060937_aps_phase_3b3_forecast_evaluation.sql'
$ddl=if($Installed){'begin;'}else{(Get-Content -Raw $path) -replace '(?mi)^commit;\s*$',''}
$test=@'

do $test$
declare f uuid:=gen_random_uuid(); f_other uuid:=gen_random_uuid(); target uuid:=gen_random_uuid();
  p_other uuid:=gen_random_uuid(); other_revision bigint; next_revision bigint; job jsonb;
  first_lease uuid; lease_id uuid; payload jsonb; digest text:=repeat('a',64); other uuid;
begin
 if exists(select from private.aps_demand_forecast_evaluations e
   join private.aps_demand_analysis_work w using(factory_id,product_id,revision) where e.completed_at is null)
 then raise exception 'Wait for current worker jobs before installed rollback test';end if;
 insert into public.factories(id,name,is_demo,timezone)
 values(f,'Forecast rollback fixture',true,'Asia/Qatar'),(f_other,'Forecast isolation fixture',true,'Asia/Qatar');
 insert into public.products(id,factory_id,name,code,unit,stage,stock_unit,product_kind) values
 (target,f,'Synthetic evaluation','FORECAST-ROLLBACK','meter','finished','meter','FINISHED_PRODUCT'),
 (p_other,f_other,'Synthetic independent evaluation','FORECAST-ROLLBACK','meter','finished','meter','FINISHED_PRODUCT');
 select revision into next_revision from private.aps_demand_analysis_work where (factory_id,product_id)=(f,target);
 select revision into other_revision from private.aps_demand_analysis_work where (factory_id,product_id)=(f_other,p_other);
 insert into private.aps_demand_analysis_versions(factory_id,product_id,revision,lease,source_digest,captured_at,analysis)
 values(f,target,next_revision,gen_random_uuid(),digest,clock_timestamp(),'{"state":"insufficient","unit":"meter","zone":"Asia/Qatar","coverage":{"verified":0}}');
 update private.aps_demand_forecast_evaluations set ready_at=statement_timestamp()-interval '1 second' where (factory_id,product_id,revision)=(f,target,next_revision);
 job:=private.aps_demand_forecast_claim();
 if (job->>'factory_id')::uuid is distinct from f or (job->>'product_id')::uuid is distinct from target or
    (job->>'revision')::bigint is distinct from next_revision or job->>'source_digest' is distinct from digest then raise exception 'Wrong forecast job';end if;
 first_lease:=(job->>'lease')::uuid;
 if private.aps_demand_forecast_claim() is not null then raise exception 'Same job leased twice';end if;
 if private.aps_demand_forecast_finish(first_lease,null)<>'retry' or private.aps_demand_forecast_claim() is not null then raise exception 'Retry backoff';end if;
 update private.aps_demand_forecast_evaluations set ready_at=statement_timestamp()-interval '1 minute'
 where (factory_id,product_id,revision)=(f,target,next_revision);
 job:=private.aps_demand_forecast_claim();
 lease_id:=(job->>'lease')::uuid;
 if lease_id is null or lease_id=first_lease then raise exception 'No fresh retry lease';end if;
 update private.aps_demand_forecast_evaluations set lease_until=statement_timestamp()-interval '1 second' where lease=lease_id;
 job:=private.aps_demand_forecast_claim();
 other:=(job->>'lease')::uuid;
 if other is null or other=lease_id or private.aps_demand_forecast_finish(lease_id,null)<>'stale' then raise exception 'Abandoned lease not rejected';end if;
 payload:=jsonb_build_object('version','matched-rolling-origin-v1','qualified',false,'operational',false,'sourceRevision',next_revision::text,'sourceDigest',digest);
 begin
  perform private.aps_demand_forecast_finish(other,payload||'{"sourceDigest":"wrong"}');
  raise exception 'Bad source accepted';
 exception when invalid_parameter_value then null;
 end;
 begin
  perform private.aps_demand_forecast_finish(other,payload||'{"operational":true}');
  raise exception 'Operational result unexpectedly accepted';
 exception when check_violation then null;
 end;
 if private.aps_demand_forecast_finish(other,payload)<>'stored' or private.aps_demand_forecast_finish(other,payload)<>'replayed' then raise exception 'Result replay mismatch';end if;
 update public.factories set timezone='UTC' where id=f;
 if (select revision from private.aps_demand_analysis_work where (factory_id,product_id)=(f,target))<=next_revision
 or (select revision from private.aps_demand_analysis_work where (factory_id,product_id)=(f_other,p_other))<>other_revision
 then raise exception 'Source invalidation failed or crossed factory scope';end if;
 if private.aps_demand_forecast_finish(other,payload)<>'stale' or private.aps_demand_forecast_claim() is not null then raise exception 'Superseded result eligible';end if;
 raise notice 'Forecast queue verified: scoped claim, no double claim, retry backoff, expired lease reclaim, digest binding, idempotent replay, stale revision';
end $test$;
set local role authenticated;
do $test$ begin
 begin
  perform private.aps_demand_forecast_claim();
  raise exception 'Authenticated direct claim unexpectedly allowed';
 exception when insufficient_privilege then null;
 end;
end $test$;
reset role;
rollback;

'@
$guard=@'
do $guard$ begin
 if current_database()<>'factory_lean_quality_local' or (pg_control_system()).system_identifier::text<>'7705305281178211340'
 or (select last_value from private.production_order_number_seq)<>1645 then raise exception 'Local DB guard failed';end if;
end $guard$;
'@
$ddl=$ddl -replace '(?mi)^begin;',("begin;`nset local lock_timeout='5s';set local statement_timeout='30s';`n"+$guard)
($ddl+"`n"+$test) | & "$p/pgsql/bin/psql.exe" -X -w -qAt -h 127.0.0.1 -p 29719 -U quality_fixture -d factory_lean_quality_local -v ON_ERROR_STOP=1
exit $LASTEXITCODE
