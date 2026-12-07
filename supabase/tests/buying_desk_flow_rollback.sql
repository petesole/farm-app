-- Run in FarmingMain with existing Buyer, Admin, Driver, a priced Job Card part and eligible stock.
-- Each scenario rolls back all records. PostgreSQL sequences may advance.

-- Direct Order, role permissions, five approved, two issued and paid without collection.
begin;
do $test$
declare buyer uuid;adm uuid;driver uuid; doc uuid:=gen_random_uuid(); state jsonb; good text; vendor text; payment jsonb; trip jsonb; issued jsonb; lid bigint; rejected boolean:=false;
begin
 select user_id into strict buyer from public.app_user_role where role_name='buyer' limit 1;
 select user_id into strict adm from public.app_user_role where role_name='admin' limit 1;
 select user_id into strict driver from public.app_user_role where role_name='driver' limit 1;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 state:=public.jspl_buying_desk('snapshot');good:=state->'items'->0->>'id';vendor:=state->'suppliers'->0->>'id';
 perform public.jspl_buying_desk('direct',jsonb_build_object('id',doc,'owner','JS','date',current_date,'supplier',vendor,'lines',jsonb_build_array(jsonb_build_object('item_code',good,'quantity',5,'unit_price',10)),'submit',true),gen_random_uuid());
 begin perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',doc,'version',1),gen_random_uuid());exception when others then rejected:=sqlerrm like '%Admin%';end;
 if not rejected then raise exception 'Buyer permission check failed';end if;
 perform set_config('request.jwt.claim.sub',adm::text,true);
 perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',doc,'version',(select version from stock_v2.approval_document where id=doc)),gen_random_uuid());
 trip:=public.jspl_buying_desk('new_trip',jsonb_build_object('driver',driver,'date',current_date),gen_random_uuid());
 issued:=public.jspl_buying_desk('issue_po',jsonb_build_object('date',current_date,'terms','On collection','basis','Cash','contract',(state->'contracts'->0->>'id')::bigint,'trip',trip->'id','lines',jsonb_build_array(jsonb_build_object('bo',doc,'position',1,'quantity',2))),gen_random_uuid());
 select order_line_id into strict lid from buying_desk.issue_line where bo_id=doc;
 if (select available from buying_desk.bo_line where id=doc)<>3 or (select ordered_quantity from stock_v2.order_line where order_line_id=lid)<>2 then raise exception 'Incorrect split';end if;
 perform public.jspl_buying_desk('return_trip',jsonb_build_object('trip',trip->'id','version',(select plan_version from stock_v2.town_trip where id=(trip->>'id')::uuid),'lines',jsonb_build_array(jsonb_build_object('line',lid,'quantity',0)),'repairs','[]'::jsonb,'payments',jsonb_build_array(jsonb_build_object('po',issued->'po','amount',20))),gen_random_uuid());
 if not exists(select from buying_desk.po_line where id=lid and paid=20 and collected=0 and received=0 and to_collect=2) then raise exception 'Payment / collection mismatch';end if;
end $test$;rollback;

