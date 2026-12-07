create or replace function public.potato_market_add_market(p_market_name text)
returns bigint language plpgsql security definer set search_path='' as $$
declare
  name_to_add text := btrim(regexp_replace(coalesce(p_market_name,''),'[[:space:]]+',' ','g'));
  customer public.wb_customer;
begin
  if not coalesce(potato_market_private.is_admin(), false) then
    raise exception 'Admin access required' using errcode='42501';
  end if;
  if name_to_add = '' then raise exception 'Enter a market name'; end if;
  if length(name_to_add)>120 then raise exception 'Use a market name of up to 120 characters'; end if;
  -- The database generates the unique name key. The WB can use the same UUID offline.
  insert into public.wb_customer(customer_name,client_uuid) values(name_to_add,gen_random_uuid())
  on conflict(customer_name_key) do nothing returning * into customer;
  if not found then
    select * into strict customer from public.wb_customer where customer_name_key=upper(name_to_add);
    if not customer.active then raise exception 'This market is inactive. Activate it before recording a receipt.'; end if;
  end if;
  return customer.customer_id;
end $$;
revoke all on function public.potato_market_add_market(text) from public,anon;
grant execute on function public.potato_market_add_market(text) to authenticated;
