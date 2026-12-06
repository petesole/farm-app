-- Show the PO and its cash source in Transactions and Town Trip Cash even before delivery.
create function public.cash_book_trip_history() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not exists(select from public.app_user_role where user_id=auth.uid() and lower(role_name)='admin') then
   raise exception 'Cash Book Admin access required' using errcode='42501';
 end if;
 return coalesce((select jsonb_agg(jsonb_build_object('trip',t.id,'entry',e.id,'po',h.order_number,'trip_number',t.trip_number,
   'supplier',h.supplier_name,'reference',e.reference,'currency',e.currency,'amount',f.amount,
   'remaining',f.amount-coalesce((select sum(amount) from cash_book.payment_allocation where trip_funding_id=f.id),0))
   order by t.trip_date desc,t.trip_number desc,h.order_number)
   from cash_book.trip_funding f join stock_v2.town_trip t on t.id=f.trip_id join stock_v2.order_header h on h.order_id=f.po_id
   join cash_book.entry e on e.id=f.entry_id),'[]');
end $$;
revoke all on function public.cash_book_trip_history() from public,anon,authenticated;
grant execute on function public.cash_book_trip_history() to authenticated;