-- An unpaid shortfall returns to the original BO.
begin;
do $test$
declare buyer uuid;adm uuid;driver uuid; doc uuid:=gen_random_uuid(); state jsonb; good text; vendor text; payment jsonb; trip jsonb; issued jsonb; lid bigint; rejected boolean:=false;
begin
 select user_id into strict buyer from public.app_user_role where role_name='buyer' limit 1;
 select user_id into strict adm from public.app_user_role where role_name='admin' limit 1;
 select user_id into strict driver from public.app_user_role where role_name='driver' limit 1;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 state:=public.jspl_buying_desk('snapshot');good:=state->'items'->0->>'id';vendor:=state->'suppliers'->0->>'id';
 perform public.jspl_buying_desk('direct',jsonb_build_object('id',doc,'owner','JS','date',current_date,'supplier',vendor,'lines',jsonb_build_array(jsonb_build_object('item_code',good,'quantity',5,'unit_price',10)),'submit',true),gen_random_uuid());
 begin perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',doc,'version',1),gen_random_uuid());exception when others then rejected:=sqlerrm like '%Admin%';end;
 if not rejected then raise exception 'Buyer permission check failed';end if;
 perform set_config('request.jwt.claim.sub',adm::text,true);
 perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',doc,'version',(select version from stock_v2.approval_document where id=doc)),gen_random_uuid());
 trip:=public.jspl_buying_desk('new_trip',jsonb_build_object('driver',driver,'date',current_date),gen_random_uuid());
 issued:=public.jspl_buying_desk('issue_po',jsonb_build_object('date',current_date,'terms','On collection','basis','Cash','contract',(state->'contracts'->0->>'id')::bigint,'trip',trip->'id','lines',jsonb_build_array(jsonb_build_object('bo',doc,'position',1,'quantity',2))),gen_random_uuid());
 select order_line_id into strict lid from buying_desk.issue_line where bo_id=doc;
 if (select available from buying_desk.bo_line where id=doc)<>3 or (select ordered_quantity from stock_v2.order_line where order_line_id=lid)<>2 then raise exception 'Incorrect split';end if;
 perform public.jspl_buying_desk('return_trip',jsonb_build_object('trip',trip->'id','version',(select plan_version from stock_v2.town_trip where id=(trip->>'id')::uuid),'lines',jsonb_build_array(jsonb_build_object('line',lid,'quantity',1,'shortfall','release','reason','Supplier shortage')),'repairs','[]'::jsonb,'payments',jsonb_build_array(jsonb_build_object('po',issued->'po','amount',10))),gen_random_uuid());
 if not exists(select from buying_desk.po_line where id=lid and paid=10 and collected=1 and received=0 and to_collect=0 and released=1) then raise exception 'Payment / collection mismatch';end if;
if (select available from buying_desk.bo_line where id=doc)<>4 then raise exception 'Unpaid shortfall missing from BO';end if;
end $test$;rollback;

-- Two supplier POs cover one Job Card without releasing duplicate demand.
begin;
do $j$
declare u uuid; buyer uuid; r stock_v2.job_requirements; b uuid; refno bigint; result jsonb; denied boolean; newjob uuid:=gen_random_uuid(); newpart bigint; oldjob stock_v2.job_card; orig stock_v2.job_card_part;
begin
 select user_id into u from public.app_user_role where role_name='admin' limit 1;
 select user_id into buyer from public.app_user_role where role_name='buyer' limit 1;
 select * into strict orig from stock_v2.job_card_part where unit_price is not null and price_supplier_id is not null limit 1;
 select * into strict oldjob from stock_v2.job_card where id=orig.job_id;
 insert into stock_v2.job_card(id,vehicle_id,work_description,requested_by,card_type,tracecode_id,transaction_date,owner_company_id,farm_id)
 values(newjob,oldjob.vehicle_id,'Rollback verification',buyer,oldjob.card_type,oldjob.tracecode_id,current_date,oldjob.owner_company_id,oldjob.farm_id);
 insert into stock_v2.job_card_part(job_id,owner_id,item_id,requested_quantity,category_id,unit_price,price_supplier_id,sourcing_supplier_id,line_purpose)
 values(newjob,orig.owner_id,orig.item_id,5,orig.category_id,orig.unit_price,orig.price_supplier_id,orig.price_supplier_id,orig.line_purpose) returning id into newpart;
 select * into strict r from stock_v2.job_requirements where part_id=newpart;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 result:=public.jspl_buying_desk('submit_jobs',jsonb_build_object('date',current_date,'lines',jsonb_build_array(jsonb_build_object('key',r.key,'quantity',5,'owner',replace(r.owner_code,'TEST_',''),'supplier_id',r.supplier_id,'unit_price',r.unit_price))),gen_random_uuid());
 refno:=(result->'requests'->>0)::bigint;select id into strict b from stock_v2.approval_document where request_number=refno;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',b,'version',(select version from stock_v2.approval_document where id=b)),gen_random_uuid());
 perform public.jspl_buying_desk('issue_po',jsonb_build_object('date',current_date,'basis','Account','terms','30 days','lines',jsonb_build_array(jsonb_build_object('bo',b,'position',1,'quantity',2))),gen_random_uuid());
 if (select available from buying_desk.bo_line where id=b)<>3 or (select remaining from stock_v2.job_requirements where part_id=newpart)<>0 then raise exception 'Duplicate/released Job Card reservation';end if;
 perform public.jspl_buying_desk('issue_po',jsonb_build_object('date',current_date,'basis','Cash','terms','On collection','lines',jsonb_build_array(jsonb_build_object('bo',b,'position',1,'quantity',3))),gen_random_uuid());
 if (select available from buying_desk.bo_line where id=b)<>0 or (select count(distinct po_id) from buying_desk.issue_line where bo_id=b)<>2 then raise exception 'Second PO failed';end if;
