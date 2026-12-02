begin;

-- Restart contexts have a different identity from directed changeovers.
-- Both queues use the same worker loop, statistical engine and lease protocol.
create table private.aps_restart_learning_jobs (
  factory_id uuid not null,
  line_id uuid not null,
  scope_key text not null,
  stop_band text not null,
  metric text not null check(metric in ('elapsed_to_stability','line_blocked','scrap')),
  generation bigint not null default 1,
  completed bigint not null default 0,
  request_id uuid not null default gen_random_uuid(),
  ready_at timestamptz not null default statement_timestamp(),
  lease uuid,
  leased_generation bigint,
  lease_until timestamptz,
  attempts integer not null default 0,
  result jsonb,
  processed_at timestamptz,
  primary key(factory_id,line_id,scope_key,stop_band,metric),
  foreign key(factory_id,line_id) references public.production_lines(factory_id,id),
  check(generation>0 and completed between 0 and generation),
  check(num_nonnulls(lease,leased_generation,lease_until) in(0,3))
);
create index aps_restart_learning_jobs_ready on private.aps_restart_learning_jobs(ready_at,factory_id,line_id,scope_key,stop_band,metric)
  where completed<generation;
create unique index aps_restart_learning_jobs_lease on private.aps_restart_learning_jobs(lease) where lease is not null;
create index aps_restart_learning_review_postings on private.aps_restart_learning_reviews using gin(posting_ids) where metric='scrap';
create index aps_restart_review_run on private.aps_restart_attempt_revisions(factory_id,run_id,attempt_id);
alter table private.aps_restart_learning_jobs enable row level security;
revoke all on private.aps_restart_learning_jobs from public,anon,authenticated,service_role;

create function private.aps_restart_learning_enqueue(f uuid,l uuid,s text,b text,m text) returns void
language sql set search_path='' as $$
  insert into private.aps_restart_learning_jobs as j(factory_id,line_id,scope_key,stop_band,metric)
    values(f,l,s,b,m)
  on conflict(factory_id,line_id,scope_key,stop_band,metric) do update
    set generation=j.generation+1,request_id=gen_random_uuid(),ready_at=statement_timestamp(),attempts=0
$$;

create function private.aps_restart_learning_changed() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  f uuid:=new.factory_id;
  source jsonb:=to_jsonb(new);
  changed_attempt uuid;
  changed_entry uuid;
  changed_stop uuid;
  changed_run uuid;
  changed_scope text;
  changed_line uuid;
  target record;
begin
  case tg_table_name
    when 'aps_restart_learning_reviews' then changed_attempt:=new.attempt_id;
    when 'aps_restart_attempt_revisions' then changed_attempt:=new.attempt_id;
    when 'aps_restart_stability_reviews' then changed_attempt:=new.attempt_id;
    when 'aps_restart_stability_criteria' then changed_scope:=new.scope_key; changed_line:=new.line_id;
    when 'aps_restart_context_rules' then changed_scope:=new.scope_key; changed_line:=new.line_id;
    when 'aps_changeover_settings' then null;
    when 'aps_changeover_configuration_attestations' then changed_run:=new.run_id;
    when 'production_execution_runs' then changed_run:=new.id;
    when 'downtime_events' then changed_stop:=new.id;
    when 'downtime_classification_corrections' then changed_stop:=new.event_id;
    when 'aps_scrap_portion_reviews' then changed_entry:=new.entry_id;
    when 'production_entries' then changed_entry:=new.id;
    when 'production_entry_corrections' then changed_entry:=new.entry_id;
    when 'aps_changeover_observation' then
      if source->>'metric' is distinct from 'scrap' then return new; end if;
      select entry_id into changed_entry from private.aps_changeover_scrap_bindings b
        where (b.factory_id,b.occurrence_id)=(f,(source->>'occurrence_id')::uuid);
    else return new;
  end case;
  if changed_entry is null and changed_stop is null and changed_attempt is null and changed_run is null and changed_scope is null
    and tg_table_name<>'aps_changeover_settings' then return new; end if;

  -- Revalidate already tracked scopes as well as newly reviewed evidence. A
  -- correction can make the latest review ineligible or move it out of scope.
  for target in
    select distinct j.line_id,j.scope_key,j.stop_band,j.metric
      from private.aps_restart_learning_jobs j
      where j.factory_id=f and (
        tg_table_name='aps_changeover_settings'
        or (j.scope_key,j.line_id)=(changed_scope,changed_line)
        or exists(select from private.aps_restart_learning_reviews r
          join private.aps_restart_attempt_revisions a
          on (a.factory_id,a.attempt_id,a.revision)=(r.factory_id,r.attempt_id,r.attempt_revision)
          where (r.factory_id,a.line_id,r.scope_key,coalesce(r.projection->>'stopBand',''),r.metric)
            =(f,j.line_id,j.scope_key,j.stop_band,j.metric)
          and (r.attempt_id=changed_attempt or a.stop_id=changed_stop or a.run_id=changed_run
            or (r.metric='scrap' and r.posting_ids @> array[changed_entry]))))
    union
    select a.line_id,r.scope_key,coalesce(r.projection->>'stopBand',''),r.metric
      from private.aps_restart_learning_reviews r
      join private.aps_restart_attempt_revisions a
      on (a.factory_id,a.attempt_id,a.revision)=(r.factory_id,r.attempt_id,r.attempt_revision)
      where tg_table_name='aps_restart_learning_reviews'
        and (r.factory_id,r.request_id)=(f,(source->>'request_id')::uuid)
        and r.projection->>'site_evidence'='operational' and r.projection->>'descriptiveEligible'='true'
    order by 1,2,3,4
  loop
    perform private.aps_restart_learning_enqueue(f,target.line_id,target.scope_key,target.stop_band,target.metric);
  end loop;
  return new;
