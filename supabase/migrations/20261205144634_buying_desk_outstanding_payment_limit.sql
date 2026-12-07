create function buying_desk.check_payment_balance() returns trigger language plpgsql security definer set search_path='' as $$
declare outstanding numeric;
begin
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 select sum((p.quantity-p.released)*p.price)-coalesce((select sum(amount) from buying_desk.trip_payment where po_id=new.po_id),0)
  into outstanding from buying_desk.po_line p where p.po=new.po_id;
 if outstanding is null or new.amount>outstanding then raise exception 'Payment exceeds the outstanding supplier PO value';end if;
 return new;
end $$;
create trigger buying_remaining_payment before insert on buying_desk.trip_payment for each row execute function buying_desk.check_payment_balance();
revoke all on function buying_desk.check_payment_balance() from public,anon,authenticated;
