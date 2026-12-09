# Installs the candidate only inside a rollback transaction.
$ErrorActionPreference='Stop'
$preview='D:/FactoryLean/Preview/review-20261108'
$migration='supabase/migrations/20261209064917_aps_phase_3b3b_prospective_reliability.sql'
$ddl=(Get-Content -Raw -LiteralPath $migration) -replace '(?mi)^commit;\s*$',''
$guard=@'
do $guard$ begin
 if inet_server_addr()<>inet '127.0.0.1' or inet_server_port()<>29719 or current_database()<>'factory_lean_quality_local'
 or (pg_control_system()).system_identifier::text<>'7705305281178211340'
 or (select last_value from private.production_order_number_seq)<>1645
 or to_regclass('private.aps_forecast_reliability_plans') is not null
 then raise exception 'Wrong canonical rollback target';end if;
end $guard$;
'@
$test=@'
do $test$
declare f uuid:=gen_random_uuid(); g uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); q uuid:=gen_random_uuid();
  id text:=repeat('a',64); other_id text:=repeat('b',64); day date:=date_trunc('week',clock_timestamp() at time zone 'UTC')::date+7;
  body jsonb; scope jsonb; horizon jsonb; windows jsonb; job jsonb; response jsonb;
  first_lease uuid; lease_id uuid; retained_lease uuid; digest text; other_digest text; stale_result text;