end
$$;

create trigger aps_restart_enqueue_review after insert on private.aps_restart_learning_reviews for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_attempt after insert on private.aps_restart_attempt_revisions for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_stability after insert on private.aps_restart_stability_reviews for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_criterion after insert on private.aps_restart_stability_criteria for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_rule after insert on private.aps_restart_context_rules for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_settings after insert on private.aps_changeover_settings for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_setup after insert on private.aps_changeover_configuration_attestations for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_run after update of ended_at on private.production_execution_runs
  for each row when (old.ended_at is distinct from new.ended_at) execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_downtime after update of approved_at,started_at,ended_at,stop_nature,planned_activity on public.downtime_events
  for each row when ((old.approved_at,old.started_at,old.ended_at,old.stop_nature,old.planned_activity)
    is distinct from (new.approved_at,new.started_at,new.ended_at,new.stop_nature,new.planned_activity)) execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_downtime_correction after insert on public.downtime_classification_corrections for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_portion after insert on private.aps_scrap_portion_reviews for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_physical_scrap after update of effective_scrap_kg,effective_startup_kg on public.production_entries
  for each row when ((old.effective_scrap_kg,old.effective_startup_kg) is distinct from (new.effective_scrap_kg,new.effective_startup_kg))
  execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_scrap_correction after insert on public.production_entry_corrections for each row execute function private.aps_restart_learning_changed();
create trigger aps_restart_enqueue_changeover_portion after insert on private.aps_changeover_observation for each row execute function private.aps_restart_learning_changed();

-- A restart review may have been legitimately saved before this migration.
insert into private.aps_restart_learning_jobs(factory_id,line_id,scope_key,stop_band,metric)
select distinct r.factory_id,a.line_id,r.scope_key,coalesce(r.projection->>'stopBand',''),r.metric
from private.aps_restart_learning_reviews r join private.aps_restart_attempt_revisions a
  on (a.factory_id,a.attempt_id,a.revision)=(r.factory_id,r.attempt_id,r.attempt_revision)
where r.projection->>'site_evidence'='operational' and r.projection->>'descriptiveEligible'='true'
  and not exists(select from private.aps_restart_learning_reviews newer
    where (newer.factory_id,newer.attempt_id,newer.metric)=(r.factory_id,r.attempt_id,r.metric) and newer.revision>r.revision);

create function public.aps_restart_claim_learning_jobs(p_limit integer default 4) returns jsonb
language sql volatile security definer set search_path='' as $$
  with candidates as (
    select factory_id,line_id,scope_key,stop_band,metric from private.aps_restart_learning_jobs
    where completed<generation and ready_at<=statement_timestamp() and (lease_until is null or lease_until<=statement_timestamp())
    order by ready_at,factory_id,line_id,scope_key,stop_band,metric
    limit greatest(1,least(coalesce(p_limit,4),20)) for update skip locked
  ), claimed as (
    update private.aps_restart_learning_jobs j set lease=gen_random_uuid(),leased_generation=j.generation,
      lease_until=statement_timestamp()+interval '2 minutes',attempts=least(j.attempts,1000)+1
    from candidates c where (j.factory_id,j.line_id,j.scope_key,j.stop_band,j.metric)
      =(c.factory_id,c.line_id,c.scope_key,c.stop_band,c.metric)
    returning j.lease,j.request_id,j.factory_id,j.line_id,j.scope_key,j.stop_band,j.metric
  ) select coalesce(jsonb_agg(to_jsonb(claimed)),'[]'::jsonb) from claimed
$$;

