begin;

-- Analytical reviews share the authoritative corrected production entry.
-- A factory generation also forces a retry under repeatable read when
-- another writer claims mass or a factory-unique measurement after the snapshot.
create table private.aps_scrap_factory_generation (
  factory_id uuid primary key references public.factories(id),
  generation bigint not null check(generation>0)
);
create table private.aps_scrap_portion_reviews (
  factory_id uuid not null,
  entry_id uuid not null,
  measurement_ref text not null check(length(measurement_ref) between 1 and 200),
  revision bigint not null check(revision>0),
  category text not null check(category in ('startup','restart','running')),
  restart_attempt uuid,
  restart_revision bigint,
  kg numeric check(kg>=0 and kg<'Infinity'::numeric),
  resolution numeric check(resolution>0 and resolution<'Infinity'::numeric),
  entry_basis jsonb not null,
  note text not null check(length(note) between 3 and 2000),
  actor_id uuid not null references auth.users(id),
  request_id uuid not null,
  intent jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  check((kg is null)=(resolution is null)),
  check((category='restart')=(restart_attempt is not null and restart_revision is not null)),
  primary key(factory_id,entry_id,measurement_ref,revision),
  unique(factory_id,request_id),
  foreign key(factory_id,entry_id) references public.production_entries(factory_id,id),
  foreign key(factory_id,restart_attempt,restart_revision)
    references private.aps_restart_attempt_revisions(factory_id,attempt_id,revision)
);
create index aps_scrap_review_reference on private.aps_scrap_portion_reviews(factory_id,measurement_ref,entry_id);
alter table private.aps_scrap_factory_generation enable row level security;
alter table private.aps_scrap_portion_reviews enable row level security;
revoke all on private.aps_scrap_factory_generation,private.aps_scrap_portion_reviews from public,anon,authenticated,service_role;

create function private.aps_scrap_bump_generation(f uuid) returns void
language sql volatile set search_path='' as $$
  insert into private.aps_scrap_factory_generation(factory_id,generation) values(f,1)
  on conflict(factory_id) do update set generation=aps_scrap_factory_generation.generation+1
$$;

create function private.aps_scrap_current_portions(f uuid,e uuid)
returns setof private.aps_scrap_portion_reviews
language sql stable set search_path='' as $$
  select distinct on (a.measurement_ref) a.*
  from private.aps_scrap_portion_reviews a
  where (a.factory_id,a.entry_id)=(f,e)
  order by a.measurement_ref,a.revision desc
$$;

-- The existing Phase 1C review declares its separately measured share, a
-- protected restart share, and a regular share. Keep all three reserved.
create function private.aps_scrap_changeover_parts(f uuid,e uuid)
returns table(changeover_kg numeric,restart_kg numeric,running_kg numeric,source_current boolean)
language sql stable set search_path='' as $$
  select (o.evidence->>'weighed_kg')::numeric,(o.evidence->>'restart_kg')::numeric,(o.evidence->>'regular_kg')::numeric,
    coalesce(o.evidence->'basis'=private.aps_changeover_scrap_basis(f,b.occurrence_id,e,b.downtime_id),false)
  from private.aps_changeover_scrap_bindings b
  join lateral (
    select x.evidence from private.aps_changeover_observation x
    where (x.factory_id,x.occurrence_id,x.metric)=(b.factory_id,b.occurrence_id,'scrap')
    order by x.revision desc limit 1
  ) o on true
  where (b.factory_id,b.entry_id)=(f,e)
$$;

create function private.aps_scrap_entry_basis(f uuid,e uuid) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
  select jsonb_build_object('entry',p.id,'line',p.line_id,'item',p.order_id,'total',p.effective_scrap_kg,
    'startup',p.effective_startup_kg,'startupId',p.lean_startup_id,
    'from',p.effective_period_start,'until',p.effective_period_end,'occurrence',p.effective_occurrence_key)
  from public.production_entries p where (p.factory_id,p.id)=(f,e)
    and p.effective_scrap_kg>=0 and p.effective_scrap_kg<'Infinity'::numeric
    and p.effective_startup_kg>=0 and p.effective_startup_kg<=p.effective_scrap_kg
$$;

-- This also runs when the original Phase 1C RPC is called by existing clients.
-- It does not change the installed Phase 1C measurement, receipt, or history.
create function private.aps_scrap_guard_changeover() returns trigger
language plpgsql set search_path='' as $$
declare
  binding private.aps_changeover_scrap_bindings%rowtype;
  basis jsonb;
  proposed numeric;
  other numeric;
