begin;

-- A benchmark can be approved for comparison without making it a Planning standard.
create table private.aps_restart_comparison_baseline (
  factory_id uuid not null, line_id uuid not null, scope_key text not null, stop_band text not null, metric text not null,
  revision bigint not null, source_attempt uuid not null, source_revision bigint not null,
  evidence jsonb not null, approval_reference text not null, actor_id uuid not null references auth.users(id),
  effective_at timestamptz not null,
  primary key(factory_id,line_id,scope_key,stop_band,metric,revision),
  foreign key(factory_id,source_attempt,metric,source_revision)
    references private.aps_restart_learning_reviews(factory_id,attempt_id,metric,revision)
);
create table private.aps_restart_activation (
  factory_id uuid not null, line_id uuid not null, metric text not null, revision bigint not null,
  enabled boolean not null, mode text not null check(mode in ('manual','assisted','automatic')),
  automatic_opt_in boolean not null, policy_version bigint,
  actor_id uuid not null references auth.users(id), reason text not null, effective_at timestamptz not null,
  primary key(factory_id,line_id,metric,revision),
  foreign key(factory_id,line_id,metric,policy_version) references private.aps_restart_qualification_policy(factory_id,line_id,metric,version),
  check(automatic_opt_in=(enabled and mode='automatic')),
  check((mode='automatic')=(policy_version is not null))
);
create table private.aps_restart_estimate (
  factory_id uuid not null, protocol_id uuid not null, estimate numeric not null check(estimate>=0 and estimate<'Infinity'::numeric),
  evaluation jsonb not null, actor_id uuid not null references auth.users(id), published_at timestamptz not null,
  primary key(factory_id,protocol_id),
  foreign key(factory_id,protocol_id) references private.aps_restart_qualification_snapshot(factory_id,protocol_id)
);
create table private.aps_restart_estimate_decision (
  factory_id uuid not null, line_id uuid not null, scope_key text not null, stop_band text not null, metric text not null,
  revision bigint not null, estimate_id uuid, action text not null check(action in ('adopt','rollback','suspend','invalidate')),
  activation_revision bigint, actor_id uuid not null references auth.users(id), reason text not null, effective_at timestamptz not null,
  primary key(factory_id,line_id,scope_key,stop_band,metric,revision),
  foreign key(factory_id,estimate_id) references private.aps_restart_estimate(factory_id,protocol_id)
);
create index aps_restart_estimate_invalidation on private.aps_restart_estimate_decision(factory_id,estimate_id) where action='invalidate';
alter table private.aps_restart_comparison_baseline enable row level security;
alter table private.aps_restart_activation enable row level security;
alter table private.aps_restart_estimate enable row level security;
alter table private.aps_restart_estimate_decision enable row level security;
revoke all on private.aps_restart_comparison_baseline,private.aps_restart_activation,private.aps_restart_estimate,
  private.aps_restart_estimate_decision from public,anon,authenticated,service_role;

-- Match Phase 1C's lock order with operational corrections and factory governance.
create function private.aps_restart_lifecycle_lock(f uuid) returns void language plpgsql set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(f::text,0));
  perform pg_advisory_xact_lock(hashtextextended(f::text||':structure',0));
  perform 1 from public.factories where id=f for update;
end
$$;

