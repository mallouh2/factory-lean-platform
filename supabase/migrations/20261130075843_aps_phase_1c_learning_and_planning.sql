begin;

create table private.aps_changeover_jobs (
  factory_id uuid not null,
  context_id uuid not null,
  metric text not null check(metric in ('time','scrap')),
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
  primary key(factory_id,context_id,metric),
  foreign key(factory_id,context_id) references private.aps_changeover_context(factory_id,id),
  check(generation>0 and completed between 0 and generation),
  check(num_nonnulls(lease,leased_generation,lease_until) in(0,3))
);
create index aps_changeover_jobs_ready on private.aps_changeover_jobs(ready_at,factory_id,context_id,metric)
  where completed<generation;
create unique index aps_changeover_jobs_lease on private.aps_changeover_jobs(lease) where lease is not null;
alter table private.aps_changeover_jobs enable row level security;
revoke all on private.aps_changeover_jobs from public,anon,authenticated,service_role;

create function private.aps_changeover_enqueue(f uuid,c uuid,m text) returns void
language sql set search_path='' as $$
  insert into private.aps_changeover_jobs as j(factory_id,context_id,metric) values(f,c,m)
  on conflict(factory_id,context_id,metric) do update set generation=j.generation+1,
    request_id=gen_random_uuid(),ready_at=statement_timestamp(),attempts=0
$$;