begin
 insert into public.factories(id,name,is_demo,timezone) values (f,'Rollback reliability test',true,'UTC'),(g,'Rollback isolation test',true,'UTC');
 insert into public.products(id,factory_id,name,code,unit,stage,stock_unit,product_kind) values
 (p,f,'Rollback pipe','TEST-PIPE','meter','finished','meter','FINISHED_PRODUCT'),
 (q,g,'Rollback pipe','TEST-PIPE','meter','finished','meter','FINISHED_PRODUCT');
 digest:=private.aps_forecast_reliability_lineage(f,p,'native',null);
 other_digest:=private.aps_forecast_reliability_lineage(g,q,'native',null);
 scope:=jsonb_build_object('factory',f,'product',p,'target','gross-bookings','zone','UTC','unit','meter','source','native');
 horizon:='{"weeks":1}';
 windows:=jsonb_build_array(jsonb_build_object('origin',day,'start',day+7,'end',day+14,'phase','holdout',
  'originAt',day::timestamp at time zone 'UTC','startsAt',(day+7)::timestamp at time zone 'UTC',
  'outcomeAt',(day+14)::timestamp at time zone 'UTC'));
 body:=jsonb_build_object('planId',id,'version','lead-time-reliability-v1','modelVersion','aps3b-expected-demand-v1',
  'study','prospective','state','frozen','leadWeeks',1,'reconciliationWeeks',0,'frozenAt',clock_timestamp(),
  'scope',scope,'horizon',horizon,'lineage',digest,'calibration','[]'::jsonb,'chosen','{"model":"mean"}'::jsonb,'windows',windows);
 begin
   perform private.aps_forecast_reliability_freeze(body||jsonb_build_object('scope',scope||jsonb_build_object('product',q)));
   raise exception 'Cross-factory product accepted';
 exception when invalid_parameter_value then null;
 end;
 if private.aps_forecast_reliability_freeze(body)<>'frozen' or
    private.aps_forecast_reliability_freeze(body)<>'replayed' then raise exception 'Immutable freeze failed';end if;
 begin
   perform private.aps_forecast_reliability_freeze(body||'{"chosen":{"model":"zero"}}');
   raise exception 'Altered plan accepted';
 exception when invalid_parameter_value then null;
 end;
 if private.aps_forecast_reliability_freeze(body||jsonb_build_object('planId',other_id,'lineage',other_digest,
   'scope',scope||jsonb_build_object('factory',g,'product',q)))<>'frozen'
 then raise exception 'Second factory freeze failed';end if;
 if private.aps_forecast_reliability_claim() is not null then raise exception 'Future origin claimed early';end if;
 -- Move the isolated fixture clock relative to the queue. No source demand
 -- history, recorded outcomes or dates in the canonical factory are written.
 update private.aps_forecast_reliability_windows set next_at=statement_timestamp()-interval '10 seconds',
   origin_at=statement_timestamp()-interval '10 seconds' where plan_id=id;
 job:=private.aps_forecast_reliability_claim();first_lease:=(job->>'lease')::uuid;
 if first_lease is null or job->'plan'->>'planId'<>id or private.aps_forecast_reliability_claim() is not null
 then raise exception 'Scoped lease or double claim failed';end if;
 if private.aps_forecast_reliability_finish(first_lease,null)<>'retry' or private.aps_forecast_reliability_claim() is not null
 then raise exception 'Retry delay failed';end if;
 update private.aps_forecast_reliability_windows set next_at=statement_timestamp()-interval '1 second' where plan_id=id;
 job:=private.aps_forecast_reliability_claim();lease_id:=(job->>'lease')::uuid;
 update private.aps_forecast_reliability_windows set lease_until=statement_timestamp()-interval '1 second' where lease=lease_id;
 job:=private.aps_forecast_reliability_claim();retained_lease:=(job->>'lease')::uuid;
 if retained_lease is null or retained_lease in(first_lease,lease_id) or
   private.aps_forecast_reliability_finish(lease_id,null)<>'stale' then raise exception 'Stale lease accepted';end if;
 response:=jsonb_build_object('state','issued','planId',id,'origin',day);
 if private.aps_forecast_reliability_finish(retained_lease,response)<>'issued' or
   private.aps_forecast_reliability_finish(retained_lease,response)<>'replayed' or
   private.aps_forecast_reliability_finish(retained_lease,response||'{"altered":true}')<>'stale' or
   private.aps_forecast_reliability_claim() is not null then raise exception 'Issue, replay or outcome timing failed';end if;
 update private.aps_forecast_reliability_windows set origin_at=statement_timestamp()-interval '30 seconds',
   starts_at=statement_timestamp()-interval '20 seconds',issued_at=statement_timestamp()-interval '25 seconds',
   outcome_at=statement_timestamp()-interval '10 seconds',next_at=statement_timestamp()-interval '10 seconds' where plan_id=id;
 job:=private.aps_forecast_reliability_claim();lease_id:=(job->>'lease')::uuid;
 response:=jsonb_build_object('state','observed','planId',id,'origin',day);
 if private.aps_forecast_reliability_finish(lease_id,response)<>'observed' or
   private.aps_forecast_reliability_finish(lease_id,response)<>'replayed' then raise exception 'Durable outcome replay failed';end if;
 update public.factories fa set timezone='Asia/Qatar' where fa.id=f;
 stale_result:=private.aps_forecast_reliability_finish(lease_id,response);
 if stale_result<>'stale' then raise exception 'Source change accepted: %',stale_result;end if;
 if not exists(select from private.aps_forecast_reliability_plans where plan_id=id and invalidation_reason='sourceChanged')
 then raise exception 'Source invalidation marker missing';end if;
 if not exists(select from private.aps_forecast_reliability_plans where plan_id=other_id and invalidated_at is null)
 then raise exception 'Invalidation crossed factory scope';end if;
 if not exists(select from private.aps_forecast_reliability_windows where plan_id=id and observation=response)
 then raise exception 'Invalidation erased the observation';end if;
 raise notice 'Prospective rollback: freeze, duplicate/altered plan, future exclusion, scope, retry, expiry, issue and observation replay, and source invalidation';
end $test$;
set local role authenticated;
do $test$ begin
 begin
  perform private.aps_forecast_reliability_claim();
  raise exception 'Authenticated direct claim unexpectedly allowed';
 exception when insufficient_privilege then null;
 end;
end $test$;
reset role;
rollback;
'@
$ddl=$ddl -replace '(?mi)^begin;',("begin;`nset local statement_timeout='20s';set local lock_timeout='4s';`n"+$guard)
($ddl+"`n"+$test) | & "$preview/pgsql/bin/psql.exe" -X -w -qAt -h 127.0.0.1 -p 29719 -U quality_fixture -d factory_lean_quality_local -v ON_ERROR_STOP=1
exit $LASTEXITCODE