create function public.aps_restart_read_learning_job(p_lease uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  job private.aps_restart_learning_jobs%rowtype;
  config private.aps_changeover_settings%rowtype;
  previous text:=current_setting('request.jwt.claim.sub',true);
  evidence jsonb;
  cohort_complete boolean;
begin
  select * into job from private.aps_restart_learning_jobs where lease=p_lease and lease_until>statement_timestamp();
  if not found or job.leased_generation<>job.generation then return jsonb_build_object('state','superseded'); end if;
  select * into config from private.aps_changeover_settings where factory_id=job.factory_id order by revision desc limit 1;
  if config.line_id is distinct from job.line_id or not exists(select from public.production_lines l
    where (l.factory_id,l.id)=(job.factory_id,job.line_id) and not l.archived) then
    return jsonb_build_object('state','contextChanged');
  end if;
  perform set_config('request.jwt.claim.sub',config.actor_id::text,true);
  if not (private.has_permission(job.factory_id,'orders','view') and private.has_permission(job.factory_id,'lean','view')
    and private.has_permission(job.factory_id,'downtime','view')
    and (job.metric<>'scrap' or private.has_permission(job.factory_id,'quality','view'))) then
    perform set_config('request.jwt.claim.sub',coalesce(previous,''),true);
    return jsonb_build_object('state','permissionChanged');
  end if;
  with latest as materialized (
    select r.attempt_id from private.aps_restart_learning_reviews r join private.aps_restart_attempt_revisions a
      on (a.factory_id,a.attempt_id,a.revision)=(r.factory_id,r.attempt_id,r.attempt_revision)
    where (r.factory_id,a.line_id,r.scope_key,r.metric)=(job.factory_id,job.line_id,job.scope_key,job.metric)
      and coalesce(r.projection->>'stopBand','')=job.stop_band
      and r.projection->>'site_evidence'='operational'
      and not exists(select from private.aps_restart_learning_reviews newer
        where (newer.factory_id,newer.attempt_id,newer.metric)=(r.factory_id,r.attempt_id,r.metric) and newer.revision>r.revision)
    order by r.attempt_id limit 501
  ), projection as materialized (
    select public.aps_restart_learning_evidence_read(job.factory_id,attempt_id,job.metric) row
    from latest where (select count(*) from latest)<=500
  ), independent as (
    select row,count(*) filter(where row->>'eligible'='true') over(partition by row->>'group') eligible_in_group
    from projection
  )
  select coalesce((select jsonb_agg(case when eligible_in_group>1 then row||jsonb_build_object('eligible',false,
    'state','nonIndependentEvidence') else row end order by row->>'observed_at',row->>'id') from independent),'[]'::jsonb),
    (select count(*) from latest)<=500 into evidence,cohort_complete;
  perform set_config('request.jwt.claim.sub',coalesce(previous,''),true);
  return jsonb_build_object('state','ready','live',jsonb_build_object('complete',cohort_complete,'observations',evidence));
end
$$;

create function public.aps_restart_finish_learning_job(p_lease uuid,p_result jsonb,p_retry boolean) returns text
language plpgsql volatile security definer set search_path='' as $$
declare job private.aps_restart_learning_jobs%rowtype;
begin
  if p_retry is null or jsonb_typeof(p_result) is distinct from 'object' then
    raise exception 'aps_restart_learning_result_invalid' using errcode='22023';
  end if;
  select * into job from private.aps_restart_learning_jobs where lease=p_lease and lease_until>clock_timestamp() for update;
  if not found then return 'expired'; end if;
  update private.aps_restart_learning_jobs j set lease=null,leased_generation=null,lease_until=null,
    completed=case when not p_retry and job.generation=job.leased_generation then job.generation else job.completed end,
    result=case when job.generation=job.leased_generation then p_result else j.result end,
    processed_at=case when job.generation=job.leased_generation then clock_timestamp() else j.processed_at end,
    ready_at=case when p_retry and job.generation=job.leased_generation
      then clock_timestamp()+make_interval(secs=>least(600,5*(2 ^ least(job.attempts,7))::integer)) else j.ready_at end
    where (j.factory_id,j.line_id,j.scope_key,j.stop_band,j.metric)=(job.factory_id,job.line_id,job.scope_key,job.stop_band,job.metric);
  return case when job.generation<>job.leased_generation then 'superseded' when p_retry then 'retry' else 'complete' end;
end
$$;

revoke all on function private.aps_restart_learning_enqueue(uuid,uuid,text,text,text),private.aps_restart_learning_changed(),
  public.aps_restart_claim_learning_jobs(integer),public.aps_restart_read_learning_job(uuid),public.aps_restart_finish_learning_job(uuid,jsonb,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_claim_learning_jobs(integer),public.aps_restart_read_learning_job(uuid),
  public.aps_restart_finish_learning_job(uuid,jsonb,boolean) to service_role;

commit;
