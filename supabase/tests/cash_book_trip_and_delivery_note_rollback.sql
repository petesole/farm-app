-- Check all three cash sources and the later supplier invoice. All fixtures roll back.
begin;
create function pg_temp.check_trip_cash(funding text) returns void language plpgsql as $test$
declare buyer uuid;adm uuid;driver uuid; doc uuid:=gen_random_uuid(); state jsonb; good text; vendor text; payment jsonb; trip jsonb; issued jsonb; lid bigint; rejected boolean:=false; acct uuid:=gen_random_uuid(); entry uuid:=gen_random_uuid(); op uuid:=gen_random_uuid(); payload jsonb; refund jsonb:='[]';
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
 insert into cash_book.account(id,name,currency,opening_date,opening_balance,created_by) values(acct,'Trip cash check '||acct,'USD',current_date,200,adm);
 if funding='advance' then
   insert into cash_book.entry(id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,status,created_by,decided_by,decided_at)
   values(entry,'payment','USD',acct,100,current_date,current_date,'Advance','Trip advance','Driver','confirmed',adm,adm,now());
   insert into cash_book.trip_advance values(entry,(trip->>'id')::uuid,acct,100);
   refund:=jsonb_build_array(jsonb_build_object('advance',entry,'amount',80));
 elsif funding='payment' then
   perform public.cash_book_reconcile('quick',jsonb_build_object('account',acct,'date',current_date,'amount',100,'description','Town cash'),entry);
 else entry:=acct;end if;
 perform public.cash_book_trip('funds',jsonb_build_object('trip',trip->'id'));
 payload:=jsonb_build_object('trip',trip->'id','version',(select plan_version from stock_v2.town_trip where id=(trip->>'id')::uuid),
  'cash_date',current_date,'lines',jsonb_build_array(jsonb_build_object('line',lid,'quantity',0)),'repairs','[]'::jsonb,'returns',refund,
  'payments',jsonb_build_array(jsonb_build_object('po',issued->'po','amount',20,'cash',20,'funding',funding,'fund_id',entry)));
 perform public.cash_book_trip('return',payload,op);
 perform public.cash_book_trip('return',payload,op);
 if (select balance from cash_book.account_balance where id=acct)<>(case when funding='payment' then 100 else 180 end) then raise exception 'Incorrect town cash balance';end if;
 if funding='payment' and (select remaining from cash_book.linkable_payment where id=entry)<>80 then raise exception 'Quick cash still available twice';end if;
 if funding='advance' and not exists(select from cash_book.trip_settlement where advance_id=entry and spend=20 and cash_returned=80) then raise exception 'Advance incorrectly reconciled';end if;
 if not exists(select from buying_desk.po_line where id=lid and paid=20 and collected=0 and received=0 and to_collect=2) then raise exception 'Payment / collection mismatch';end if;
end $test$;
select pg_temp.check_trip_cash('advance'),pg_temp.check_trip_cash('payment'),pg_temp.check_trip_cash('account');
rollback;

begin;
do $j$
declare acct uuid:=gen_random_uuid(); qc uuid:=gen_random_uuid(); u uuid; buyer uuid; r stock_v2.job_requirements; b uuid; refno bigint; result jsonb; denied boolean; newjob uuid:=gen_random_uuid(); newpart bigint; oldjob stock_v2.job_card; orig stock_v2.job_card_part;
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
 insert into cash_book.account(id,name,currency,opening_date,opening_balance,created_by) values(acct,'D Note rollback '||acct,'USD',current_date,100,u);
 perform public.cash_book_reconcile('quick',jsonb_build_object('account',acct,'date',current_date,'amount',20,'description','Repair payment'),qc);
 perform public.cash_book_reconcile('link',jsonb_build_object('target_kind','job_note','source',result->'id','entry',qc,'amount',15),gen_random_uuid());
 result:=public.jspl_buying_desk('job_note_invoice',jsonb_build_object('invoice','INV-'||b,'date',current_date,'lines',jsonb_build_array(jsonb_build_object('receipt',result->'id','line',refno,'quantity',1,'price',20))),gen_random_uuid());
 if exists(select from buying_desk.unbilled_job_note where line=refno) or not exists(select from stock_v2.accounting_grv_line where grv_id=(result->>'grv')::bigint and job_order_line_id=refno and invoice_unit_price=20) then raise exception 'Invoice mismatch';end if;
 set constraints all immediate;
 if not exists(select from cash_book.verified_invoice_balance where id=(result->>'grv')::bigint and paid=15 and available=5) then raise exception 'D Note payment not carried onto invoice';end if;
 if (select balance from cash_book.account_balance where id=acct)<>80 or (select count(*) from cash_book.entry where account_id=acct)<>1 then raise exception 'Invoice charged cash twice';end if;
 perform public.cash_book_reconcile('link',jsonb_build_object('target_kind','invoice','source',result->'grv','entry',qc,'amount',5),gen_random_uuid());
 if not exists(select from cash_book.verified_invoice_balance where id=(result->>'grv')::bigint and paid=20 and available=0) then raise exception 'Invoice not settled';end if;
end $j$;
select 'Delivery note, later invoice and cash balance passed' result;
rollback;
