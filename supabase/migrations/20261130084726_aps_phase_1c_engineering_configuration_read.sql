begin;

-- Read-only companion to the installed, revision-checked attestation command.
create function public.aps_changeover_configuration_read(p_factory uuid,p_item uuid)
returns jsonb
language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare
  item public.production_orders%rowtype;
  approved public.production_plan_revisions%rowtype;
begin
  if auth.uid() is null then raise exception 'permission_denied' using errcode='42501'; end if;
  perform private.require_permission(p_factory,'orders','view');
  perform private.require_permission(p_factory,'lean_standards','edit');
  select * into item from public.production_orders where (factory_id,id)=(p_factory,p_item);
  if not found then raise exception 'aps_changeover_order_missing' using errcode='P0002'; end if;
  select * into approved from public.production_plan_revisions
    where (factory_id,item_id)=(p_factory,p_item) order by revision_no desc limit 1;
  return jsonb_build_object(
    'code',item.code,
    'revision',(select coalesce(max(revision),0)::text from private.aps_changeover_configuration_attestations
      where (factory_id,item_id)=(p_factory,p_item)),
    'plan',case when approved.after_start is not null and
      (approved.after_line_id,approved.after_start,approved.after_finish)=(item.line_id,item.start_time,item.expected_finish)
      then jsonb_build_object('revision',approved.revision_no,'line',approved.after_line_id,'start',approved.after_start) end,
    'runs',coalesce((select jsonb_agg(to_jsonb(r) order by r.started desc,r.id) from (
      select id,line_id as line,started_at as started,state from private.production_execution_runs
        where (factory_id,item_id)=(p_factory,p_item) and state<>'ARMED' and started_at<=statement_timestamp()
        order by started_at desc,id limit 24
    ) r),'[]'::jsonb),
    'recipes',coalesce((select jsonb_agg(to_jsonb(b) order by b.version desc,b.id) from (
      select v.id,v.version,v.created_at from public.bom_versions v
        where (v.factory_id,v.product_id)=(p_factory,item.product_id)
          and not exists(select from private.aps_combined_order_drafts d
            where (d.factory_id,d.parent_order_id)=(p_factory,p_item) and d.recipe_id<>v.id)
        order by v.version desc,v.id limit 100
    ) b),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(to_jsonb(a) order by a.revision::bigint desc) from (
      select revision::text,plan_revision,run_id,line_id,recipe_id,equipment_revision,epoch,marked_at,reason,actor_id
        from private.aps_changeover_configuration_attestations where (factory_id,item_id)=(p_factory,p_item)
        order by revision::bigint desc limit 20
    ) a),'[]'::jsonb));
end
$$;

revoke all on function public.aps_changeover_configuration_read(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_configuration_read(uuid,uuid) to authenticated;

-- This report evaluates only recorded pilot directions in a bounded page.
create function public.aps_changeover_matrix_read(p_factory uuid,p_page integer default 0)
returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  evidence jsonb;
  directions jsonb;
  matrix jsonb;
begin
  if p_page is null or p_page not between 0 and 4 then
    raise exception 'aps_changeover_matrix_page_invalid' using errcode='22023';
  end if;
  perform private.require_permission(p_factory,'factory','view');
  perform private.require_permission(p_factory,'orders','view');
  evidence:=public.aps_changeover_learning_read(p_factory,null);
  directions:=coalesce(evidence->'contexts','[]'::jsonb);
  select coalesce(jsonb_agg(x.value||jsonb_build_object('advice',
    public.aps_changeover_estimate_advisory(p_factory,(x.value->>'id')::uuid)) order by x.position),'[]'::jsonb)
  into matrix from (
    select value,position from jsonb_array_elements(directions) with ordinality d(value,position)
    order by position offset p_page*10 limit 10
  ) x;
  return jsonb_build_object('rows',matrix,'more',jsonb_array_length(directions)>(p_page+1)*10,
    'scopeLimited',coalesce((evidence->>'moreContexts')::boolean,false));
end
$$;
revoke all on function public.aps_changeover_matrix_read(uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.aps_changeover_matrix_read(uuid,integer) to authenticated;

commit;