create function private.aps_changeover_queue_event() returns trigger
language plpgsql security definer set search_path='' as $$
declare f uuid:=new.factory_id; affected record; target uuid;
begin
  if tg_table_name='aps_changeover_observation' then
    -- A correction revision must still wake the worker after its eligibility drops.
    if new.evidence->>'site_evidence'='operational' and (new.eligible or exists(
        select from private.aps_changeover_jobs j where (j.factory_id,j.context_id,j.metric)=(f,new.context_id,new.metric))) then
      perform private.aps_changeover_enqueue(f,new.context_id,new.metric);
      if new.metric='time' and exists(select from private.aps_changeover_scrap_bindings b
          where (b.factory_id,b.occurrence_id)=(f,new.occurrence_id)) then
        perform private.aps_changeover_enqueue(f,new.context_id,'scrap');
      end if;
    end if;
  elsif tg_table_name='aps_changeover_qualification_snapshot' then
    if exists(select from jsonb_array_elements(new.observations) x where x->>'site_evidence'='operational') then
      perform private.aps_changeover_enqueue(f,new.context_id,new.metric);
    end if;
  elsif tg_table_name in ('aps_changeover_policy','aps_changeover_settings','aps_changeover_rule') then
    -- Fan out only over observed work, never over a generated transition matrix.
    for affected in select j.context_id,j.metric from private.aps_changeover_jobs j
      where j.factory_id=f and (tg_table_name='aps_changeover_settings'
          or j.metric=(to_jsonb(new)->>'metric'))
        and (tg_table_name<>'aps_changeover_rule' or not ((to_jsonb(new)->'scope') ? 'context.id')
          or (to_jsonb(new)#>'{scope,context.id}') @> jsonb_build_array(j.context_id))
      order by j.context_id,j.metric loop
      perform private.aps_changeover_enqueue(f,affected.context_id,affected.metric);
    end loop;
  elsif tg_table_name in ('production_entries','production_entry_corrections') then
    target:=case when tg_table_name='production_entries' then new.id else (to_jsonb(new)->>'entry_id')::uuid end;
    for affected in select distinct b.context_id from private.aps_changeover_scrap_bindings s
      join private.aps_changeover_time_bindings b using(factory_id,occurrence_id)
      join private.aps_changeover_jobs j on (j.factory_id,j.context_id,j.metric)=(b.factory_id,b.context_id,'scrap')
      where (s.factory_id,s.entry_id)=(f,target) order by b.context_id loop
      perform private.aps_changeover_enqueue(f,affected.context_id,'scrap');
    end loop;
  else
    target:=case when tg_table_name='downtime_events' then new.id else (to_jsonb(new)->>'event_id')::uuid end;
    for affected in select distinct j.context_id,j.metric from private.aps_changeover_time_sources s
      join private.aps_changeover_time_bindings b using(factory_id,occurrence_id)
      join private.aps_changeover_jobs j on (j.factory_id,j.context_id)=(b.factory_id,b.context_id)
      where (s.factory_id,s.event_id)=(f,target) and (tg_table_name<>'production_loss_actuals' or j.metric='scrap')
      order by j.context_id,j.metric loop
      perform private.aps_changeover_enqueue(f,affected.context_id,affected.metric);
    end loop;
  end if;
  return new;
end
$$;

create trigger aps_queue_observation after insert on private.aps_changeover_observation
  for each row execute function private.aps_changeover_queue_event();
create trigger aps_queue_snapshot after insert on private.aps_changeover_qualification_snapshot
  for each row execute function private.aps_changeover_queue_event();
create trigger aps_queue_policy after insert on private.aps_changeover_policy
  for each row execute function private.aps_changeover_queue_event();
create trigger aps_queue_settings after insert on private.aps_changeover_settings
  for each row execute function private.aps_changeover_queue_event();
create trigger aps_queue_standard after insert on private.aps_changeover_rule
  for each row execute function private.aps_changeover_queue_event();
create trigger aps_queue_entry after update of effective_scrap_kg,effective_startup_kg on public.production_entries
  for each row when ((old.effective_scrap_kg,old.effective_startup_kg) is distinct from (new.effective_scrap_kg,new.effective_startup_kg))
  execute function private.aps_changeover_queue_event();
create trigger aps_queue_correction after insert on public.production_entry_corrections
  for each row execute function private.aps_changeover_queue_event();
create trigger aps_queue_stop_correction after insert on public.downtime_classification_corrections
  for each row execute function private.aps_changeover_queue_event();
create trigger aps_queue_stop after update of started_at,ended_at,approved_at,stop_nature,planned_activity on public.downtime_events
  for each row when ((old.started_at,old.ended_at,old.approved_at,old.stop_nature,old.planned_activity)
    is distinct from (new.started_at,new.ended_at,new.approved_at,new.stop_nature,new.planned_activity))
  execute function private.aps_changeover_queue_event();
create trigger aps_queue_restart after insert or update on public.production_loss_actuals
  for each row execute function private.aps_changeover_queue_event();

create function public.aps_changeover_claim_jobs(p_limit integer default 4) returns jsonb
language sql volatile security definer set search_path='' as $$
  with candidates as (
    select factory_id,context_id,metric from private.aps_changeover_jobs
    where completed<generation and ready_at<=statement_timestamp()
      and (lease_until is null or lease_until<=statement_timestamp())
    order by ready_at,factory_id,context_id,metric limit greatest(1,least(coalesce(p_limit,4),20)) for update skip locked
  ), claimed as (
    update private.aps_changeover_jobs j set lease=gen_random_uuid(),leased_generation=j.generation,
      lease_until=statement_timestamp()+interval '2 minutes',attempts=least(j.attempts,1000)+1
    from candidates c where (j.factory_id,j.context_id,j.metric)=(c.factory_id,c.context_id,c.metric)
    returning j.lease,j.request_id,j.factory_id,j.context_id,j.metric
  ) select coalesce(jsonb_agg(to_jsonb(claimed)),'[]'::jsonb) from claimed
$$;

create function public.aps_changeover_read_job(p_lease uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  job private.aps_changeover_jobs%rowtype;
  config private.aps_changeover_settings%rowtype;
  snapshot private.aps_changeover_qualification_snapshot%rowtype;
  actor uuid;
  previous text:=current_setting('request.jwt.claim.sub',true);
  reads jsonb;
  qualification jsonb;
begin
  select * into job from private.aps_changeover_jobs where lease=p_lease and lease_until>statement_timestamp();
  if not found or job.leased_generation<>job.generation then return jsonb_build_object('state','superseded'); end if;
  select * into config from private.aps_changeover_settings where factory_id=job.factory_id order by revision desc limit 1;
  if not exists(select from private.aps_changeover_context c join public.production_lines l
      on (l.factory_id,l.id)=(c.factory_id,c.line_id) where (c.factory_id,c.id,c.line_id)=(job.factory_id,job.context_id,config.line_id) and not l.archived) then
    return jsonb_build_object('state','contextChanged');
  end if;
  select s.* into snapshot from private.aps_changeover_qualification_snapshot s
    join private.aps_changeover_qualification_protocol p using(factory_id,context_id,metric,revision)
    where (s.factory_id,s.context_id,s.metric)=(job.factory_id,job.context_id,job.metric)
      and p.policy_version=(select max(version) from private.aps_changeover_policy where (factory_id,metric)=(job.factory_id,job.metric))
    order by s.revision desc limit 1;
  actor:=coalesce(snapshot.actor_id,config.actor_id);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  if not (private.has_permission(job.factory_id,'factory','view') and private.has_permission(job.factory_id,'lean','view')
      and private.has_permission(job.factory_id,'downtime','view')) then
    perform set_config('request.jwt.claim.sub',coalesce(previous,''),true);
    return jsonb_build_object('state','permissionChanged');
  end if;
  reads:=public.aps_changeover_learning_read(job.factory_id,job.context_id);
  if snapshot.revision is not null and private.has_permission(job.factory_id,'lean_standards','edit') then
    qualification:=public.aps_changeover_qualification_read(job.factory_id,job.context_id,job.metric,snapshot.revision);
  end if;
  perform set_config('request.jwt.claim.sub',coalesce(previous,''),true);
  return jsonb_build_object('state','ready','actor',actor,'live',reads,'qualification',qualification);
end
$$;

create function public.aps_changeover_finish_job(p_lease uuid,p_result jsonb,p_retry boolean) returns text
language plpgsql volatile security definer set search_path='' as $$
declare job private.aps_changeover_jobs%rowtype;
begin
  if p_retry is null or jsonb_typeof(p_result) is distinct from 'object' then
    raise exception 'aps_changeover_job_result_invalid' using errcode='22023';
  end if;
  select * into job from private.aps_changeover_jobs where lease=p_lease and lease_until>clock_timestamp() for update;
  if not found then return 'expired'; end if;
  update private.aps_changeover_jobs set lease=null,leased_generation=null,lease_until=null,
    completed=case when not p_retry and job.generation=job.leased_generation then job.generation else job.completed end,
    result=case when job.generation=job.leased_generation then p_result else job.result end,
    processed_at=case when job.generation=job.leased_generation then clock_timestamp() else job.processed_at end,
    ready_at=case when p_retry and job.generation=job.leased_generation
      then clock_timestamp()+make_interval(secs=>least(600,5*(2 ^ least(job.attempts,7))::integer)) else ready_at end
    where (factory_id,context_id,metric)=(job.factory_id,job.context_id,job.metric);
  return case when job.generation<>job.leased_generation then 'superseded' when p_retry then 'retry' else 'complete' end;
end
$$;

revoke all on function private.aps_changeover_enqueue(uuid,uuid,text),private.aps_changeover_queue_event(),
  public.aps_changeover_claim_jobs(integer),public.aps_changeover_read_job(uuid),
  public.aps_changeover_finish_job(uuid,jsonb,boolean) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_claim_jobs(integer),public.aps_changeover_read_job(uuid),
  public.aps_changeover_finish_job(uuid,jsonb,boolean) to service_role;

-- One-time catch-up for operational evidence retained by earlier Phase 1C slices.
insert into private.aps_changeover_jobs(factory_id,context_id,metric)
select c.factory_id,c.id,m.metric from private.aps_changeover_context c cross join(values('time'),('scrap')) m(metric)
where exists(select from private.aps_changeover_observation o where (o.factory_id,o.context_id,o.metric)=(c.factory_id,c.id,m.metric)
  and o.eligible and o.evidence->>'site_evidence'='operational');

create table private.aps_changeover_configuration_attestations (
  factory_id uuid not null,
  item_id uuid not null,
  revision bigint not null check(revision>0),
  plan_revision integer not null,
  run_id uuid references private.production_execution_runs(id),
  line_id uuid not null,
  recipe_id uuid not null,
  equipment_revision text not null,
  epoch text not null,
  fingerprint text not null,
  request_id uuid not null,
  actor_id uuid not null references auth.users(id),
  reason text not null,
  marked_at timestamptz not null default clock_timestamp(),
  primary key(factory_id,item_id,revision),unique(factory_id,request_id),
  foreign key(factory_id,item_id) references public.production_orders(factory_id,id),
  foreign key(factory_id,line_id) references public.production_lines(factory_id,id),
  foreign key(factory_id,recipe_id) references public.bom_versions(factory_id,id)
);
create index aps_changeover_attested_configuration on private.aps_changeover_configuration_attestations(factory_id,item_id,run_id,revision desc);
create index aps_changeover_execution_line_history on private.production_execution_runs(factory_id,line_id,ended_at desc) where ended_at is not null;
create index aps_changeover_execution_line_open on private.production_execution_runs(factory_id,line_id) where ended_at is null;
create index aps_changeover_planned_line_history on public.production_orders(factory_id,line_id,expected_finish desc)
  where start_time is not null and expected_finish is not null;
create index aps_changeover_directed_planning_context on private.aps_changeover_context(factory_id,line_id,equipment_revision,epoch);
alter table private.aps_changeover_configuration_attestations enable row level security;
revoke all on private.aps_changeover_configuration_attestations from public,anon,authenticated,service_role;

create function private.aps_changeover_configuration_fingerprint(f uuid,i uuid,l uuid,b uuid) returns text
language sql stable set search_path='' as $$
  select encode(sha256(convert_to(jsonb_build_array(o.product_id,o.unit,p.diameter,p.length,p.color,p.piece_length_m,
    p.formula_product_id,v.id,v.version,v.output_unit,v.batch_quantity,
    (select jsonb_agg(jsonb_build_array(i.material_id,i.quantity,i.unit,i.waste_allowance) order by i.id)
      from public.bom_items i where (i.factory_id,i.bom_id)=(f,b)),
    (select jsonb_agg(jsonb_build_array(r.position,r.kind,r.line_id,r.work_center_id,r.output_product_id) order by r.position)
      from public.production_routing_steps r where (r.factory_id,r.product_id)=(f,o.product_id)),
    (select jsonb_agg(jsonb_build_array(w.id,w.category_id,w.position,w.parent_id,w.dependency_mode,w.impact_scope,
        c.rate,c.rate_unit) order by w.id)
      from public.work_centers w left join public.work_center_capabilities c on (c.factory_id,c.work_center_id,c.product_id)=(f,w.id,o.product_id)
      where (w.factory_id,w.line_id)=(f,l) and not w.archived)
  )::text,'UTF8')),'hex')
  from public.production_orders o join public.products p on (p.factory_id,p.id)=(f,o.product_id)
  join public.bom_versions v on (v.factory_id,v.id,v.product_id)=(f,b,o.product_id)
  join public.production_lines ln on (ln.factory_id,ln.id)=(f,l) and not ln.archived
  where (o.factory_id,o.id)=(f,i)
    and exists(select from public.work_center_capabilities c join public.work_centers w
      on (w.factory_id,w.id)=(c.factory_id,c.work_center_id) where (c.factory_id,c.product_id,w.line_id,c.rate_unit)=(f,o.product_id,l,o.unit) and not w.archived)
    and not exists(select from private.aps_combined_order_drafts d where (d.factory_id,d.parent_order_id)=(f,i) and d.recipe_id<>b)
$$;

-- Engineering attests the recipe/tooling for the approved revision or exact actual
-- run. This supplies missing evidence without a Planning user choosing a transition.
create function public.aps_changeover_attest_configuration(p_factory uuid,p_item uuid,p_line uuid,p_run uuid,
  p_plan integer,p_expected bigint,p_recipe uuid,p_equipment text,p_epoch text,p_reason text,p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  old private.aps_changeover_configuration_attestations%rowtype;
  approved public.production_plan_revisions%rowtype;
  current_revision bigint;
  shape text;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform pg_advisory_xact_lock(hashtextextended(p_factory::text,0));
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  if p_request is null or p_plan is null or p_expected is null or p_expected<0
      or length(trim(coalesce(p_equipment,''))) not between 1 and 200 or length(trim(coalesce(p_epoch,''))) not between 1 and 200
      or length(trim(coalesce(p_reason,''))) not between 3 and 2000 then
    raise exception 'aps_changeover_configuration_invalid' using errcode='22023';
  end if;
  select * into old from private.aps_changeover_configuration_attestations where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (old.actor_id,old.item_id,old.line_id,old.run_id,old.plan_revision,old.revision,old.recipe_id,old.equipment_revision,old.epoch,old.reason)
       is distinct from (actor,p_item,p_line,p_run,p_plan,p_expected+1,p_recipe,trim(p_equipment),trim(p_epoch),trim(p_reason)) then
      raise exception 'aps_changeover_configuration_replay_conflict' using errcode='40001';
    end if;
    return jsonb_build_object('revision',old.revision::text);
  end if;
  select coalesce(max(revision),0) into current_revision from private.aps_changeover_configuration_attestations
    where (factory_id,item_id)=(p_factory,p_item);
  if current_revision<>p_expected then raise exception 'aps_changeover_configuration_stale' using errcode='40001'; end if;
  if p_run is null then
    select * into approved from public.production_plan_revisions where (factory_id,item_id)=(p_factory,p_item) order by revision_no desc limit 1;
    if (approved.revision_no,approved.after_line_id) is distinct from (p_plan,p_line) or approved.after_start is null
      or not exists(select from public.production_orders o where (o.factory_id,o.id,o.line_id,o.start_time,o.expected_finish)
        =(p_factory,p_item,p_line,approved.after_start,approved.after_finish)) then
      raise exception 'aps_changeover_configuration_stale' using errcode='40001';
    end if;
  elsif p_plan<>0 or not exists(select from private.production_execution_runs r join public.bom_versions b
       on (b.factory_id,b.id)=(r.factory_id,p_recipe) where (r.factory_id,r.id,r.item_id,r.line_id)=(p_factory,p_run,p_item,p_line)
       and r.state<>'ARMED' and b.created_at<=r.started_at and r.started_at<=statement_timestamp()) then
    raise exception 'aps_changeover_configuration_invalid' using errcode='22023';
  end if;
  shape:=private.aps_changeover_configuration_fingerprint(p_factory,p_item,p_line,p_recipe);
  if shape is null then raise exception 'aps_changeover_configuration_invalid' using errcode='22023'; end if;
  insert into private.aps_changeover_configuration_attestations(factory_id,item_id,revision,plan_revision,run_id,line_id,
    recipe_id,equipment_revision,epoch,fingerprint,request_id,actor_id,reason)
  values(p_factory,p_item,current_revision+1,p_plan,p_run,p_line,p_recipe,trim(p_equipment),trim(p_epoch),shape,p_request,actor,trim(p_reason));
  return jsonb_build_object('revision',(current_revision+1)::text);
end
$$;

create function public.aps_changeover_plan_advisory(p_factory uuid,p_item uuid,p_expected integer default null)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  target public.production_orders%rowtype;
  plan public.production_plan_revisions%rowtype;
  peer public.production_orders%rowtype;
  peer_plan public.production_plan_revisions%rowtype;
  actual private.production_execution_runs%rowtype;
  before_config private.aps_changeover_configuration_attestations%rowtype;
  after_config private.aps_changeover_configuration_attestations%rowtype;
  matches uuid[];
  configuration uuid;
  result jsonb;
  metric_name text;
  manual_rules jsonb;
  scope_matches boolean;
  planning_enabled boolean;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'orders','view');
  select * into target from public.production_orders where (factory_id,id)=(p_factory,p_item);
  if not found then raise exception 'aps_changeover_order_missing' using errcode='P0002'; end if;
  select * into plan from public.production_plan_revisions where (factory_id,item_id)=(p_factory,p_item) order by revision_no desc limit 1;
  if p_expected is not null and p_expected is distinct from plan.revision_no then return jsonb_build_object('state','planChanged'); end if;
  if target.status not in ('planned','active') or target.start_time is null
    or (target.line_id,target.start_time,target.expected_finish) is distinct from (plan.after_line_id,plan.after_start,plan.after_finish) then
    return jsonb_build_object('state','planUnverified');
  end if;
  select s.planning_enabled into planning_enabled from private.aps_changeover_settings s where (s.factory_id,s.revision,s.line_id)=(p_factory,
      (select max(revision) from private.aps_changeover_settings where factory_id=p_factory),target.line_id);
  if not found then
    return jsonb_build_object('state','outsidePilot');
  end if;
  if exists(select from private.production_execution_runs r where (r.factory_id,r.item_id,r.line_id)=(p_factory,p_item,target.line_id)
      and r.state='ACTIVE' and r.ended_at is null and r.started_at<=statement_timestamp()) then
    return jsonb_build_object('state','continuous','revision',plan.revision_no);
  end if;
  if exists(select from private.production_execution_runs r where (r.factory_id,r.line_id)=(p_factory,target.line_id) and r.ended_at is null)
    or exists(select from private.production_execution_runs r where (r.factory_id,r.item_id)=(p_factory,p_item) and r.state in ('ACTIVE','INTERRUPTED')) then
    return jsonb_build_object('state','executionUncertain');
  end if;
  if exists(select from public.production_orders o where (o.factory_id,o.line_id)=(p_factory,target.line_id)
    and o.id<>target.id and o.status in ('planned','active') and o.start_time<=target.start_time and o.expected_finish>target.start_time) then
    return jsonb_build_object('state','sequenceAmbiguous');
  end if;
  select * into peer from public.production_orders o where (o.factory_id,o.line_id)=(p_factory,target.line_id)
    and o.id<>target.id and o.status in ('planned','active','completed') and o.start_time<target.start_time and o.expected_finish<=target.start_time
    order by o.expected_finish desc,o.id limit 1;
  if peer.id is not null and exists(select from public.production_orders o where (o.factory_id,o.line_id,o.expected_finish)
    =(p_factory,target.line_id,peer.expected_finish) and o.id<>peer.id and o.id<>target.id and o.status in ('planned','active','completed')) then
    return jsonb_build_object('state','sequenceAmbiguous');
  end if;
  select * into actual from private.production_execution_runs r where (r.factory_id,r.line_id)=(p_factory,target.line_id)
    and r.ended_at<=statement_timestamp() order by r.ended_at desc,r.id limit 1;
  if actual.ended_at>target.start_time or actual.state='INTERRUPTED' and (peer.id is null or actual.ended_at>=peer.expected_finish) then
    return jsonb_build_object('state','executionUncertain');
  end if;
  if actual.id is not null and (peer.id is null or peer.id=actual.item_id or actual.ended_at>=peer.expected_finish) then
    if actual.item_id=target.id then return jsonb_build_object('state','executionUncertain'); end if;
    if exists(select from private.production_execution_runs r where (r.factory_id,r.line_id,r.ended_at)
        =(p_factory,target.line_id,actual.ended_at) and r.id<>actual.id) then return jsonb_build_object('state','sequenceAmbiguous'); end if;
    select * into before_config from private.aps_changeover_configuration_attestations a
      where (a.factory_id,a.item_id,a.run_id,a.line_id)=(p_factory,actual.item_id,actual.id,target.line_id) order by a.revision desc limit 1;
  elsif peer.id is not null and peer.status='planned' and peer.actual_start is null and peer.actual_line_id is null then
    select * into peer_plan from public.production_plan_revisions where (factory_id,item_id)=(p_factory,peer.id) order by revision_no desc limit 1;
    if (peer.line_id,peer.start_time,peer.expected_finish) is distinct from (peer_plan.after_line_id,peer_plan.after_start,peer_plan.after_finish) then
      return jsonb_build_object('state','sequenceAmbiguous');
    end if;
    select * into before_config from private.aps_changeover_configuration_attestations a
      where (a.factory_id,a.item_id,a.plan_revision,a.line_id)=(p_factory,peer.id,peer_plan.revision_no,target.line_id)
        and a.run_id is null order by a.revision desc limit 1;
  else return jsonb_build_object('state','predecessorUnknown'); end if;
  select * into after_config from private.aps_changeover_configuration_attestations a
    where (a.factory_id,a.item_id,a.plan_revision,a.line_id)=(p_factory,target.id,plan.revision_no,target.line_id)
      and a.run_id is null order by a.revision desc limit 1;
  if before_config.revision is null or after_config.revision is null
    or (before_config.epoch,before_config.equipment_revision) is distinct from (after_config.epoch,after_config.equipment_revision)
    or before_config.fingerprint is distinct from private.aps_changeover_configuration_fingerprint(p_factory,before_config.item_id,target.line_id,before_config.recipe_id)
    or after_config.fingerprint is distinct from private.aps_changeover_configuration_fingerprint(p_factory,after_config.item_id,target.line_id,after_config.recipe_id) then
    return jsonb_build_object('state','configurationUnverified');
  end if;
  select array_agg(c.id) into matches from (select id from private.aps_changeover_context c
    where (c.factory_id,c.line_id,c.equipment_revision,c.epoch)=(p_factory,target.line_id,after_config.equipment_revision,after_config.epoch)
      and c.predecessor=jsonb_build_object('product_id',(select product_id from public.production_orders where (factory_id,id)=(p_factory,before_config.item_id)),
        'recipe_revision_id',before_config.recipe_id)
      and c.successor=jsonb_build_object('product_id',target.product_id,'recipe_revision_id',after_config.recipe_id)
    limit 2)c;
  if cardinality(matches) is distinct from 1 then return jsonb_build_object('state','transitionUnknown'); end if;
  configuration:=matches[1];
  result:=public.aps_changeover_estimate_advisory(p_factory,configuration);
  foreach metric_name in array array['time','scrap'] loop
    if planning_enabled and private.aps_changeover_standard_protects(p_factory,configuration,metric_name,target.start_time) then
      -- A full-scope rule is a deliberate engineering declaration. Component
      -- rules do not replace an existing complete static setup allowance.
      select coalesce(jsonb_agg(to_jsonb(r)),'[]'::jsonb) into manual_rules from (
        select distinct on(id) scope,coverage,value,effective_at,until_at,id,revision
        from private.aps_changeover_rule where (factory_id,line_id,metric)=(p_factory,target.line_id,metric_name)
          and effective_at<=target.start_time order by id,revision desc
      ) r where (r.until_at is null or r.until_at>target.start_time)
        and (not(r.scope ? 'context.id') or r.scope->'context.id' @> jsonb_build_array(configuration));
      result:=jsonb_set(result,array[metric_name],jsonb_build_object('state','withheld','reason','engineeringStandard'));
      if jsonb_array_length(manual_rules)=1 and manual_rules#>'{0,coverage}'='["whole_transition"]'::jsonb then
        scope_matches:=manual_rules#>'{0,scope,context.id}'=jsonb_build_array(configuration)
          and manual_rules#>'{0,scope,context.epoch}'=jsonb_build_array(after_config.epoch)
          and manual_rules#>'{0,scope,context.equipment_revision}'=jsonb_build_array(after_config.equipment_revision);
        if scope_matches then result:=jsonb_set(result,array[metric_name],jsonb_build_object('state','active','source','engineering',
          'value',manual_rules#>>'{0,value}','unit',case metric_name when 'time' then 's' else 'kg' end,'id',manual_rules#>>'{0,id}')); end if;
      end if;
    elsif result#>>array[metric_name,'state']='active' then
      result:=jsonb_set(result,array[metric_name,'source'],'"learned"'::jsonb);
    end if;
  end loop;
  return jsonb_build_object('state','resolved','context',configuration,'revision',plan.revision_no,'estimates',result,
    'predecessor',(select code from public.production_orders where (factory_id,id)=(p_factory,before_config.item_id)),
    'successor',target.code,'line',target.line_id,'planned_start',target.start_time);
end
$$;

revoke all on function private.aps_changeover_configuration_fingerprint(uuid,uuid,uuid,uuid),
  public.aps_changeover_attest_configuration(uuid,uuid,uuid,uuid,integer,bigint,uuid,text,text,text,uuid),
  public.aps_changeover_plan_advisory(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_attest_configuration(uuid,uuid,uuid,uuid,integer,bigint,uuid,text,text,text,uuid),
  public.aps_changeover_plan_advisory(uuid,uuid,integer) to authenticated;

commit;
