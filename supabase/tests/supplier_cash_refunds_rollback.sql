-- All cash, credit and invoice records used below are rolled back.
begin;
do $test$
declare
 admin_id uuid; buyer uuid; account_id uuid:=gen_random_uuid(); zig uuid:=gen_random_uuid(); owner_id bigint;
 op uuid:=gen_random_uuid(); earlier uuid:=gen_random_uuid(); linked uuid:=gen_random_uuid(); alternate uuid:=gen_random_uuid();
 note bigint; other_note bigint; invoice bigint; vendor text:='Supplier refund check '||op; day date:=current_date;
 p jsonb; result jsonb; snapshot jsonb; forbidden boolean; old_cash numeric;
begin
 select user_id into strict admin_id from public.app_user_role where lower(role_name)='admin' limit 1;
 select user_id into strict buyer from public.app_user_role where lower(role_name)='buyer' limit 1;
 select o.owner_id into strict owner_id from stock_v2.owner o where owner_code='TEST_JS';
 perform set_config('request.jwt.claim.sub',admin_id::text,true);
 insert into cash_book.account(id,name,currency,opening_date,opening_balance,created_by)
 values(account_id,'Refund USD '||op,'USD',day,0,admin_id),(zig,'Refund ZiG '||op,'ZiG',day,0,admin_id);
 insert into stock_v2.supplier_credit_note(supplier_name,credit_note_number,credit_note_date,total_amount,owner_code,created_by)
 values(vendor,'CN-HS',day,100,'JS',admin_id) returning credit_id into note;
 insert into stock_v2.supplier_credit_note(supplier_name,credit_note_number,credit_note_date,total_amount,owner_code,created_by)
 values(vendor,'CN-AO',day,50,'AO',admin_id) returning credit_id into other_note;
 insert into stock_v2.accounting_grv(owner_id,supplier_name,invoice_number,invoice_date)
 values(owner_id,vendor,'REFUND-INV-'||op,day) returning id into invoice;
 insert into cash_book.supplier_credit_application(id,credit_id,grv_id,currency,amount,applied_by)
 values(gen_random_uuid(),note,invoice,'USD',20,admin_id);
 p:=jsonb_build_object('credit',note::text,'account',account_id,'amount','35.00','date',day,'reference','Supplier cash receipt');
 result:=public.cash_book_reconcile('refund',p,op);
 if result is distinct from public.cash_book_reconcile('refund',p,op) then raise exception 'Retry did not recover saved receipt';end if;
 if (select balance from cash_book.account_balance b where b.id=account_id)<>35
   or (select remaining from cash_book.supplier_credit_balance where credit_id=note)<>45 then raise exception 'Incorrect receipt or unused credit';end if;
 begin
   perform public.cash_book_reconcile('refund',p||jsonb_build_object('account',zig),gen_random_uuid());
   raise exception 'Wrong currency accepted' using errcode='23514';
 exception when raise_exception then if sqlerrm not like '%same credit currency%' then raise;end if;end;
 if (select balance from cash_book.account_balance b where b.id=zig)<>0 then raise exception 'Failed refund moved cash';end if;
 begin
   insert into cash_book.supplier_credit_application(id,credit_id,grv_id,currency,amount,applied_by) values(gen_random_uuid(),note,invoice,'USD',46,admin_id);
   raise exception 'Refund used again against an invoice' using errcode='23514';
 exception when raise_exception then if sqlerrm not like 'Amount exceeds the unused%' then raise;end if;end;
 perform public.cash_book_reconcile('post',jsonb_build_object('kind','receipt','account',account_id,'payee',vendor,'date',day,'reference','Earlier receipt','description','Cash received','amount',40),earlier);
 p:=jsonb_build_object('credit',note,'entry',earlier,'amount',30);
 perform public.cash_book_reconcile('link_refund',p,linked);
 perform public.cash_book_reconcile('link_refund',p,linked);
 if (select balance from cash_book.account_balance b where b.id=account_id)<>75
   or (select remaining from cash_book.supplier_credit_balance where credit_id=note)<>15 then raise exception 'Matching existing receipt changed cash or repeated link';end if;
 begin
   perform public.cash_book_reconcile('link_refund',p||'{"amount":11}',gen_random_uuid());
   raise exception 'Receipt linked twice' using errcode='23514';
 exception when raise_exception then if sqlerrm not like 'Amount exceeds the unmatched%' then raise;end if;end;
 begin
   perform public.cash_book_reconcile('link_refund',p||jsonb_build_object('credit',other_note,'amount',5),gen_random_uuid());
   raise exception 'Mixed companies on one cash receipt' using errcode='23514';
 exception when raise_exception then if sqlerrm not like 'This receipt is already linked to another%' then raise;end if;end;
 perform public.cash_book_reconcile('post',jsonb_build_object('kind','receipt','account',account_id,'payee','Other supplier','date',day,'reference','Other cash','description','Cash received','amount',10),alternate);
 begin
   perform public.cash_book_reconcile('link_refund',p||jsonb_build_object('entry',alternate,'amount',5),gen_random_uuid());
   raise exception 'Other supplier accepted' using errcode='23514';
 exception when raise_exception then if sqlerrm not like 'Choose a confirmed Cash In receipt%' then raise;end if;end;
 select balance into old_cash from cash_book.account_balance b where b.id=account_id;
 perform public.cash_book_reconcile('unlink_refund',jsonb_build_object('link',linked,'reason','Wrong note'),gen_random_uuid());
 if (select balance from cash_book.account_balance b where b.id=account_id)<>old_cash
   or (select remaining from cash_book.supplier_credit_balance where credit_id=note)<>45 then raise exception 'Incorrect correction';end if;
 insert into cash_book.entry(id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,status,reversal_of,created_by,decided_by,decided_at)
 select gen_random_uuid(),kind,currency,e.account_id,amount,day,day,'Refund reversal','Cash receipt reversed',counterparty,'confirmed',e.id,admin_id,admin_id,now()
 from cash_book.entry e where id=op;
 if (select remaining from cash_book.supplier_credit_balance where credit_id=note)<>80
 or (select balance from cash_book.account_balance b where b.id=account_id)<>old_cash-35 then raise exception 'Reversal did not restore cash and credit';end if;
 insert into cash_book.supplier_credit_application(id,credit_id,grv_id,currency,amount,applied_by)
 values(gen_random_uuid(),note,invoice,'USD',80,admin_id);
 begin
   perform public.cash_book_reconcile('refund',jsonb_build_object('credit',note,'account',account_id,'amount',1,'date',day),gen_random_uuid());
   raise exception 'Exhausted credit refunded' using errcode='23514';
 exception when raise_exception then if sqlerrm not like 'Amount exceeds the unused%' then raise;end if;end;
 snapshot:=public.cash_book_reconcile('snapshot');
 if exists(select from jsonb_array_elements(snapshot->'credits') c where c->>'credit_id'=note::text) then raise exception 'Fully used credit offered';end if;
 perform set_config('request.jwt.claim.sub',buyer::text,true);
 snapshot:=public.jspl_buying_desk('credit_settlement',jsonb_build_object('credit',note));
 if (snapshot->>'remaining')::numeric<>0 or (snapshot->>'invoiced')::numeric<>100 or jsonb_array_length(snapshot->'receipts')<>2 then raise exception 'Buying credit history incorrect';end if;
 begin
   perform public.cash_book_reconcile('refund',p,gen_random_uuid());raise exception 'Buyer posted cash' using errcode='23514';
 exception when insufficient_privilege then null;end;
end $test$;
rollback;
