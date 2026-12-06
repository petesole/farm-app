-- Run as one transaction on FarmingMain. All test records are rolled back.
begin;
do $test$
declare admin_id uuid; acct uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); qc uuid:=gen_random_uuid();
 op uuid:=gen_random_uuid(); p jsonb; row_data jsonb; cost numeric; work_day date; result jsonb; rejected boolean;
begin
 select user_id into strict admin_id from public.app_user_role where lower(role_name)='admin' limit 1;
 perform set_config('request.jwt.claim.sub',admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
 select to_jsonb(r) into strict row_data from labour_payments.report_rows r where total_cost>=2 and unit_cost is not null
 and not exists(select from public.labour_payment_lines l where l.source_type=r.source_type and l.source_id::text=r.source_id)
 and not exists(select from cash_book.labour_payment_source c where c.active and c.source_type=r.source_type and c.source_id=r.source_id)
 order by r.labour_date desc limit 1;
 cost:=(row_data->>'total_cost')::numeric;work_day:=(row_data->>'labour_date')::date;
 insert into cash_book.account(id,name,currency,opening_date,opening_balance,created_by)
 values(acct,'Cash rollback '||acct,'USD',work_day-1,2*cost+100,admin_id);
 p:=jsonb_build_object('account',acct,'date',work_day-1,'description','Casual wages paid before request','amount',cost+10);
 result:=public.cash_book_reconcile('quick',p,qc);
 perform public.cash_book_reconcile('quick',p,qc);
 if (select balance from cash_book.account_balance where id=acct)<>cost+90 then raise exception 'Quick Cash should deduct once'; end if;
 insert into public.labour_payment_requests(id,created_by,requested_date,submitted_at) values(req,admin_id,work_day+1,now());
 insert into public.labour_payment_lines(request_id,source_type,source_id,snapshot)
 values(req,row_data->>'source_type',(row_data->>'source_id')::bigint,row_data);
 p:=jsonb_build_object('entry',qc,'source',req,'target_kind','labour','amount',cost-1);
 perform public.cash_book_reconcile('link',p,op);
 perform public.cash_book_reconcile('link',p,op);
 if (select remaining from cash_book.request_balance where id=req)<>1 or (select remaining from cash_book.linkable_payment where id=qc)<>11 then raise exception 'Split match or retry incorrect';end if;
 rejected:=false;
 begin perform public.cash_book_reconcile('link',p||'{"amount":2}',gen_random_uuid());
 exception when raise_exception then rejected:=true;end;
 if not rejected then raise exception 'Request overpayment accepted';end if;
 rejected:=false;
 begin perform public.labour_payment_change('cashbook',work_day+1,'[]',req,acct,'Labour','duplicate check');
 exception when raise_exception then rejected:=true;end;
 if not rejected then raise exception 'Full draft allowed for a partly paid request';end if;
 perform public.cash_book_reconcile('pay',jsonb_build_object('target_kind','labour','source',req,'amount',1,'account',acct,'payee','Labour','date',work_day+1),gen_random_uuid());
 if (select remaining from cash_book.request_balance where id=req)<>0 or (select balance from cash_book.account_balance where id=acct)<>cost+89 then raise exception 'Residual payment incorrect';end if;
 if not exists(select from jsonb_array_elements(public.labour_payment_read('history',work_day::text,false,'{}')->'rows') j
  where j->>'payment_reference' like '%'||(result->>'reference')||'%' and j->>'source_id'=row_data->>'source_id') then raise exception 'Payment missing from Labour history';end if;
 perform public.cash_book_reconcile('link',jsonb_build_object('target_kind','expense','entry',qc,'amount',11,'payee','Pete','description','Other Sunday cash'),gen_random_uuid());
 if (select remaining from cash_book.linkable_payment where id=qc)<>0 or (select count(*) from cash_book.entry where account_id=acct)<>2 then raise exception 'A link created another cash movement';end if;
 perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
 perform set_config('request.jwt.claims','{}',true);
 rejected:=false;
 begin perform public.cash_book_reconcile('snapshot');exception when insufficient_privilege then rejected:=true;end;
 if not rejected then raise exception 'Unauthorised cash access';end if;
end $test$;
select 'Cash out, partial linking, retry, duplicate prevention, shortfall, history and Admin access passed' as result;
rollback;
