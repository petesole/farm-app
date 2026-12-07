-- Exercise the operational accounts and the real order/issue commands in one rollback.
begin;
do $test$
declare
  operator uuid; buyer uuid; stores uuid; admin_id uuid; driver uuid;
  doc uuid; op uuid; payload jsonb; mixed jsonb; snapshot jsonb; saved jsonb;
  petrol text; part text; chemical text; vendor text; version_no int; trace bigint;
begin
  select user_id into strict buyer from public.app_user_role where lower(role_name)='buyer' limit 1;
  select user_id into strict stores from public.app_user_role where lower(role_name)='stock' limit 1;
  select user_id into strict admin_id from public.app_user_role where lower(role_name)='admin' limit 1;
  select user_id into strict driver from public.app_user_role where lower(role_name)='driver' limit 1;
  select item_code into strict petrol from stock_v2.item where active and stock_v2.equipment_issue_kind(item_id)='PETROL' limit 1;
  select item_code into strict part from stock_v2.item where active and input_type='Parts' limit 1;
  select jsonb_agg(jsonb_build_object('item_code',item_code,'quantity',2,'unit_price',1) order by input_type)
  into mixed from (select distinct on (input_type) input_type,item_code from stock_v2.item i
    where stock_v2.stock_order_input(i) order by input_type,item_code) choices;
  if jsonb_array_length(mixed)<5 then raise exception 'Missing order groups'; end if;
  select tracecode_id into strict trace from public.tracecode where upper(tracecode_name)='WORKSHOPHS' and end_date is null limit 1;
  select i.item_code into strict chemical from stock_v2.item i join stock_v2.issue_item_balances using(item_id)
    where i.active and i.input_type='Chemical' and (owner_quantities->>'JS')::numeric>=1 limit 1;
  foreach operator in array array[buyer,stores] loop
    perform set_config('request.jwt.claim.sub',operator::text,true);
    perform stock_v2.workflow_require(operator);
    if not stock_v2.can_buy(operator) or (stock_v2.workflow_access(operator)->>'is_admin')::boolean
      then raise exception 'Incorrect operational permissions'; end if;
    snapshot:=public.jspl_buying_desk('snapshot');
    if snapshot->'stock_order_codes' ? petrol or snapshot->'stock_order_codes' ? part
      or exists(select from jsonb_array_elements(mixed) l where not ((snapshot->'stock_order_codes') ? (l->>'item_code')))
      then raise exception 'Wrong stock catalogue'; end if;
    begin
      insert into stock_v2.buying_item_category(item_id,category_id)
        select i.item_id,c.category_id from stock_v2.item i cross join stock_v2.buying_category c
        where i.item_code=chemical and c.catalogue_group='vehicle' limit 1;
      raise exception 'Stock input added to the Job Card catalogue' using errcode='23514';
    exception when raise_exception then if sqlerrm not like 'Use Stock for this item%' then raise; end if; end;
    vendor:=snapshot->'suppliers'->0->>'id';
    doc:=gen_random_uuid(); op:=gen_random_uuid();
    payload:=jsonb_build_object('id',doc,'owner','JS','date',current_date,'supplier',vendor,'lines',mixed,'submit',false);
    saved:=public.jspl_buying_desk('stock_direct',payload,op);
    if saved is distinct from public.jspl_buying_desk('stock_direct',payload,op) then raise exception 'Replay changed order'; end if;
    select version into strict version_no from stock_v2.approval_document where id=doc;
    perform public.jspl_buying_desk('stock_direct',payload||jsonb_build_object('submit',true,'version',version_no),gen_random_uuid());
    if not exists(select from buying_desk.bo_line where id=doc and status='pending') then raise exception 'Order absent from Buying'; end if;
    begin
      perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',doc),gen_random_uuid());
      raise exception 'Operator authorised a BO' using errcode='23514';
    exception when raise_exception then if sqlerrm not like '%Admin%' then raise; end if; end;
    begin
      perform public.jspl_buying_desk('stock_direct',payload||jsonb_build_object('id',gen_random_uuid(),'lines',jsonb_build_array(jsonb_build_object('item_code',petrol,'quantity',1))),gen_random_uuid());
      raise exception 'Petrol accepted on Stock order' using errcode='23514';
    exception when raise_exception then if sqlerrm not like 'Use Stock%' then raise; end if; end;
    begin
      perform public.jspl_buying_desk('buying_direct',payload||jsonb_build_object('id',gen_random_uuid()),gen_random_uuid());
      raise exception 'Stock order entered on Buying' using errcode='23514';
    exception when raise_exception then if sqlerrm not like 'Use Stock%' then raise; end if; end;
    perform stock_v2.demo_multi('direct_issue',gen_random_uuid(),jsonb_build_object('owner_code','JS','tracecode_id',trace,'lines',
      jsonb_build_array(jsonb_build_object('item_code',chemical,'quantity',0.001))));
    begin
      perform stock_v2.demo_multi('direct_issue',gen_random_uuid(),jsonb_build_object('owner_code','JS','tracecode_id',trace,'lines',
        jsonb_build_array(jsonb_build_object('item_code',chemical,'quantity',1),jsonb_build_object('item_code',part,'quantity',1))));
      raise exception 'Parts issued directly' using errcode='23514';
    exception when raise_exception then if sqlerrm not like 'Direct Issue is for%' then raise; end if; end;
    perform set_config('request.jwt.claim.sub',admin_id::text,true);
    select version into strict version_no from stock_v2.approval_document where id=doc;
    perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',doc,'version',version_no),gen_random_uuid());
    if exists(select from buying_desk.bo_line where id=doc and status<>'approved') then raise exception 'Admin approval failed';end if;
  end loop;
  if stock_v2.can_buy(driver) or (stock_v2.workflow_access(driver)->>'is_stock')::boolean then raise exception 'Driver gained stock access'; end if;
end $test$;
rollback;
