-- Buyer and Stores are two entry points for the same operational responsibilities.
-- Keep the original home role and all separate Admin, stocktake and named grants.
create or replace function stock_v2.workflow_access(p_actor uuid) returns jsonb
language sql stable set search_path='' as $$
  with assigned as (
    select exists(select from public.app_user_role where user_id=p_actor and lower(role_name)='admin') main,
      exists(select from stock_v2.staff_role where user_id=p_actor and active and role_name='admin') stock_admin,
      exists(select from stock_v2.staff_role where user_id=p_actor and active and role_name in ('stock','clerk','supervisor','admin')) stores,
      (exists(select from public.app_user_role where user_id=p_actor and lower(role_name)='buyer')
       or exists(select from stock_v2.buying_staff_role where user_id=p_actor and role_name='buyer')) buyer
  )
  select jsonb_build_object('can_main',main,'is_admin',main or stock_admin,
    'is_stock',main or stores or buyer,'home_role',case when stores then 'stock' when buyer then 'buyer' end)
  from assigned;
$$;
create or replace function stock_v2.can_buy(p_actor uuid) returns boolean
language sql stable set search_path='' as $$
  select (stock_v2.workflow_access(p_actor)->>'is_stock')::boolean;
$$;

create function stock_v2.stock_order_input(i stock_v2.item) returns boolean
language sql immutable set search_path='' as $$
  select coalesce(i.active and not i.buying_direct_expense and
    (lower(btrim(i.input_type)) in ('seed','fertilizer','chemical','welfare','trellising')
     or (lower(btrim(i.input_type))='structures(new)' and lower(btrim(i.input_category))='trellising(new)')),false);
$$;
create or replace function stock_v2.po_without_job_card(i stock_v2.item) returns boolean
language sql stable set search_path='' as $$
  select stock_v2.stock_order_input(i) or (i.active and not i.buying_direct_expense and case i.input_type
    when 'Lubricants' then exists(select from stock_v2.job_lubricant_inputs l where l.item_id=i.item_id)
    when 'Fuel' then stock_v2.equipment_issue_kind(i.item_id) is not distinct from 'PETROL'
    else false end);
$$;
create or replace function buying_desk.snapshot(actor uuid) returns jsonb
language sql stable set search_path='' as $$
  select buying_desk.snapshot_before_diesel(actor)||jsonb_build_object(
    'diesel',buying_desk.diesel_snapshot(),
    'stock_order_codes',coalesce((select jsonb_agg(i.item_code order by i.item_code)
      from stock_v2.item i where stock_v2.stock_order_input(i)),'[]'::jsonb));
$$;

create or replace function buying_desk.run(actor uuid,cmd text,p jsonb,op uuid) returns jsonb
language plpgsql set search_path='' as $$
begin
  if left(cmd,7)='diesel_' then return buying_desk.diesel_command(actor,cmd,p); end if;
  if cmd in ('stock_direct','buying_direct') then
    perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
    if exists (
      select from jsonb_array_elements(p->'lines') l
      left join stock_v2.item i on i.item_code=l->>'item_code'
      where case when cmd='stock_direct' then not stock_v2.stock_order_input(i)
        else stock_v2.stock_order_input(i) and not exists (
          -- Keep existing mixed drafts editable. No new Stock items can be added here.
          select from stock_v2.approval_document d cross join lateral jsonb_array_elements(d.payload->'lines') old_line
          where d.id=(p->>'id')::uuid and old_line->>'item_code'=i.item_code)
        end
    ) then raise exception 'Use Stock for Seed, Fertilizer, Chemicals, Welfare and Trellising. Use Buying for other purchases.'; end if;
    return buying_desk.run_before_diesel(actor,'direct',p,op);
  end if;
  return buying_desk.run_before_diesel(actor,cmd,p,op);
end $$;

-- Validate direct issues after replay detection, before creating any ledger document.
-- Planned spray issues and reserved Job Card issues retain their separate posting rules.
do $migration$
declare
  definition text:=pg_get_functiondef('stock_v2.demo_multi(text,uuid,jsonb)'::regprocedure);
  marker text:='select owner_id into own from stock_v2.owner';
begin
  if strpos(definition,marker)=0 then raise exception 'Stock posting entry point has changed'; end if;
  execute replace(definition,marker,$guard$
    if p_action='direct_issue' and exists (
      select from jsonb_array_elements(p_data->'lines') l left join stock_v2.item i on i.item_code=l->>'item_code'
      where not stock_v2.stock_order_input(i) and
        (i.active is not true or stock_v2.equipment_issue_kind(i.item_id) is distinct from 'PETROL')
    ) then raise exception 'Direct Issue is for Seed, Fertilizer, Chemicals, Welfare, Trellising and Petrol. Issue other items against a Job Card in Buying.'; end if;
    $guard$||marker);
end $migration$;
revoke all on function stock_v2.stock_order_input(stock_v2.item) from public,anon,authenticated;