end $j$;rollback;

-- A repair can return on a delivery note before its invoice.
begin;
do $j$
declare u uuid; buyer uuid; r stock_v2.job_requirements; b uuid; refno bigint; result jsonb; denied boolean; newjob uuid:=gen_random_uuid(); newpart bigint; oldjob stock_v2.job_card; orig stock_v2.job_card_part;
begin
 select user_id into u from public.app_user_role where role_name='admin' limit 1;
 select user_id into buyer from public.app_user_role where role_name='buyer' limit 1;
 select * into strict orig from stock_v2.job_card_part where unit_price is not null and price_supplier_id is not null limit 1;
 select * into strict oldjob from stock_v2.job_card where id=orig.job_id;
 insert into stock_v2.job_card(id,vehicle_id,work_description,requested_by,card_type,tracecode_id,transaction_date,owner_company_id,farm_id)
 values(newjob,oldjob.vehicle_id,'Rollback verification',buyer,oldjob.card_type,oldjob.tracecode_id,current_date,oldjob.owner_company_id,oldjob.farm_id);
 insert into stock_v2.job_supplier_line(job_id,kind,ref,category_id,description,quantity,supplier_id,sent_on,unit_price,quote_ref,quote_work,created_by) values(newjob,'repair','CHECK-'||gen_random_uuid(),orig.category_id,'Repair verification',1,orig.price_supplier_id,current_date,20,'Q-1','Service',buyer) returning id into newpart;
 select * into strict r from stock_v2.job_requirements where supplier_line_id=newpart;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 result:=public.jspl_buying_desk('submit_jobs',jsonb_build_object('date',current_date,'lines',jsonb_build_array(jsonb_build_object('key',r.key,'quantity',1,'owner','JS','supplier_id',r.supplier_id,'unit_price',20))),gen_random_uuid());
 select id into strict b from stock_v2.approval_document where request_number=(result->'requests'->>0)::bigint;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',b,'version',(select version from stock_v2.approval_document where id=b)),gen_random_uuid());
 result:=public.jspl_buying_desk('issue_po',jsonb_build_object('date',current_date,'basis','Cash','terms','On return','lines',jsonb_build_array(jsonb_build_object('bo',b,'position',1,'quantity',1))),gen_random_uuid());
 refno:=(select order_line_id from buying_desk.issue_line where bo_id=b);
 result:=public.jspl_buying_desk('job_note_receive',jsonb_build_object('order_id',result->'po','date',current_date,'delivery_note','DN-'||b,'lines',jsonb_build_array(jsonb_build_object('order_line_id',refno,'quantity',1))),gen_random_uuid());
 if (select received_quantity from stock_v2.order_line where order_line_id=refno)<>0 then raise exception 'Stock updated before Admin review';end if;
 perform stock_v2.job_delivery_command(u,'verify',jsonb_build_object('receipt_id',result->'id'));
 if not exists(select from buying_desk.unbilled_job_note where line=refno and available=1) or not exists(select from stock_v2.job_supplier_line where id=newpart and returned_on=current_date) then raise exception 'Missing verified repair D Note';end if;
 result:=public.jspl_buying_desk('job_note_invoice',jsonb_build_object('invoice','INV-'||b,'date',current_date,'lines',jsonb_build_array(jsonb_build_object('receipt',result->'id','line',refno,'quantity',1,'price',20))),gen_random_uuid());
 if exists(select from buying_desk.unbilled_job_note where line=refno) or not exists(select from stock_v2.accounting_grv_line where grv_id=(result->>'grv')::bigint and job_order_line_id=refno and invoice_unit_price=20) then raise exception 'Invoice mismatch';end if;
