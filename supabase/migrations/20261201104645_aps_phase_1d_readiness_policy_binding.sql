begin;

-- Qualify the local policy revision by name without changing evidence or grants.
create or replace function private.aps_restart_plan_readiness(p_factory uuid,p_attempt uuid)
returns jsonb language plpgsql stable set search_path='' set timezone='UTC' as $$
declare
  r private.aps_restart_attempt_revisions%rowtype;
  sample jsonb;
  context jsonb;
  metric_name text;
  current_policy_version bigint;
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
    select max(version) into current_policy_version from private.aps_restart_qualification_policy
      where (factory_id,line_id,metric)=(p_factory,r.line_id,metric_name);
    if context is null or sample->>'eligible' is distinct from 'true' or sample->>'site_evidence' is distinct from 'operational'
      or sample->>'scope' is distinct from context->>'scopeKey' then reason:='verifiedEvidenceRequired';
    elsif current_policy_version is null then reason:='approvedPolicyRequired';
    elsif private.aps_restart_qual_baseline(p_factory,r.run_id,metric_name,stopped,band) is null then reason:='comparableBaselineRequired';
    elsif private.aps_restart_manual_baseline(p_factory,r.run_id,metric_name,stopped,band) is not null then reason:='engineeringStandard';
    else
      select p.id into protocol_id from private.aps_restart_qualification_protocol p
        join private.aps_restart_estimate e on (e.factory_id,e.protocol_id)=(p.factory_id,p.id)
        where (p.factory_id,p.line_id,p.scope_key,p.stop_band,p.metric,p.policy_version)
          =(p_factory,r.line_id,context->>'scopeKey',band,metric_name,current_policy_version)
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

commit;
