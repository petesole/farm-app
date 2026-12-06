create or replace function public.cash_book_trip(p_command text,p_payload jsonb default '{}',p_operation uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); trip uuid:=(p_payload->>'trip')::uuid; day date:=(p_payload->>'cash_date')::date;
 x jsonb; adv record; topic record; source_entry cash_book.entry; usable cash_book.linkable_payment; op cash_book.payment_operation;
 cash numeric; spent numeric; refund numeric; returned uuid; result jsonb; cash_entry uuid; funding text; entered jsonb; code text;
begin
 if actor is null or not exists(select from public.app_user_role where user_id=actor and lower(role_name)='admin') then raise exception 'Cash Book Admin access required' using errcode='42501';end if;
 if p_command='funds' then
   return jsonb_build_object('accounts',coalesce((select jsonb_agg(jsonb_build_object('id',id,'label',name||' · '||currency) order by name) from cash_book.account where active),'[]'),
    'advances',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'label',e.reference||' · '||e.currency||' '||a.amount,'amount',a.amount,'currency',e.currency))
      from cash_book.trip_advance a join cash_book.entry e on e.id=a.id where a.trip_id=trip and not exists(select from cash_book.trip_settlement s where s.advance_id=a.id)),'[]'),
    'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.entry_date desc) from cash_book.linkable_payment p where p.remaining>0),'[]'));
 end if;
 if p_command is distinct from 'return' or p_operation is null then raise exception 'Unknown trip cash command';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_operation::text,0));
 select * into op from cash_book.payment_operation where id=p_operation;
 if found then
   if (op.command,op.payload,op.actor) is distinct from ('trip',p_payload,actor) then raise exception 'This trip save reference is in use';end if;
   return op.result;
 end if;
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 perform 1 from stock_v2.town_trip where id=trip and finalised_at is null for update;
 if not found then raise exception 'Trip already closed';end if;
 result:=public.jspl_buying_desk('return_trip',p_payload,p_operation);
 for x in select value from jsonb_array_elements(p_payload->'payments') loop
   cash:=(x->>'cash')::numeric;
   if cash is null or cash<0 or cash<>round(cash,2) or cash>(x->>'amount')::numeric then raise exception 'Enter the cash portion of each payment';end if;
   if cash=0 then continue;end if;
   if day is null then raise exception 'Enter the actual cash payment date';end if;
   select h.order_id,h.order_number,h.supplier_name,t.trip_number into strict topic from stock_v2.order_header h cross join stock_v2.town_trip t where h.order_id=(x->>'po')::bigint and t.id=trip;
   funding:=x->>'funding';code:='TL-'||topic.trip_number||' / '||topic.order_number;
   if funding='account' then
     entered:=public.cash_book_reconcile('post',jsonb_build_object('kind','payment','amount',cash,'account',x->>'fund_id','date',day,
       'reference',code,'description','Town trip payment · '||code,'payee',topic.supplier_name),gen_random_uuid());
     cash_entry:=(entered->>'entry')::uuid;
   else
     cash_entry:=(x->>'fund_id')::uuid;
     select * into strict source_entry from cash_book.entry where id=cash_entry for update;
     if source_entry.entry_date>day then raise exception 'Cash source is dated after the trip payment';end if;
     if funding='payment' then
       select * into usable from cash_book.linkable_payment where id=cash_entry;
       if not found or usable.remaining<cash or (not usable.quick and lower(usable.counterparty)<>lower(topic.supplier_name)) then raise exception 'Existing payment is unavailable or insufficient for this supplier';end if;
     elsif funding='advance' then
       if not exists(select from cash_book.trip_advance a where a.id=cash_entry and a.trip_id=trip and not exists(select from cash_book.trip_settlement s where s.advance_id=a.id)
         and a.amount>=cash+coalesce((select sum(f.amount) from cash_book.trip_funding f where f.entry_id=a.id),0)) then raise exception 'Trip advance is unavailable or insufficient';end if;
     else raise exception 'Choose the cash source for this PO';end if;
   end if;
   insert into cash_book.trip_funding(trip_id,po_id,entry_id,amount) values(trip,topic.order_id,cash_entry,cash);
 end loop;
 for adv in select ta.*,e.currency,e.counterparty,e.entry_date,e.entry_number from cash_book.trip_advance ta join cash_book.entry e on e.id=ta.id
   where ta.trip_id=trip and not exists(select from cash_book.trip_settlement s where s.advance_id=ta.id) order by ta.id for update of ta loop
   select coalesce(sum(f.amount),0) into spent from cash_book.trip_funding f where f.entry_id=adv.id;
   select z into entered from jsonb_array_elements(p_payload->'returns') z where z->>'advance'=adv.id::text;
   refund:=(entered->>'amount')::numeric;
   if refund is null or day is null or day<adv.entry_date or refund<>adv.amount-spent then raise exception 'Confirm the actual cash returned against each advance';end if;
   returned:=null;
   if refund>0 then
     returned:=gen_random_uuid();
     insert into cash_book.entry(id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,status,created_by,decided_by,decided_at)
     values(returned,'receipt',adv.currency,adv.account_id,refund,day,day,'TRIP-RET-'||adv.entry_number,'Unused town trip cash returned',adv.counterparty,'confirmed',actor,actor,now());
   end if;
   insert into cash_book.trip_settlement(advance_id,id,spend,cash_returned,receipt_reference,return_entry_id,settled_date,settled_by)
   values(adv.id,gen_random_uuid(),spent,refund,'Trip return · '||adv.entry_number,returned,day,actor);
 end loop;
 for topic in select f.po_id from cash_book.trip_funding f where f.trip_id=trip loop perform cash_book.assign_trip_cash(topic.po_id);end loop;
 insert into cash_book.payment_operation values(p_operation,actor,'trip',p_payload,result);
 return result;
end $$;
