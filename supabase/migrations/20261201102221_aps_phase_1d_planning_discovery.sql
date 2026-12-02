begin;

-- Readiness uses the same live validity checks as estimate adoption. It never
-- writes an activation setting or uses a planned gap as process evidence.
create function private.aps_restart_plan_readiness(p_factory uuid,p_attempt uuid)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
declare
  r private.aps_restart_attempt_revisions%rowtype;
  sample jsonb;
  context jsonb;
  metric_name text;
  policy_version bigint;
  protocol_id uuid;
  stopped numeric;
  band text;
  outcome jsonb:='{}';
  reason text;
begin
  select * into r from private.aps_restart_attempt_revisions where (factory_id,attempt_id)=(p_factory,p_attempt)
    order by revision desc limit 1;
  context:=private.aps_restart_stability_scope(p_factory,r.run_id);
  foreach metric_name in array array['elapsed_to_stability','line_blocked','scrap'] loop
    if metric_name='scrap' and not private.has_permission(p_factory,'quality','view') then continue; end if;
    sample:=public.aps_restart_learning_evidence_read(p_factory,p_attempt,metric_name);
    stopped:=(sample#>>'{recordedEvidence,stopDurationSeconds}')::numeric;
    band:=coalesce(sample#>>'{recordedEvidence,stopBand}','');
    select max(version) into policy_version from private.aps_restart_qualification_policy
      where (factory_id,line_id,metric)=(p_factory,r.line_id,metric_name);
    if context is null or sample->>'eligible' is distinct from 'true' or sample->>'site_evidence' is distinct from 'operational'
      or sample->>'scope' is distinct from context->>'scopeKey' then reason:='verifiedEvidenceRequired';
    elsif policy_version is null then reason:='approvedPolicyRequired';
    elsif private.aps_restart_qual_baseline(p_factory,r.run_id,metric_name,stopped,band) is null then reason:='comparableBaselineRequired';
    elsif private.aps_restart_manual_baseline(p_factory,r.run_id,metric_name,stopped,band) is not null then reason:='engineeringStandard';
    else
      select p.id into protocol_id from private.aps_restart_qualification_protocol p
        join private.aps_restart_estimate e on (e.factory_id,e.protocol_id)=(p.factory_id,p.id)
        where (p.factory_id,p.line_id,p.scope_key,p.stop_band,p.metric,p.policy_version)
          =(p_factory,r.line_id,context->>'scopeKey',band,metric_name,policy_version)
        order by p.train_through desc,p.id limit 1;
      reason:=case when protocol_id is null then 'qualifiedEstimateRequired'
        when private.aps_restart_estimate_status(p_factory,protocol_id)='current' then 'readyForEngineeringReview'
        else 'reassessmentRequired' end;
    end if;
    outcome:=outcome||jsonb_build_object(metric_name,reason);
  end loop;
  return outcome;
end
$$;

create function public.aps_restart_plan_advisory(p_factory uuid,p_item uuid,p_expected integer default null,
  p_proposed_line uuid default null,p_proposed_start timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  job public.production_orders%rowtype;
  plan public.production_plan_revisions%rowtype;
  previous_order public.production_orders%rowtype;
  current_run private.production_execution_runs%rowtype;
  line uuid;
  start_at timestamptz;
  basics numeric;
  projected boolean;
  response jsonb;
  verified_stop uuid;
  verified_startup uuid;
  recent_stop boolean;
  maintenance boolean;
  active_count integer;
  attempt_view jsonb;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'orders','view');
  if (p_proposed_line is null)<>(p_proposed_start is null) or (p_proposed_start is not null and not isfinite(p_proposed_start))
    or p_expected<0 then raise exception 'aps_restart_plan_input' using errcode='22023'; end if;
  select * into job from public.production_orders where (factory_id,id)=(p_factory,p_item);
  if not found then raise exception 'aps_restart_order_missing' using errcode='P0002'; end if;
  select * into plan from public.production_plan_revisions where (factory_id,item_id)=(p_factory,p_item)
    order by revision_no desc limit 1;
  if p_expected is not null and p_expected is distinct from coalesce(plan.revision_no,0) then
    return jsonb_build_object('state','planChanged','capacitySource','basic'); end if;
  if p_proposed_line is null and (job.line_id,job.start_time,job.expected_finish) is distinct from
    (plan.after_line_id,plan.after_start,plan.after_finish) then
    return jsonb_build_object('state','planChanged','capacitySource','basic'); end if;
  line:=coalesce(p_proposed_line,job.line_id);
  start_at:=coalesce(p_proposed_start,job.start_time);
  projected:=(line,start_at) is distinct from (job.line_id,job.start_time);
  if not projected and (job.line_id,job.start_time,job.expected_finish) is distinct from
    (plan.after_line_id,plan.after_start,plan.after_finish) then
    return jsonb_build_object('state','planChanged','capacitySource','basic'); end if;
  if line is null or start_at is null or not exists(select from public.production_lines l
    where (l.factory_id,l.id)=(p_factory,line) and not l.archived) then
    return jsonb_build_object('state','planUnverified','capacitySource','basic'); end if;
  select case when min(coalesce(c.setup_minutes,0))=max(coalesce(c.setup_minutes,0)) then min(coalesce(c.setup_minutes,0))*60 end
    into basics from public.work_center_capabilities c join public.work_centers w
    on (w.factory_id,w.id)=(c.factory_id,c.work_center_id)
    where (c.factory_id,c.product_id,w.line_id)=(p_factory,job.product_id,line) and not w.archived;
  response:=private.aps_restart_advice_pair(false,null,null,null,basics)
    ||jsonb_build_object('line',line,'plannedStart',start_at,'capacitySource','basic','proposed',projected,'revision',coalesce(plan.revision_no,0));
  if job.status not in ('planned','active')
    or line is distinct from (select line_id from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1) then
    return response||jsonb_build_object('state','outsidePilot'); end if;
  if exists(select from public.production_orders o where (o.factory_id,o.line_id)=(p_factory,line)
    and o.id<>job.id and o.status in ('planned','active') and o.start_time<=start_at and o.expected_finish>start_at) then
    return response||jsonb_build_object('state','sequenceAmbiguous'); end if;
  select * into previous_order from public.production_orders o where (o.factory_id,o.line_id)=(p_factory,line)
    and o.id<>job.id and o.status in ('planned','active','completed') and o.start_time<start_at and o.expected_finish<=start_at
    order by o.expected_finish desc,o.id limit 1;
  if previous_order.id is not null then
    if exists(select from public.production_orders o where (o.factory_id,o.line_id,o.expected_finish)
      =(p_factory,line,previous_order.expected_finish) and o.id<>previous_order.id and o.id<>job.id
      and o.status in ('planned','active','completed')) then
      return response||jsonb_build_object('state','sequenceAmbiguous'); end if;
    response:=response||jsonb_build_object('predecessor',previous_order.code,'sameProduct',previous_order.product_id=job.product_id,
      'plannedGapSeconds',extract(epoch from start_at-previous_order.expected_finish)::text);
  end if;
  if not private.has_permission(p_factory,'downtime','view') or not private.has_permission(p_factory,'lean','view') then
    return response||jsonb_build_object('state','physicalEvidenceUnavailable'); end if;
  select count(*) into active_count from private.production_execution_runs r where (r.factory_id,r.line_id)=(p_factory,line)
    and r.state='ACTIVE' and r.ended_at is null;
  if active_count>1 then return response||jsonb_build_object('state','sequenceAmbiguous'); end if;
  select * into current_run from private.production_execution_runs r where (r.factory_id,r.item_id,r.line_id)=(p_factory,p_item,line)
    and r.state='ACTIVE' and r.ended_at is null and r.started_at<=statement_timestamp()
    order by r.started_at desc,r.id limit 1;
  select exists(select from private.maintenance_occupancy(p_factory,line,job.product_id,null,null,job.id,false,
    statement_timestamp(),start_at,start_at+interval '1 microsecond',1)) into maintenance;
  select exists(select from public.downtime_events d join public.work_centers w
    on (w.factory_id,w.id)=(d.factory_id,d.work_center_id)
    where (d.factory_id,coalesce(d.line_id,w.line_id))=(p_factory,line)
      and d.started_at<=case when projected then least(start_at,statement_timestamp()) else statement_timestamp() end
      and d.ended_at is null
      and (d.blocking_at_start or (w.dependency_mode='blocking' and w.impact_scope='whole_line'))) into recent_stop;
  if coalesce(maintenance,false) or coalesce(recent_stop,false) then
    return response||jsonb_build_object('state',case when maintenance then 'maintenanceHold' else 'physicalStopOpen' end); end if;
  if current_run.id is null or projected then return response||jsonb_build_object('state','verifiedFutureContextRequired'); end if;

  select a.attempt_id into verified_stop from private.aps_restart_attempt_revisions a
    where (a.factory_id,a.run_id)=(p_factory,current_run.id)
    order by a.initiated_at desc,a.revision desc,a.attempt_id limit 1;
  if verified_stop is not null then
    attempt_view:=public.aps_restart_pilot_read(p_factory,verified_stop);
    if attempt_view->>'state' is distinct from 'open' or attempt_view->>'sourcesCurrent' is distinct from 'true'
      or attempt_view->>'firstOutputAt' is null then return response||jsonb_build_object('state','restartEvidenceIncomplete'); end if;
    response:=response||public.aps_restart_resolved_advice(p_factory,verified_stop,basics);
    return response||jsonb_build_object('state','observedRestart','readiness',
      private.aps_restart_plan_readiness(p_factory,verified_stop),'capacitySource','basic',
      'stopDurationSeconds',extract(epoch from (attempt_view->>'initiatedAt')::timestamptz
        -(attempt_view#>>'{source,ceasedAt}')::timestamptz)::text);
  end if;
  select s.id into verified_startup from public.lean_startups s
    where (s.factory_id,s.execution_run_id,s.item_id,s.line_id)=(p_factory,current_run.id,p_item,line)
      and s.occurred_at between current_run.started_at and statement_timestamp()
    order by s.occurred_at desc,s.id limit 1;
  if verified_startup is not null then return response||jsonb_build_object('state','confirmedStartup'); end if;
  return response||jsonb_build_object('state','continuousCurrentRun');
end
$$;

revoke all on function private.aps_restart_plan_readiness(uuid,uuid),
  public.aps_restart_plan_advisory(uuid,uuid,integer,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.aps_restart_plan_advisory(uuid,uuid,integer,uuid,timestamptz) to authenticated;

commit;