end $j$;rollback;

-- A request to move a reservation requires an Admin decision.
begin;
do $j$
declare u uuid; buyer uuid; r stock_v2.job_requirements; b uuid; refno bigint; result jsonb; denied boolean; newjob uuid:=gen_random_uuid(); newpart bigint; oldjob stock_v2.job_card; orig stock_v2.job_card_part; other uuid:=gen_random_uuid(); secondpart bigint; iid bigint; oid bigint; moved uuid;
begin
 select user_id into u from public.app_user_role where role_name='admin' limit 1;
 select user_id into buyer from public.app_user_role where role_name='buyer' limit 1;
 select * into strict orig from stock_v2.job_card_part where unit_price is not null and price_supplier_id is not null limit 1;
 select * into strict oldjob from stock_v2.job_card where id=orig.job_id;
 insert into stock_v2.job_card(id,vehicle_id,work_description,requested_by,card_type,tracecode_id,transaction_date,owner_company_id,farm_id)
 values(newjob,oldjob.vehicle_id,'Rollback verification',buyer,oldjob.card_type,oldjob.tracecode_id,current_date,oldjob.owner_company_id,oldjob.farm_id);

 select bal.item_id,bal.owner_id into strict iid,oid from stock_v2.quantity_balance bal join stock_v2.issue_company c using(owner_id) join stock_v2.location l using(location_id) join stock_v2.item i using(item_id)
 where c.enabled and l.location_code='TEST_WH' and i.active and not i.buying_direct_expense and not stock_v2.po_without_job_card(i) and stock_v2.equipment_issue_kind(i.item_id) is null and stock_v2.available_after_job_reservations(bal.owner_id,bal.item_id,bal.location_id)>=1 limit 1;
 insert into stock_v2.buying_item_category(item_id,category_id) values(iid,orig.category_id) on conflict do nothing;
 insert into stock_v2.job_card(id,vehicle_id,work_description,requested_by,card_type,tracecode_id,transaction_date,owner_company_id,farm_id)
 values(other,oldjob.vehicle_id,'Rollback transfer',buyer,oldjob.card_type,oldjob.tracecode_id,current_date,oldjob.owner_company_id,oldjob.farm_id);
 insert into stock_v2.job_card_part(job_id,owner_id,item_id,requested_quantity,category_id,line_purpose) values(newjob,oid,iid,1,orig.category_id,orig.line_purpose) returning id into newpart;
 insert into stock_v2.job_card_part(job_id,owner_id,item_id,requested_quantity,category_id,line_purpose) values(other,oid,iid,1,orig.category_id,orig.line_purpose) returning id into secondpart;
 insert into stock_v2.job_part_reservation_event(id,part_id,quantity_delta,actor) values(gen_random_uuid(),newpart,1,u);
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 result:=public.jspl_buying_desk('request_move',jsonb_build_object('source',newpart,'target',secondpart,'quantity',1),gen_random_uuid());moved:=(result->>'id')::uuid;
 if (select quantity from stock_v2.job_part_reserved where part_id=secondpart)<>0 then raise exception 'Stock moved before approval';end if;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform public.jspl_buying_desk('approve_move',jsonb_build_object('id',moved),gen_random_uuid());
 if (select quantity from stock_v2.job_part_reserved where part_id=secondpart)<>1 or (select quantity from stock_v2.job_part_reserved where part_id=newpart)<>0 then raise exception 'Reservation transfer mismatch';end if;
end $j$; rollback;