begin
  select * into binding from private.aps_changeover_scrap_bindings
    where (factory_id,occurrence_id)=(new.factory_id,new.occurrence_id);
  if binding.entry_id is null then raise exception 'aps_scrap_posting_required' using errcode='22023'; end if;
  perform 1 from public.production_entries where (factory_id,id)=(new.factory_id,binding.entry_id) for share;
  perform private.aps_scrap_bump_generation(new.factory_id);
  basis:=private.aps_scrap_entry_basis(new.factory_id,binding.entry_id);
  proposed:=(new.evidence->>'weighed_kg')::numeric+(new.evidence->>'restart_kg')::numeric+(new.evidence->>'regular_kg')::numeric;
  if basis is null or proposed is null or proposed<0 or proposed>='Infinity'::numeric then
    raise exception 'aps_scrap_posting_required' using errcode='22023';
  end if;
  if exists(select from private.aps_scrap_portion_reviews a
    where (a.factory_id,a.measurement_ref)=(new.factory_id,binding.measurement_ref)) then
    raise exception 'aps_scrap_measurement_claimed' using errcode='23505';
  end if;
  select coalesce(sum(a.kg),0) into other from private.aps_scrap_current_portions(new.factory_id,binding.entry_id) a
    where a.category<>'startup';
  if exists(select from private.aps_scrap_current_portions(new.factory_id,binding.entry_id) a where a.kg>0 and
    (a.category='restart' and (new.evidence->>'restart_kg')::numeric>0
      or a.category='running' and (new.evidence->>'regular_kg')::numeric>0)) then
    raise exception 'aps_scrap_partition_overlap' using errcode='22023';
  end if;
  if proposed+other>(basis->>'total')::numeric-(basis->>'startup')::numeric then
    raise exception 'aps_scrap_shared_limit' using errcode='22023';
  end if;
  return new;
end
$$;
create trigger aps_scrap_changeover_shared_limit before insert on private.aps_changeover_observation
  for each row when (new.metric='scrap' and new.source_kind='measured' and new.evidence ? 'weighed_kg')
  execute function private.aps_scrap_guard_changeover();

revoke all on function private.aps_scrap_bump_generation(uuid),
  private.aps_scrap_current_portions(uuid,uuid),private.aps_scrap_changeover_parts(uuid,uuid),
  private.aps_scrap_entry_basis(uuid,uuid),private.aps_scrap_guard_changeover()
  from public,anon,authenticated,service_role;