-- Shared request ledger used by the Phase 1C lifecycle as well.
create function private.aps_restart_lifecycle_replay(f uuid,req uuid,intent jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare previous private.aps_changeover_lifecycle_requests%rowtype;
begin
  if req is null then raise exception 'aps_restart_request_required' using errcode='22023'; end if;
  select * into previous from private.aps_changeover_lifecycle_requests where (factory_id,request_id)=(f,req);
  if not found then return null; end if;
  if (previous.actor_id,previous.intent) is distinct from (auth.uid(),intent) then
    raise exception 'aps_restart_lifecycle_replay' using errcode='40001';
  end if;
  return previous.outcome;
end
$$;

create function public.aps_restart_comparison_baseline_save(f uuid,attempt uuid,m text,expected bigint,req uuid,approval_ref text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  intent jsonb:=jsonb_build_array('restartBenchmark',attempt,m,expected,trim(approval_ref));
  answer jsonb;
  sample jsonb;
  l uuid;
  s text;
  b text;
  head bigint;
begin
  perform private.aps_restart_qual_authorize(f,m,true);
  perform private.aps_restart_lifecycle_lock(f);
  perform private.aps_restart_qual_authorize(f,m,true);
  answer:=private.aps_restart_lifecycle_replay(f,req,intent);
  if answer is not null then return answer; end if;
  if expected is null or expected<0 or expected=9223372036854775807 or length(trim(coalesce(approval_ref,''))) not between 3 and 500 then
    raise exception 'aps_restart_benchmark_input' using errcode='22023';
  end if;
  sample:=public.aps_restart_learning_evidence_read(f,attempt,m);
  if sample->>'eligible' is distinct from 'true' or sample->>'site_evidence' is distinct from 'operational' then
    raise exception 'aps_restart_benchmark_requires_verified_evidence' using errcode='22023';
  end if;
  s:=sample->>'scope';
  b:=coalesce(sample#>>'{recordedEvidence,stopBand}','');
  select line_id into l from private.aps_restart_attempt_revisions where (factory_id,attempt_id,revision)
    =(f,attempt,(sample#>>'{recordedEvidence,attemptRevision}')::bigint);
  select coalesce(max(revision),0) into head from private.aps_restart_comparison_baseline
    where (factory_id,line_id,scope_key,stop_band,metric)=(f,l,s,b,m);
  if head<>expected then raise exception 'aps_restart_benchmark_stale' using errcode='40001'; end if;
  insert into private.aps_restart_comparison_baseline values(f,l,s,b,m,head+1,attempt,(sample->>'revision')::bigint,
    sample,trim(approval_ref),auth.uid(),clock_timestamp());
  perform private.aps_restart_learning_enqueue(f,l,s,b,m);
  answer:=jsonb_build_object('revision',(head+1)::text,'value',sample->>'value','use','comparisonOnly');
  insert into private.aps_changeover_lifecycle_requests(factory_id,request_id,actor_id,intent,outcome)
    values(f,req,auth.uid(),intent,answer);
  return answer;
end
$$;

create function public.aps_restart_estimate_decide(f uuid,p_scope uuid,expected bigint,req uuid,
  action text,target uuid,note text) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  p private.aps_restart_qualification_protocol%rowtype;
  candidate private.aps_restart_qualification_protocol%rowtype;
  a private.aps_restart_activation%rowtype;
  head bigint;
  intent jsonb:=jsonb_build_array('restartDecision',p_scope,expected,action,target,trim(note));
  answer jsonb;
begin
  perform private.aps_restart_qual_authorize(f,null,true);
  select * into p from private.aps_restart_qualification_protocol where (factory_id,id)=(f,p_scope);
  if not found then raise exception 'aps_restart_protocol_missing' using errcode='P0002'; end if;
  perform private.aps_restart_qual_authorize(f,p.metric,true);
  perform private.aps_restart_lifecycle_lock(f);
  perform private.aps_restart_qual_authorize(f,p.metric,true);
  answer:=private.aps_restart_lifecycle_replay(f,req,intent);
  if answer is not null then return answer; end if;
  if expected is null or expected<0 or expected=9223372036854775807
    or action is null or action not in ('adopt','reassess','invalidate','rollback')
    or (action in ('adopt','invalidate') and target is null) or (action='reassess' and target is not null)
    or length(trim(coalesce(note,''))) not between 3 and 2000 then
    raise exception 'aps_restart_decision_input' using errcode='22023';
  end if;
  select coalesce(max(d.revision),0) into head from private.aps_restart_estimate_decision d
    where (d.factory_id,d.line_id,d.scope_key,d.stop_band,d.metric)=(f,p.line_id,p.scope_key,p.stop_band,p.metric);
  if head<>expected then raise exception 'aps_restart_decision_stale' using errcode='40001'; end if;
  select * into a from private.aps_restart_activation
    where (factory_id,line_id,metric)=(f,p.line_id,p.metric) order by revision desc limit 1;
  if target is not null then
    select x.* into candidate from private.aps_restart_qualification_protocol x
      join private.aps_restart_estimate e on (e.factory_id,e.protocol_id)=(x.factory_id,x.id)
      where (x.factory_id,x.id,x.line_id,x.scope_key,x.stop_band,x.metric)=(f,target,p.line_id,p.scope_key,p.stop_band,p.metric);
    if not found then raise exception 'aps_restart_estimate_missing' using errcode='P0002'; end if;
  end if;
  if action in ('adopt','rollback') and target is not null then
    if a.enabled is distinct from true or a.mode='manual'
      or private.aps_restart_manual_baseline(f,candidate.run_id,p.metric,candidate.stop_seconds,p.stop_band) is not null then
      raise exception 'aps_restart_adoption_protected' using errcode='22023';
    end if;
    if (a.mode='automatic' and a.policy_version is distinct from candidate.policy_version)
      or private.aps_restart_estimate_status(f,target) is distinct from 'current' then
      raise exception 'aps_restart_adoption_stale_evidence' using errcode='40001';
    end if;
    if action='rollback' and not exists(select from private.aps_restart_estimate_decision d
      where (d.factory_id,d.estimate_id)=(f,target) and d.action in ('adopt','rollback')) then
      raise exception 'aps_restart_rollback_history_required' using errcode='22023';
    end if;
  end if;
  insert into private.aps_restart_estimate_decision values(f,p.line_id,p.scope_key,p.stop_band,p.metric,head+1,target,
    case when action='reassess' then 'suspend' else action end,a.revision,auth.uid(),trim(note),clock_timestamp());
  answer:=jsonb_build_object('revision',(head+1)::text,'action',action,'estimate',target);
  insert into private.aps_changeover_lifecycle_requests(factory_id,request_id,actor_id,intent,outcome)
    values(f,req,auth.uid(),intent,answer);
  return answer;
end
$$;

alter function private.aps_restart_qual_baseline(uuid,uuid,text,numeric,text) rename to aps_restart_manual_baseline;
create or replace function private.aps_restart_manual_baseline(f uuid,r uuid,m text,stopped numeric,b text) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  standard jsonb:=public.aps_restart_resolve_context_rule(f,r,'warm',stopped,null,null);
  metric_value text;
begin
  if coalesce(standard->>'stopBand','') is distinct from b then return null; end if;
  if standard->>'state'='approved' or (standard->>'state'='reassessment' and standard->>'rule' is not null
    and m in ('line_blocked','scrap')) then
    metric_value:=standard->>case m when 'elapsed_to_stability' then 'elapsedToStabilitySeconds'
      when 'line_blocked' then 'blockedSeconds' else 'scrapKg' end;
    if metric_value is not null then return jsonb_build_object('value',metric_value,'rule',standard->>'rule',
      'revision',standard->>'revision','effectiveAt',standard->>'effectiveAt'); end if;
  elsif standard->>'state'='warmDefaults' then
    standard:=standard->case m when 'elapsed_to_stability' then 'elapsed' when 'line_blocked' then 'blocked' else 'scrap' end;
    if standard->>'state'='approved' and standard->>'value' is not null then return jsonb_build_object(
      'value',standard->>'value','revision',standard->>'revision','effectiveAt',standard->>'effectiveAt'); end if;
  end if;
  return null;
end
$$;
create function private.aps_restart_qual_baseline(f uuid,r uuid,m text,stopped numeric,b text) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  baseline jsonb:=private.aps_restart_manual_baseline(f,r,m,stopped,b);
  scope jsonb;
  saved private.aps_restart_comparison_baseline%rowtype;
  resolution jsonb;
begin
  if baseline is not null then return baseline; end if;
  scope:=private.aps_restart_stability_scope(f,r);
  resolution:=public.aps_restart_resolve_context_rule(f,r,'warm',stopped,null,null);
  if resolution->>'state' not in ('warmDefaults','approved') or coalesce(resolution->>'stopBand','') is distinct from b
    or scope is null then return null; end if;
  select * into saved from private.aps_restart_comparison_baseline
    where (factory_id,line_id,scope_key,stop_band,metric)=(f,(scope->>'line')::uuid,scope->>'scopeKey',b,m)
    order by revision desc limit 1;
  if not found or saved.evidence is distinct from public.aps_restart_learning_evidence_read(f,saved.source_attempt,m) then
    return null;
  end if;
  return jsonb_build_object('value',saved.evidence->>'value','benchmarkRevision',saved.revision::text,
    'sourceAttempt',saved.source_attempt,'sourceRevision',saved.source_revision::text,'approvalReference',saved.approval_reference,
    'effectiveAt',saved.effective_at);
end
$$;

create function public.aps_restart_activation_save(f uuid,l uuid,m text,expected bigint,req uuid,
  enabled boolean,mode text,auto_opt_in boolean,policy bigint,note text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  intent jsonb:=jsonb_build_array('restartActivation',l,m,expected,enabled,mode,auto_opt_in,policy,trim(note));
  answer jsonb;
  head bigint;
begin
  perform private.aps_restart_qual_authorize(f,m,true);
  perform private.require_permission(f,'factory','edit');
  perform private.aps_restart_lifecycle_lock(f);
  perform private.aps_restart_qual_authorize(f,m,true);
  perform private.require_permission(f,'factory','edit');
  answer:=private.aps_restart_lifecycle_replay(f,req,intent);
  if answer is not null then return answer; end if;
  if m is null or m not in ('elapsed_to_stability','line_blocked','scrap') or expected is null or expected<0 or expected=9223372036854775807
    or enabled is null or mode is null or mode not in ('manual','assisted','automatic') or auto_opt_in is null
    or auto_opt_in<>(enabled and mode='automatic') or (mode='automatic')<>(policy is not null)
    or length(trim(coalesce(note,''))) not between 3 and 2000 then raise exception 'aps_restart_activation_input' using errcode='22023'; end if;
  if l is null or l is distinct from (select line_id from private.aps_changeover_settings where factory_id=f order by revision desc limit 1)
    or not exists(select from public.production_lines where (factory_id,id)=(f,l) and not archived) then
    raise exception 'aps_restart_pilot_required' using errcode='22023';
  end if;
  if mode='automatic' and policy is distinct from (select max(version) from private.aps_restart_qualification_policy
    where (factory_id,line_id,metric)=(f,l,m)) then raise exception 'aps_restart_policy_stale' using errcode='40001'; end if;
  select coalesce(max(revision),0) into head from private.aps_restart_activation where (factory_id,line_id,metric)=(f,l,m);
  if head<>expected then raise exception 'aps_restart_activation_stale' using errcode='40001'; end if;
  insert into private.aps_restart_activation values(f,l,m,head+1,enabled,mode,auto_opt_in,policy,auth.uid(),trim(note),clock_timestamp());
  answer:=jsonb_build_object('revision',(head+1)::text,'enabled',enabled,'mode',mode,'automatic',auto_opt_in);
  insert into private.aps_changeover_lifecycle_requests(factory_id,request_id,actor_id,intent,outcome)
    values(f,req,auth.uid(),intent,answer);
  return answer;
end
$$;

create function private.aps_restart_estimate_status(f uuid,p uuid) returns text
language plpgsql stable set search_path='' as $$
declare state text;
begin
  if exists(select from private.aps_restart_estimate_decision where (factory_id,estimate_id,action)=(f,p,'invalidate')) then
    return 'invalidated';
  end if;
  state:=public.aps_restart_qualification_read(f,p)->>'state';
  return state;
end
$$;

-- Service-only numerical verdict. Recheck the historical package and its
-- current evidence before a single durable append, even when Planning is off.
create function public.aps_restart_estimate_publish(f uuid,p uuid,p_lease uuid,req uuid,evaluation jsonb)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  old_claim text:=current_setting('request.jwt.claim.sub',true);
  protocol private.aps_restart_qualification_protocol%rowtype;
  job private.aps_restart_learning_jobs%rowtype;
  e private.aps_restart_estimate%rowtype;
  a private.aps_restart_activation%rowtype;
  h private.aps_restart_estimate_decision%rowtype;
  decision_revision bigint;
  package jsonb;
  intended jsonb:=jsonb_build_array('restartPublish',p,evaluation);
  answer jsonb;
  refs jsonb;
  value numeric;
  inserted boolean:=false;
  adopted boolean:=false;
begin
  select * into protocol from private.aps_restart_qualification_protocol where (factory_id,id)=(f,p);
  if not found then raise exception 'aps_restart_protocol_missing' using errcode='P0002'; end if;
  perform set_config('request.jwt.claim.sub',protocol.actor_id::text,true);
  perform private.aps_restart_qual_authorize(f,protocol.metric,true);
  perform private.aps_restart_lifecycle_lock(f);
  perform private.aps_restart_qual_authorize(f,protocol.metric,true);
  answer:=private.aps_restart_lifecycle_replay(f,req,intended);
  if answer is not null then
    perform set_config('request.jwt.claim.sub',coalesce(old_claim,''),true);
    return answer;
  end if;
  select * into job from private.aps_restart_learning_jobs where lease=p_lease for update;
  if job.lease is null or job.lease_until<=clock_timestamp() or job.generation<>job.leased_generation or job.request_id is distinct from req
    or (job.factory_id,job.line_id,job.scope_key,job.stop_band,job.metric)
      is distinct from (f,protocol.line_id,protocol.scope_key,protocol.stop_band,protocol.metric)
    or exists(select from private.aps_restart_qualification_protocol newer where
      (newer.factory_id,newer.line_id,newer.scope_key,newer.stop_band,newer.metric)
        =(f,protocol.line_id,protocol.scope_key,protocol.stop_band,protocol.metric) and newer.train_through>protocol.train_through)
    then raise exception 'aps_restart_estimate_stale_job' using errcode='40001'; end if;
  package:=public.aps_restart_qualification_read(f,p);
  if package->>'state' is distinct from 'current' or private.aps_restart_estimate_status(f,p)='invalidated' then
    raise exception 'aps_restart_estimate_stale_evidence' using errcode='40001';
  end if;
  if evaluation->>'state' is distinct from 'qualified' or jsonb_typeof(evaluation->'evidence') is distinct from 'array'
    or jsonb_typeof(evaluation#>'{statistics,mean}') is distinct from 'number' then
    raise exception 'aps_restart_estimate_unqualified' using errcode='22023';
  end if;
  if exists(select from jsonb_array_elements(package#>'{snapshot,observations}') x
    where x->>'eligible' is distinct from 'true' or x->>'current' is distinct from 'true'
      or x->>'site_evidence' is distinct from 'operational') then
    raise exception 'aps_restart_estimate_ineligible_snapshot' using errcode='22023';
  end if;
  select jsonb_agg(jsonb_build_array(x->>'id',x->>'revision') order by x->>'id') into refs
    from jsonb_array_elements(package#>'{snapshot,observations}') x;
  if refs is null or refs is distinct from (select jsonb_agg(jsonb_build_array(x->>'id',x->>'revision') order by x->>'id')
    from jsonb_array_elements(evaluation->'evidence') x) then
    raise exception 'aps_restart_estimate_evidence_mismatch' using errcode='22023';
  end if;
  value:=(evaluation#>>'{statistics,mean}')::numeric;
  select * into e from private.aps_restart_estimate where (factory_id,protocol_id)=(f,p);
  if not found then
    insert into private.aps_restart_estimate values(f,p,value,evaluation,auth.uid(),clock_timestamp()) returning * into e;
    inserted:=true;
  elsif e.evaluation is distinct from evaluation then
    raise exception 'aps_restart_estimate_conflicting_verdict' using errcode='40001';
  end if;
  select * into a from private.aps_restart_activation where (factory_id,line_id,metric)=(f,protocol.line_id,protocol.metric)
    order by revision desc limit 1;
  select * into h from private.aps_restart_estimate_decision
    where (factory_id,line_id,scope_key,stop_band,metric)=(f,protocol.line_id,protocol.scope_key,protocol.stop_band,protocol.metric)
    and action<>'invalidate' order by revision desc limit 1;
  if inserted and a.enabled and a.mode='automatic' and a.automatic_opt_in and a.policy_version=protocol.policy_version
    and (h.action is null or h.action='adopt' or h.effective_at<a.effective_at)
    and private.aps_restart_manual_baseline(f,protocol.run_id,protocol.metric,protocol.stop_seconds,protocol.stop_band) is null then
    select coalesce(max(d.revision),0)+1 into decision_revision from private.aps_restart_estimate_decision d
      where (d.factory_id,d.line_id,d.scope_key,d.stop_band,d.metric)
        =(f,protocol.line_id,protocol.scope_key,protocol.stop_band,protocol.metric);
    insert into private.aps_restart_estimate_decision values(f,protocol.line_id,protocol.scope_key,protocol.stop_band,protocol.metric,
      decision_revision,p,'adopt',a.revision,auth.uid(),'Automatic policy opted in',clock_timestamp());
    adopted:=true;
  end if;
  answer:=jsonb_build_object('estimate',p,'value',value::text,'published',inserted,'adopted',adopted);
  insert into private.aps_changeover_lifecycle_requests(factory_id,request_id,actor_id,intent,outcome)
    values(f,req,auth.uid(),intended,answer);
  perform set_config('request.jwt.claim.sub',coalesce(old_claim,''),true);
  return answer;
end
$$;

-- This is an evidence-context reader. Planning must establish independently
-- whether the verified physical context applies to the proposed operation.
create function public.aps_restart_resolved_advice(f uuid,p_attempt uuid,basic_seconds numeric)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  source private.aps_restart_attempt_revisions%rowtype;
  a private.aps_restart_activation%rowtype;
  h private.aps_restart_estimate_decision%rowtype;
  e private.aps_restart_estimate%rowtype;
  protocol private.aps_restart_qualification_protocol%rowtype;
  scope jsonb;
  sample jsonb;
  context jsonb;
  metric_name text;
  stopped numeric;
  band text;
  basis jsonb;
  chosen_manual jsonb:='{}';
  chosen_learned jsonb:='{}';
  coverage jsonb:='{}';
  reason text;
  eligible boolean:=false;
begin
  perform private.aps_restart_qual_authorize(f,null,false);
  select * into source from private.aps_restart_attempt_revisions where (factory_id,attempt_id)=(f,p_attempt)
    order by revision desc limit 1;
  scope:=private.aps_restart_stability_scope(f,source.run_id);
  if scope is null or source.line_id is distinct from (select line_id from private.aps_changeover_settings
    where factory_id=f order by revision desc limit 1) then
    return private.aps_restart_advice_pair(false,null,null,null,basic_seconds)||jsonb_build_object('reason','verifiedContextRequired');
  end if;
  foreach metric_name in array array['elapsed_to_stability','line_blocked','scrap'] loop
    if metric_name='scrap' and not private.has_permission(f,'quality','view') then continue; end if;
    sample:=public.aps_restart_learning_evidence_read(f,p_attempt,metric_name);
    if sample->>'eligible'='true' and sample->>'scope'=scope->>'scopeKey' then
      stopped:=(sample#>>'{recordedEvidence,stopDurationSeconds}')::numeric;
      band:=coalesce(sample#>>'{recordedEvidence,stopBand}','');
      exit;
    end if;
  end loop;
  if stopped is null then
    return private.aps_restart_advice_pair(false,null,null,null,basic_seconds)||jsonb_build_object('reason','verifiedWarmContextRequired');
  end if;
  context:=jsonb_build_object('scope',scope->>'scopeKey','thermal','warm','stopBand',band);
  foreach metric_name in array array['elapsed_to_stability','line_blocked','scrap'] loop
    if metric_name='scrap' and not private.has_permission(f,'quality','view') then continue; end if;
    select * into a from private.aps_restart_activation where (factory_id,line_id,metric)=(f,source.line_id,metric_name)
      order by revision desc limit 1;
    reason:='disabled';
    if a.enabled then
      eligible:=true;
      basis:=private.aps_restart_manual_baseline(f,source.run_id,metric_name,stopped,band);
      if basis is not null then
        reason:='engineeringStandard';
        chosen_manual:=chosen_manual||jsonb_build_object(metric_name,basis||jsonb_build_object(
          'state','approved','source','engineering','context',context));
      elsif private.aps_restart_qual_baseline(f,source.run_id,metric_name,stopped,band) is null then
        reason:='comparableBaselineRequired';
      elsif a.mode='manual' then reason:='manualStandardRequired';
      else
        select * into h from private.aps_restart_estimate_decision d
          where (d.factory_id,d.line_id,d.scope_key,d.stop_band,d.metric)=(f,source.line_id,scope->>'scopeKey',band,metric_name)
            and d.action<>'invalidate' order by revision desc limit 1;
        select * into protocol from private.aps_restart_qualification_protocol where (factory_id,id)=(f,h.estimate_id);
        reason:=case when h.action='suspend' then 'reassessment'
          when h.estimate_id is null or h.activation_revision is distinct from a.revision then 'currentAdoptionRequired'
          when a.mode='automatic' and a.policy_version is distinct from protocol.policy_version then 'policySuperseded'
          else private.aps_restart_estimate_status(f,h.estimate_id) end;
        if reason='current' then
          select * into e from private.aps_restart_estimate where (factory_id,protocol_id)=(f,h.estimate_id);
          chosen_learned:=chosen_learned||jsonb_build_object(metric_name,jsonb_build_object('state','active','evidence','current',
            'value',e.estimate::text,'estimate',e.protocol_id,'source','learned','context',context));
        end if;
      end if;
    end if;
    coverage:=coverage||jsonb_build_object(metric_name,reason);
  end loop;
  return private.aps_restart_advice_pair(eligible,context,chosen_manual,chosen_learned,basic_seconds)
    ||jsonb_build_object('coverage',coverage,'scope',context);
end
$$;

revoke all on function private.aps_restart_lifecycle_lock(uuid),private.aps_restart_lifecycle_replay(uuid,uuid,jsonb),
  private.aps_restart_qual_baseline(uuid,uuid,text,numeric,text),private.aps_restart_estimate_status(uuid,uuid),
  public.aps_restart_comparison_baseline_save(uuid,uuid,text,bigint,uuid,text),
  public.aps_restart_activation_save(uuid,uuid,text,bigint,uuid,boolean,text,boolean,bigint,text),
  public.aps_restart_estimate_publish(uuid,uuid,uuid,uuid,jsonb),
  public.aps_restart_estimate_decide(uuid,uuid,bigint,uuid,text,uuid,text),
  public.aps_restart_resolved_advice(uuid,uuid,numeric) from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_estimate_publish(uuid,uuid,uuid,uuid,jsonb) to service_role;
grant execute on function public.aps_restart_comparison_baseline_save(uuid,uuid,text,bigint,uuid,text),
  public.aps_restart_activation_save(uuid,uuid,text,bigint,uuid,boolean,text,boolean,bigint,text),
  public.aps_restart_estimate_decide(uuid,uuid,bigint,uuid,text,uuid,text),
  public.aps_restart_resolved_advice(uuid,uuid,numeric) to authenticated;

commit;
