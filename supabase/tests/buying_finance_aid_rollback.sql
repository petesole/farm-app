-- Exercise the real Buying commands with rollback-only data on FarmingMain.
begin;
do $test$
declare buyer uuid; admin_id uuid; doc uuid:=gen_random_uuid(); ao_doc uuid:=gen_random_uuid(); snapshot jsonb;
 draft jsonb; issue jsonb; paper jsonb:='{"finance_aid":true,"requisition_no":"00A-1842"}'; funded jsonb:='{"finance_aid":true,"requisition_no":null}';
 standard jsonb:='{"finance_aid":false,"requisition_no":null}'; result jsonb; count_po int; op uuid:=gen_random_uuid();
begin
 select user_id into strict buyer from public.app_user_role where role_name='buyer' limit 1;
 select user_id into strict admin_id from public.app_user_role where role_name='admin' limit 1;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 snapshot:=public.jspl_buying_desk('snapshot');
 draft:=jsonb_build_object('id',doc,'owner','JS','date',current_date,'supplier',snapshot->'suppliers'->0->>'id',
   'lines',jsonb_build_array(jsonb_build_object('item_code',snapshot->'items'->0->>'id','quantity',100,'unit_price',10)),'submit',true);
 begin
   perform public.jspl_buying_desk('direct',draft||jsonb_build_object('id',ao_doc,'owner','AO','funding',paper),gen_random_uuid());
   raise exception 'AO finance accepted';
 exception when others then if sqlerrm not like '%HS orders only%' then raise;end if;end;
 if exists(select from buying_desk.bo where document_id=ao_doc) then raise exception 'Failed submission created a BO';end if;
 perform public.jspl_buying_desk('direct',draft||jsonb_build_object('id',ao_doc,'owner','AO','funding',standard),gen_random_uuid());
 perform public.jspl_buying_desk('direct',draft||jsonb_build_object('funding',funded,'supplier',null),gen_random_uuid());
 perform set_config('request.jwt.claim.sub',admin_id::text,true);
 perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',doc,'version',(select version from stock_v2.approval_document where id=doc)),gen_random_uuid());
 issue:=jsonb_build_object('date',current_date,'terms','Finance Aid growing account','collection_supplier',snapshot->'suppliers'->0->>'id','basis','Account','contract',snapshot->'contracts'->0->>'id',
   'lines',jsonb_build_array(jsonb_build_object('bo',doc,'position',1,'quantity',40)));
 begin perform public.jspl_buying_desk('issue_po',issue,gen_random_uuid());raise exception 'Missing reference accepted';
 exception when others then if sqlerrm not like '%paper requisition%' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 perform public.jspl_buying_desk('bo_funding',jsonb_build_object('id',doc,'version',(select version from stock_v2.approval_document where id=doc),'previous',funded,'funding',paper),gen_random_uuid());
 perform set_config('request.jwt.claim.sub',admin_id::text,true);
 begin perform public.jspl_buying_desk('issue_po',issue||'{"basis":"Cash"}',gen_random_uuid());raise exception 'Cash allowed';
 exception when others then if sqlerrm not like '%Account terms%' then raise;end if;end;
 result:=public.jspl_buying_desk('issue_po',issue,op);perform public.jspl_buying_desk('issue_po',issue,op);
 snapshot:=public.jspl_buying_desk('snapshot');
 if not exists(select from jsonb_array_elements(snapshot->'bos') b where b->>'id'=doc::text and b->>'owner'='JS' and b->>'requisition_no'='00A-1842'
   and (b->>'available')::numeric=60 and (b->>'awaiting_receipt')::numeric=40) then raise exception 'Incorrect split BO';end if;
 begin perform public.jspl_buying_desk('bo_funding',jsonb_build_object('id',doc,'version',(select version from stock_v2.approval_document where id=doc),'previous',paper,'funding',standard),gen_random_uuid());
   raise exception 'Issued reference changed';
 exception when others then if sqlerrm not like '%locked%' then raise;end if;end;
 issue:=jsonb_set(issue,'{collection_supplier}',coalesce(snapshot->'suppliers'->1->'id',snapshot->'suppliers'->0->'id'));
 perform public.jspl_buying_desk('issue_po',jsonb_set(issue,'{lines,0,quantity}','60'::jsonb),gen_random_uuid());
 snapshot:=public.jspl_buying_desk('snapshot');
 select count(distinct x->>'po') into count_po from jsonb_array_elements(snapshot->'pos') x where x->>'bo_id'=doc::text
   and x->>'requisition_no'='00A-1842' and x->>'owner'='JS' and (x->>'finance_aid')::boolean;
 if not exists(select from jsonb_array_elements(snapshot->'pos') x where x->>'bo_id'=doc::text and (x->>'quantity')::numeric=60 and x->>'supplier'=issue->>'collection_supplier') then raise exception 'Collection merchant did not reach PO';end if;
 if count_po<>2 then raise exception 'Split POs lost their company or requisition';end if;
