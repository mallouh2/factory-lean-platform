begin;

-- Phase 1C foundation only. No baseline updates, seeds, triggers on operational
-- tables, new scheduling writers, backfill, worker grants, or automatic enablement.

create table private.aps_changeover_policy (
  factory_id uuid not null references public.factories(id),
  version bigint not null check (version > 0),
  metric text not null check (metric in ('time','scrap')),
  epoch text not null check (length(epoch) between 1 and 200),
  train_through timestamptz not null,
  validate_through timestamptz not null check (validate_through > train_through),
  confidence numeric not null check (confidence > 0 and confidence < 1),
  min_training integer not null check (min_training >= 2),
  min_holdout integer not null check (min_holdout >= 1),
  absolute_error numeric not null check (absolute_error > 0 and absolute_error < 'Infinity'::numeric),
  relative_error numeric,
  relative_floor numeric,
  maximum_mae numeric not null check (maximum_mae >= 0 and maximum_mae < 'Infinity'::numeric),
  maximum_baseline_deterioration numeric not null check (maximum_baseline_deterioration >= 0 and maximum_baseline_deterioration < 'Infinity'::numeric),
  coverage_risk numeric,
  minimum_coverage numeric,
  approved_at timestamptz not null default statement_timestamp(),
  approved_by uuid not null references auth.users(id),
  primary key (factory_id, metric, version),
  check ((relative_error is null and relative_floor is null) or
    (relative_error is not null and relative_floor is not null and relative_error > 0 and relative_error < 1
      and relative_floor > 0 and relative_floor < 'Infinity'::numeric)),
  check ((coverage_risk is null and minimum_coverage is null) or
    (coverage_risk is not null and minimum_coverage is not null and coverage_risk > 0 and coverage_risk < 1
      and minimum_coverage > 0 and minimum_coverage < 1))
);

create table private.aps_changeover_settings (
  factory_id uuid not null references public.factories(id),
  revision bigint not null check (revision > 0),
  line_id uuid not null,
  planning_enabled boolean not null default false,
  adoption_mode text not null default 'manual' check (adoption_mode in ('manual','assisted','automatic')),
  automatic_opt_in boolean not null default false,
  review_days integer not null default 90 check (review_days > 0),
  time_metric text not null default 'time' check (time_metric = 'time'),
  scrap_metric text not null default 'scrap' check (scrap_metric = 'scrap'),
  time_policy_version bigint,
  scrap_policy_version bigint,
  actor_id uuid not null references auth.users(id),
  recorded_at timestamptz not null default statement_timestamp(),
  primary key (factory_id, revision),
  foreign key (factory_id, line_id) references public.production_lines(factory_id,id),
  foreign key (factory_id, time_metric, time_policy_version)
    references private.aps_changeover_policy(factory_id,metric,version),
  foreign key (factory_id, scrap_metric, scrap_policy_version)
    references private.aps_changeover_policy(factory_id,metric,version),
  check (adoption_mode <> 'automatic' or (automatic_opt_in and num_nonnulls(time_policy_version,scrap_policy_version) > 0)),
  check (adoption_mode = 'automatic' or not automatic_opt_in)
);

create table private.aps_changeover_context (
  factory_id uuid not null references public.factories(id),
  id uuid not null default gen_random_uuid(),
  line_id uuid not null,
  predecessor jsonb not null check (jsonb_typeof(predecessor) = 'object' and predecessor <> '{}'::jsonb),
  successor jsonb not null check (jsonb_typeof(successor) = 'object' and successor <> '{}'::jsonb),
  equipment_revision text not null check (length(equipment_revision) between 1 and 200),
  epoch text not null check (length(epoch) between 1 and 200),
  created_at timestamptz not null default statement_timestamp(),
  primary key (factory_id,id),
  foreign key (factory_id,line_id) references public.production_lines(factory_id,id),
  unique (factory_id,line_id,id)
);

create table private.aps_changeover_rule (
  factory_id uuid not null references public.factories(id),
  line_id uuid not null,
  id uuid not null,
  revision bigint not null check (revision > 0),
  metric text not null check (metric in ('time','scrap')),
  scope jsonb not null check (jsonb_typeof(scope) = 'object'),
  coverage text[] not null,
  value numeric not null check (value >= 0 and value < 'Infinity'::numeric),
  effective_at timestamptz not null,
  until_at timestamptz check (until_at > effective_at),
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default statement_timestamp(),
  primary key (factory_id,id,revision),
  foreign key (factory_id,line_id) references public.production_lines(factory_id,id),
  check (metric <> 'time' or (value = trunc(value) and value <= 9007199254740991))
);

create table private.aps_changeover_observation (
  factory_id uuid not null,
  context_id uuid not null,
  occurrence_id uuid not null,
  metric text not null check (metric in ('time','scrap')),
  revision bigint not null check (revision > 0),
  observed_at timestamptz not null,
  source_kind text not null check (source_kind in ('measured','derived','imported')),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object' and evidence <> '{}'::jsonb),
  eligible boolean not null default false,
  value numeric check (value >= 0 and value < 'Infinity'::numeric),
  precision numeric check (precision > 0 and precision < 'Infinity'::numeric),
  recorded_by uuid references auth.users(id),
  recorded_at timestamptz not null default statement_timestamp(),
  primary key (factory_id,occurrence_id,metric,revision),
  foreign key (factory_id,context_id) references private.aps_changeover_context(factory_id,id),
  check (not eligible or (value is not null and precision is not null and source_kind <> 'imported')),
  check (metric <> 'time' or value is null or (value = trunc(value) and value <= 9007199254740991)),
  check (recorded_at >= observed_at)
);
create index aps_changeover_observation_context
  on private.aps_changeover_observation (factory_id,context_id,metric,observed_at);