create function public.aps_review_scrap_portion(p_factory uuid,p_entry uuid,p_reference text,p_category text,
  p_attempt uuid,p_expected bigint,p_request uuid,p_kg numeric,p_resolution numeric,p_note text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid();
  reference text:=lower(trim(p_reference));
  payload jsonb;
  basis jsonb;
  previous private.aps_scrap_portion_reviews%rowtype;
  pilot uuid;
  attempt private.aps_restart_attempt_revisions%rowtype;
  restart_source jsonb;
  startup_reviewed numeric;
  additional numeric;
  changeover_declared numeric;
  remaining numeric;
  c1 record;
begin
  if actor is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','edit');
  if p_category='restart' then
    perform private.require_permission(p_factory,'orders','view');
    perform private.require_permission(p_factory,'downtime','view');
  end if;
  perform 1 from public.factories where id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','edit');
  if p_category='restart' then
    perform private.require_permission(p_factory,'orders','view');
    perform private.require_permission(p_factory,'downtime','view');
  end if;
  if p_entry is null or reference is null or length(reference) not between 1 and 200
    or p_category is null or p_category not in ('startup','restart','running')
    or (p_category='restart') is distinct from (p_attempt is not null)
    or p_request is null or p_expected is null or p_expected<0 or p_expected=9223372036854775807
    or (p_kg is null)<>(p_resolution is null) or p_kg<0 or p_kg>='Infinity'::numeric
    or p_resolution<=0 or p_resolution>='Infinity'::numeric
    or length(trim(coalesce(p_note,''))) not between 3 and 2000 then
    raise exception 'aps_scrap_review_input' using errcode='22023';
  end if;
  payload:=jsonb_build_array(p_entry,reference,p_category,p_attempt,p_expected,p_kg,p_resolution,trim(p_note));
  select * into previous from private.aps_scrap_portion_reviews where (factory_id,request_id)=(p_factory,p_request);
  if found then
    if (previous.actor_id,previous.intent) is distinct from (actor,payload) then
      raise exception 'aps_scrap_review_replay' using errcode='40001';
    end if;
    return jsonb_build_object('revision',previous.revision::text,'replay',true);
  end if;
  perform 1 from public.production_entries where (factory_id,id)=(p_factory,p_entry) for share;
  basis:=private.aps_scrap_entry_basis(p_factory,p_entry);
  if basis is null then raise exception 'aps_scrap_posting_required' using errcode='22023'; end if;
  select line_id into pilot from private.aps_changeover_settings where factory_id=p_factory order by revision desc limit 1;
  if pilot is null or pilot::text is distinct from basis->>'line' then
    raise exception 'aps_scrap_review_scope' using errcode='22023';
  end if;
  perform private.aps_scrap_bump_generation(p_factory);
  if exists(select from private.aps_changeover_scrap_bindings b where (b.factory_id,b.measurement_ref)=(p_factory,reference))
    or exists(select from private.aps_scrap_portion_reviews a
      where (a.factory_id,a.measurement_ref)=(p_factory,reference) and a.entry_id<>p_entry) then
    raise exception 'aps_scrap_measurement_claimed' using errcode='23505';
  end if;
  select * into previous from private.aps_scrap_portion_reviews
    where (factory_id,entry_id,measurement_ref)=(p_factory,p_entry,reference) order by revision desc limit 1;
  if coalesce(previous.revision,0)<>p_expected then raise exception 'aps_scrap_review_stale' using errcode='40001'; end if;
  if p_category='restart' then
    select * into attempt from private.aps_restart_attempt_revisions
      where (factory_id,attempt_id)=(p_factory,p_attempt) order by revision desc limit 1;
    restart_source:=private.aps_restart_pilot_source(p_factory,attempt.run_id,attempt.stop_id);
    if attempt.revision is null or attempt.line_id::text is distinct from basis->>'line'
      or attempt.source_snapshot->>'item' is distinct from basis->>'item'
      or ((p_kg is not null or previous.restart_attempt is distinct from p_attempt) and (
        (restart_source-'runEnd') is distinct from (attempt.source_snapshot-'runEnd')
        or restart_source->>'line' is distinct from basis->>'line'
        or restart_source->>'item' is distinct from basis->>'item'
        or basis->>'from' is null or basis->>'until' is null
        or attempt.initiated_at<(basis->>'from')::timestamptz or attempt.initiated_at>=(basis->>'until')::timestamptz)) then
      raise exception 'aps_scrap_restart_source' using errcode='22023';
    end if;
  end if;
  if p_category='startup' and p_kg>0 and basis->>'startupId' is null then
    raise exception 'aps_scrap_startup_source' using errcode='22023';
  end if;
  select coalesce(sum(a.kg) filter(where a.category='startup'),0),
    coalesce(sum(a.kg) filter(where a.category<>'startup'),0)
  into startup_reviewed,additional from private.aps_scrap_current_portions(p_factory,p_entry) a where a.measurement_ref<>reference;
  select * into c1 from private.aps_scrap_changeover_parts(p_factory,p_entry);
  if p_kg>0 and (p_category='restart' and c1.restart_kg>0 or p_category='running' and c1.running_kg>0) then
    raise exception 'aps_scrap_partition_overlap' using errcode='22023';
  end if;
  changeover_declared:=c1.changeover_kg+c1.restart_kg+c1.running_kg;
  remaining:=(basis->>'total')::numeric-(basis->>'startup')::numeric-coalesce(changeover_declared,0)-additional;
  -- A correction can withdraw a stale amount even when other historical
  -- claims also need review. A new or revised measured claim must fit.
  if p_kg is not null and (
    startup_reviewed+case when p_category='startup' then p_kg else 0 end>(basis->>'startup')::numeric
    or remaining<case when p_category='startup' then 0 else p_kg end) then
    raise exception 'aps_scrap_shared_limit' using errcode='22023';
  end if;
  insert into private.aps_scrap_portion_reviews(factory_id,entry_id,measurement_ref,revision,category,restart_attempt,
    restart_revision,kg,resolution,entry_basis,note,actor_id,request_id,intent)
  values(p_factory,p_entry,reference,p_expected+1,p_category,p_attempt,attempt.revision,p_kg,p_resolution,basis,
    trim(p_note),actor,p_request,payload);
  return jsonb_build_object('revision',(p_expected+1)::text,'kg',p_kg::text,'remainingKg',
    case when remaining>=0 then (remaining-case when p_category='startup' then 0 else coalesce(p_kg,0) end)::text end);
end
$$;

create function public.aps_scrap_posting_read(p_factory uuid,p_entry uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  basis jsonb;
  c1 record;
  extra numeric;
  startup_reviewed numeric;
  remaining numeric;
  needs_review boolean;
  portions jsonb;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','view');
  basis:=private.aps_scrap_entry_basis(p_factory,p_entry);
  if basis is null then return jsonb_build_object('state','unknown','unclassifiedKg',null); end if;
  select * into c1 from private.aps_scrap_changeover_parts(p_factory,p_entry);
  select coalesce(sum(p.kg) filter(where p.category<>'startup'),0),coalesce(sum(p.kg) filter(where p.category='startup'),0)
    into extra,startup_reviewed from private.aps_scrap_current_portions(p_factory,p_entry) p;
  remaining:=(basis->>'total')::numeric-(basis->>'startup')::numeric
    -coalesce(c1.changeover_kg+c1.restart_kg+c1.running_kg,0)-extra;
  with evidence as (
    select p.*, case when p.entry_basis<>basis then false when p.category<>'restart' then true
      else p.restart_revision=r.revision and
        (private.aps_restart_pilot_source(p_factory,r.run_id,r.stop_id)-'runEnd')=(r.source_snapshot-'runEnd') end as current
    from private.aps_scrap_current_portions(p_factory,p_entry) p
    left join lateral (select * from private.aps_restart_attempt_revisions r
      where (r.factory_id,r.attempt_id)=(p_factory,p.restart_attempt) order by revision desc limit 1) r on true
  )
  select coalesce(jsonb_agg(jsonb_build_object('reference',p.measurement_ref,'revision',p.revision::text,'category',p.category,
    'kg',case when p.current is true and remaining>=0 and startup_reviewed<=(basis->>'startup')::numeric then p.kg::text end,
    'reviewedKg',p.kg::text,'resolution',p.resolution::text,
    'state',case when p.current is not true or remaining<0 or startup_reviewed>(basis->>'startup')::numeric then 'reassessment'
      when p.kg is null then 'unknown' else 'measured' end,
    'eligible',false,'recordedAt',p.recorded_at) order by p.measurement_ref),'[]'::jsonb),
    coalesce(bool_or(p.current is not true),false) into portions,needs_review from evidence p;
  needs_review:=needs_review or c1.source_current is false or remaining<0 or startup_reviewed>(basis->>'startup')::numeric;
  return jsonb_build_object('state',case when needs_review then 'reassessment' else 'reviewed' end,
    'totalKg',basis->>'total','startupKg',basis->>'startup','phase1cChangeoverKg',c1.changeover_kg::text,
    'phase1cRestartKg',c1.restart_kg::text,'phase1cRunningKg',c1.running_kg::text,
    'unclassifiedKg',case when remaining>=0 then remaining::text end,'portions',portions);
end
$$;

-- Keep the existing Quality response truthful after another category claims
-- part of its previous remainder. Original review quantities remain immutable.
create or replace function public.aps_changeover_scrap_read(p_factory uuid,p_occurrence uuid) returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  saved private.aps_changeover_observation%rowtype;
  bound private.aps_changeover_scrap_bindings%rowtype;
  current_basis jsonb;
  posting jsonb;
  is_current boolean;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'quality','view');
  select * into saved from private.aps_changeover_observation
    where (factory_id,occurrence_id,metric)=(p_factory,p_occurrence,'scrap') order by revision desc limit 1;
  if not found then return jsonb_build_object('state','unknown'); end if;
  select * into bound from private.aps_changeover_scrap_bindings where (factory_id,occurrence_id)=(p_factory,p_occurrence);
  current_basis:=private.aps_changeover_scrap_basis(p_factory,p_occurrence,bound.entry_id,bound.downtime_id);
  posting:=public.aps_scrap_posting_read(p_factory,bound.entry_id);
  is_current:=current_basis is not null and current_basis=saved.evidence->'basis' and posting->>'unclassifiedKg' is not null;
  return jsonb_build_object('revision',saved.revision,'kg',case when is_current then saved.value::text end,
    'historical_kg',case when not is_current then saved.value::text end,'source_kind',saved.source_kind,
    'weighed_kg',saved.evidence->>'weighed_kg','precision',saved.precision::text,'site_evidence',saved.evidence->>'site_evidence',
    'restart_kg',saved.evidence->>'restart_kg','regular_kg',saved.evidence->>'regular_kg','note',saved.evidence->>'review_note',
    'measurement_ref',bound.measurement_ref,'event_id',bound.downtime_id,'complete',saved.evidence->'complete',
    'unclassified_kg',posting->>'unclassifiedKg','original_unclassified_kg',saved.evidence->>'unclassified_kg',
    'eligible',is_current and saved.eligible,'reassessment_required',not is_current,
    'state',case when not is_current then 'reassessment' when saved.value is null then 'unknown' else 'measured' end);
end
$$;

revoke all on function public.aps_review_scrap_portion(uuid,uuid,text,text,uuid,bigint,uuid,numeric,numeric,text),
  public.aps_scrap_posting_read(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.aps_review_scrap_portion(uuid,uuid,text,text,uuid,bigint,uuid,numeric,numeric,text),
  public.aps_scrap_posting_read(uuid,uuid) to authenticated;

commit;
