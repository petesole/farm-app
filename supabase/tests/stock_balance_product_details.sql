begin;
do $test$
declare actor uuid; other_user uuid; iid bigint; code text:='test-unit-'||gen_random_uuid(); p jsonb; denied boolean:=false; actual jsonb;
begin
 select user_id into strict actor from stock_v2.balance_detail_editor order by user_id limit 1;
 select user_id into strict other_user from public.app_user_role where lower(role_name)='driver' limit 1;
 insert into stock_v2.item(item_code,item_name,base_unit,input_type,input_category) values(code,'Stock unit check','UNVERIFIED','Fertilizer','Nutrient') returning item_id into iid;
 p:=jsonb_build_object('item_code',code,'version',0,'base_unit','Lts','is_foliar',true,'actives','[{"name":"Zinc","amount":100,"unit":"g/L"}]'::jsonb);
 begin perform stock_v2.save_balance_details(other_user,gen_random_uuid(),p);exception when others then denied:=true;end;if not denied then raise exception 'Driver changed a product';end if;
 perform stock_v2.save_balance_details(actor,gen_random_uuid(),p);
 if not exists(select from stock_v2.item i join stock_v2.item_active_ingredient a using(item_id) where i.item_id=iid and i.is_foliar and i.base_unit='Lts' and a.concentration=100 and a.concentration_unit='g/L' and a.updated_by=actor) then raise exception 'Foliar details not saved';end if;
 denied:=false;begin perform stock_v2.save_balance_details(actor,gen_random_uuid(),p);exception when others then denied:=true;end;if not denied then raise exception 'Stale save allowed';end if;
 p:=p||'{"version":1,"base_unit":"Kgs"}'::jsonb;
 denied:=false;begin perform stock_v2.save_balance_details(actor,gen_random_uuid(),p);exception when others then denied:=true;end;if not denied then raise exception 'Allowed mismatched concentration';end if;
 perform stock_v2.save_balance_details(actor,gen_random_uuid(),p||'{"actives":[{"name":"Zinc","amount":150,"unit":"g/kg"}]}'::jsonb);
 p:=p||'{"version":2,"is_foliar":false,"actives":[]}'::jsonb;
 denied:=false;begin perform stock_v2.save_balance_details(actor,gen_random_uuid(),p||'{"base_unit":"Unit"}'::jsonb);exception when others then denied:=true;end;if not denied then raise exception 'Invalid unit accepted';end if;
 denied:=false;begin perform stock_v2.save_balance_details(actor,gen_random_uuid(),p||'{"quantity":400}'::jsonb);exception when others then denied:=true;end;if not denied then raise exception 'Unexpected field accepted';end if;
 perform stock_v2.save_balance_details(actor,gen_random_uuid(),p);
 if exists(select from stock_v2.item_active_ingredient where item_id=iid) or exists(select from stock_v2.document_line where item_id=iid) then raise exception 'Unexpected ingredients or movement';end if;
 update stock_v2.item set input_type='Chemical' where item_id=iid;
 perform stock_v2.save_balance_details(actor,gen_random_uuid(),p||'{"version":3,"actives":[{"name":"Test compound","amount":100,"unit":"g/kg"}]}'::jsonb);
 if (select count(*) from stock_v2.product_audit where item_id=iid)<>4 then raise exception 'Audit missing';end if;
end $test$;
rollback;