create table private.aps_changeover_estimate (
  factory_id uuid not null,
  context_id uuid not null,
  metric text not null,
  adoption_key text not null check (adoption_key ~ '^[a-f0-9]{64}$'),
  policy_version bigint not null,
  model_version text not null check (length(model_version) between 1 and 80),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'array' and evidence <> '[]'::jsonb),
  estimate numeric not null check (estimate >= 0 and estimate < 'Infinity'::numeric),
  evaluation jsonb not null check (jsonb_typeof(evaluation) = 'object'),
  review_at timestamptz not null,
  recorded_at timestamptz not null default statement_timestamp(),
  primary key (factory_id,adoption_key),
  unique (factory_id,context_id,metric,adoption_key),
  foreign key (factory_id,context_id) references private.aps_changeover_context(factory_id,id),
  foreign key (factory_id,metric,policy_version) references private.aps_changeover_policy(factory_id,metric,version)
);

create table private.aps_changeover_adoption (
  factory_id uuid not null,
  context_id uuid not null,
  metric text not null check (metric in ('time','scrap')),
  revision bigint not null check (revision > 0),
  adoption_key text,
  settings_revision bigint not null,
  action text not null check (action in ('adopt','suspend','rollback')),
  reason text not null check (length(trim(reason)) > 0),
  actor_id uuid references auth.users(id),
  effective_at timestamptz not null default statement_timestamp(),
  primary key (factory_id,context_id,metric,revision),
  foreign key (factory_id,context_id) references private.aps_changeover_context(factory_id,id),
  foreign key (factory_id,context_id,metric,adoption_key)
    references private.aps_changeover_estimate(factory_id,context_id,metric,adoption_key),
  foreign key (factory_id,settings_revision) references private.aps_changeover_settings(factory_id,revision),
  check (action <> 'adopt' or adoption_key is not null)
);
create unique index aps_changeover_adoption_once on private.aps_changeover_adoption (factory_id,adoption_key) where action='adopt';

alter table private.aps_changeover_policy enable row level security;
alter table private.aps_changeover_settings enable row level security;
alter table private.aps_changeover_context enable row level security;
alter table private.aps_changeover_rule enable row level security;
alter table private.aps_changeover_observation enable row level security;
alter table private.aps_changeover_estimate enable row level security;
alter table private.aps_changeover_adoption enable row level security;
revoke all on private.aps_changeover_policy,private.aps_changeover_settings,
  private.aps_changeover_context,private.aps_changeover_rule,private.aps_changeover_observation,
  private.aps_changeover_estimate,private.aps_changeover_adoption from public,anon,authenticated,service_role;

create function public.aps_changeover_settings_read(p_factory uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare current_settings jsonb;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'lean','view');
  select to_jsonb(s) - array['actor_id','factory_id','time_metric','scrap_metric'] into current_settings
  from private.aps_changeover_settings s where s.factory_id=p_factory order by s.revision desc limit 1;
  return coalesce(current_settings,jsonb_build_object('revision',0,'planning_enabled',false,'adoption_mode','manual',
    'automatic_opt_in',false,'review_days',90,'line_id',null));
end
$$;

create function public.aps_changeover_settings_save(
  p_factory uuid,p_expected bigint,p_line uuid,p_enabled boolean,p_mode text,
  p_opt_in boolean,p_review_days integer,p_time_policy bigint,p_scrap_policy bigint
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare current_revision bigint;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','edit');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  perform 1 from public.factories f where f.id=p_factory for update;
  if not found then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'factory','edit');
  perform private.require_permission(p_factory,'lean','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  select coalesce(max(s.revision),0) into current_revision
    from private.aps_changeover_settings s where s.factory_id=p_factory;
  if current_revision is distinct from p_expected then
    raise exception 'aps_changeover_settings_stale' using errcode='40001';
  end if;
  if not exists(select 1 from public.production_lines l where l.factory_id=p_factory and l.id=p_line and not l.archived)
    then raise exception 'aps_changeover_line_invalid' using errcode='22023';
  end if;
  insert into private.aps_changeover_settings(factory_id,revision,line_id,planning_enabled,adoption_mode,automatic_opt_in,
    review_days,time_policy_version,scrap_policy_version,actor_id)
  values(p_factory,current_revision+1,p_line,p_enabled,p_mode,p_opt_in,p_review_days,p_time_policy,p_scrap_policy,auth.uid());
  return public.aps_changeover_settings_read(p_factory);
end
$$;

revoke all on function public.aps_changeover_settings_read(uuid),
  public.aps_changeover_settings_save(uuid,bigint,uuid,boolean,text,boolean,integer,bigint,bigint)
  from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_settings_read(uuid),
  public.aps_changeover_settings_save(uuid,bigint,uuid,boolean,text,boolean,integer,bigint,bigint) to authenticated;

commit;