end $test$;
do $j$
declare u uuid; buyer uuid; r stock_v2.job_requirements; b uuid; refno bigint; result jsonb; denied boolean; newjob uuid:=gen_random_uuid(); newpart bigint; oldjob stock_v2.job_card; orig stock_v2.job_card_part;
begin
 select user_id into u from public.app_user_role where role_name='admin' limit 1;
 select user_id into buyer from public.app_user_role where role_name='buyer' limit 1;
 select * into strict orig from stock_v2.job_card_part where unit_price is not null and price_supplier_id is not null limit 1;
 select * into strict oldjob from stock_v2.job_card where card_type='asset' and owner_company_id in (select company_id from public.company where stock_owner_code='JS') limit 1;
 insert into stock_v2.job_card(id,vehicle_id,work_description,requested_by,card_type,tracecode_id,transaction_date,owner_company_id,farm_id)
 values(newjob,oldjob.vehicle_id,'Rollback verification',buyer,oldjob.card_type,oldjob.tracecode_id,current_date,oldjob.owner_company_id,oldjob.farm_id);
 insert into stock_v2.job_supplier_line(job_id,kind,ref,category_id,description,quantity,supplier_id,sent_on,unit_price,quote_ref,quote_work,created_by) values(newjob,'repair','CHECK-'||gen_random_uuid(),orig.category_id,'Repair verification',1,orig.price_supplier_id,current_date,20,'Q-1','Service',buyer) returning id into newpart;
 select * into strict r from stock_v2.job_requirements where supplier_line_id=newpart;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 result:=public.jspl_buying_desk('submit_jobs',jsonb_build_object('funding_groups',jsonb_build_array(jsonb_build_object('owner','JS','supplier_id',r.supplier_id,'funding',jsonb_build_object('finance_aid',true,'requisition_no','R-001'))),'date',current_date,'lines',jsonb_build_array(jsonb_build_object('key',r.key,'quantity',1,'owner','JS','supplier_id',r.supplier_id,'unit_price',20))),gen_random_uuid());
 select id into strict b from stock_v2.approval_document where request_number=(result->'requests'->>0)::bigint;
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform public.jspl_buying_desk('approve_bo',jsonb_build_object('id',b,'version',(select version from stock_v2.approval_document where id=b)),gen_random_uuid());
 result:=public.jspl_buying_desk('issue_po',jsonb_build_object('date',current_date,'basis','Account','terms','On return','lines',jsonb_build_array(jsonb_build_object('bo',b,'position',1,'quantity',1))),gen_random_uuid());
 refno:=(select order_line_id from buying_desk.issue_line where bo_id=b);
 result:=public.jspl_buying_desk('job_note_receive',jsonb_build_object('order_id',result->'po','date',current_date,'delivery_note','DN-'||b,'lines',jsonb_build_array(jsonb_build_object('order_line_id',refno,'quantity',1))),gen_random_uuid());
 if (select received_quantity from stock_v2.order_line where order_line_id=refno)<>0 then raise exception 'Stock updated before Admin review';end if;
 perform stock_v2.job_delivery_command(u,'verify',jsonb_build_object('receipt_id',result->'id'));
 if not exists(select from cash_book.payment_target where kind='job_note' and source=result->>'id' and requisitions @> array['R-001']) then raise exception 'Repair delivery note lost its requisition';end if;
 if not exists(select from buying_desk.unbilled_job_note where line=refno and available=1) or not exists(select from stock_v2.job_supplier_line where id=newpart and returned_on=current_date) then raise exception 'Missing verified repair D Note';end if;
 result:=public.jspl_buying_desk('job_note_invoice',jsonb_build_object('invoice','INV-'||b,'date',current_date,'lines',jsonb_build_array(jsonb_build_object('receipt',result->'id','line',refno,'quantity',1,'price',20))),gen_random_uuid());
 if exists(select from buying_desk.unbilled_job_note where line=refno) or not exists(select from stock_v2.accounting_grv_line where grv_id=(result->>'grv')::bigint and job_order_line_id=refno and invoice_unit_price=20) then raise exception 'Invoice mismatch';end if;
 if not exists(select from cash_book.payment_target where kind='invoice' and source=result->>'grv' and requisitions @> array['R-001']) then raise exception 'Repair invoice lost its requisition';end if;
end $j$;
select 'HS and AO, split POs, issued reference lock and financed repair through invoice passed' as result;
rollback;
