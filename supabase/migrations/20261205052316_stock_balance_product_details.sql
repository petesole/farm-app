alter table stock_v2.item add column is_foliar boolean not null default false;
create table stock_v2.balance_detail_editor (
 user_id uuid primary key references auth.users(id) on delete cascade
);
alter table stock_v2.balance_detail_editor enable row level security;
revoke all on stock_v2.balance_detail_editor from public,anon,authenticated;
create function stock_v2.can_edit_balance_details(actor uuid) returns boolean language sql stable
security invoker set search_path='' as $$
 select coalesce((stock_v2.workflow_access(actor)->>'is_admin')::boolean,false)
 or (coalesce((stock_v2.workflow_access(actor)->>'is_stock')::boolean,false)
 and exists(select from stock_v2.balance_detail_editor e where e.user_id=actor))
$$;
create function stock_v2.save_balance_details(actor uuid,operation uuid,p jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare product stock_v2.item; version_before integer; old_rows jsonb; rows jsonb:=p->'actives';
 unit text:=p->>'base_unit'; foliar boolean:=(p->>'is_foliar')::boolean; concentration_unit text;
 is_chemical boolean; is_fertilizer boolean; a jsonb; result jsonb;
begin
 if not stock_v2.can_edit_balance_details(actor) then raise exception 'Stock balance editing permission required';end if;
 if jsonb_typeof(p) is distinct from 'object' or (p-array['item_code','base_unit','is_foliar','actives','version'])<>'{}' then raise exception 'Only product unit and ingredient details may be edited here';end if;
 select * into strict product from stock_v2.item where item_code=p->>'item_code' for update;
 select coalesce((select m.version from stock_v2.product_metadata m where m.item_id=product.item_id),0) into version_before;
 if version_before is distinct from (p->>'version')::integer then raise exception 'This product has changed. Reopen its details before saving.';end if;
 is_chemical:=lower(trim(product.input_type)) in ('chemical','chemicals');
 is_fertilizer:=lower(trim(product.input_type)) in ('fertilizer','fertilizers','fertiliser','fertilisers');
 if not coalesce(is_chemical or is_fertilizer,false) or unit is null or unit not in ('Kgs','Lts') or foliar is null or (foliar and not is_fertilizer) then raise exception 'Select a chemical or fertilizer and a unit of Kgs or Lts';end if;
 concentration_unit:=case unit when 'Kgs' then 'g/kg' else 'g/L' end;
 if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows)>20 or (not is_chemical and not foliar and jsonb_array_length(rows)>0) then raise exception 'Active ingredients apply to chemicals and foliar fertilizers';end if;
 for a in select value from jsonb_array_elements(rows) loop
  if length(trim(coalesce(a->>'name',''))) not between 1 and 150 or jsonb_typeof(a->'amount') is distinct from 'number'
     or (a->>'amount')::numeric<=0 or a->>'unit' is distinct from concentration_unit then raise exception 'Enter an ingredient name and positive concentration in the product unit';end if;
 end loop;
 if (select count(distinct lower(trim(z->>'name'))) from jsonb_array_elements(rows) z)<>jsonb_array_length(rows) then raise exception 'Each active ingredient must be unique';end if;
 select coalesce(jsonb_agg(jsonb_build_object('name',active_name,'amount',concentration,'unit',ai.concentration_unit) order by id),'[]') into old_rows
 from stock_v2.item_active_ingredient ai where ai.item_id=product.item_id;
 update stock_v2.item set base_unit=unit,is_foliar=foliar,active_ingredient=(select string_agg(trim(z->>'name'),' + ' order by n) from jsonb_array_elements(rows) with ordinality t(z,n))
 where item_id=product.item_id;
 delete from stock_v2.item_active_ingredient where item_id=product.item_id;
 insert into stock_v2.item_active_ingredient(item_id,active_name,concentration,concentration_unit,updated_by)
 select product.item_id,trim(z->>'name'),(z->>'amount')::numeric,concentration_unit,actor from jsonb_array_elements(rows) z;
 insert into stock_v2.product_metadata(item_id,version) values(product.item_id,1) on conflict(item_id) do update set version=stock_v2.product_metadata.version+1;
 result:=jsonb_build_object('item_code',product.item_code,'base_unit',unit,'is_foliar',foliar,'actives',rows,'version',version_before+1);
 insert into stock_v2.product_audit(item_id,actor,operation_id,old_values,new_values) values(product.item_id,actor,operation,
 jsonb_build_object('base_unit',product.base_unit,'is_foliar',product.is_foliar,'actives',old_rows,'version',version_before),result);
 insert into stock_v2.item_active_ingredient_audit(item_id,actor,old_ingredients,new_ingredients) values(product.item_id,actor,old_rows,rows);
 return jsonb_build_object('product',result);
end $$;
revoke all on function stock_v2.can_edit_balance_details(uuid),stock_v2.save_balance_details(uuid,uuid,jsonb) from public,anon,authenticated;
