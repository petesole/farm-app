create or replace function public.potato_market_statement_with_weights()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
 begin
  if not coalesce(potato_market_private.is_admin(), false) then
    raise exception 'Admin access required' using errcode='42501';
  end if;
  return jsonb_set(public.potato_market_statement_context(), '{dispatch_weights}', coalesce((
    select jsonb_agg(jsonb_build_object(
      'dispatch_id', d.dispatch_id,
      'sale_id', s.sale_id,
      'customer_id', w.customer_id,
      'market_name', c.customer_name,
      'reference', d.dnote_number,
      'entry_date', (coalesce(w.second_at, w.first_at, w.local_created_at) at time zone 'Africa/Harare')::date,
      'pocket_kg', v.calculated_pocket_kg,
      'wb_kg', v.truck_net_kg,
      'difference_kg', v.variance_kg,
      'presale_collection', exists (
        select 1 from public.potato_stock_allocation a
        where a.dispatch_id = d.dispatch_id and a.kind = 'presale_dispatch'
      )
    ))
    from public.wb_potato_dispatch d
    join public.wb_potato_dispatch_variance_v v using (dispatch_id)
    join public.wb_scale_transaction w on w.transaction_id = d.wb_transaction_id
    join public.wb_customer c on c.customer_id = w.customer_id
    left join public.potato_market_sale s on s.dispatch_id = d.dispatch_id
    where d.status in ('issued', 'pending_stock') and w.status = 'completed'
  ), '[]'::jsonb));
end;
$function$;

revoke all on function public.potato_market_statement_with_weights() from public, anon;
grant execute on function public.potato_market_statement_with_weights() to authenticated;
