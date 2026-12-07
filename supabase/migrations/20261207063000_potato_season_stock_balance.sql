-- Report stock after all actual dispatches, including those pending stock.
create or replace function public.potato_market_statement_context()
returns jsonb language plpgsql security definer set search_path=''
as $fn$
declare ctx jsonb;
begin
 if not potato_market_private.is_admin() then
   raise exception 'Admin access required' using errcode='42501';
 end if;
 ctx := public.potato_market_extended_context();
 ctx := jsonb_set(ctx,'{pending_market_dnotes}',coalesce((
   select jsonb_agg(jsonb_build_object(
     'dispatch_id',d.dispatch_id,
     'customer_id',w.customer_id,
     'market_name',c.customer_name,
     'dnote_number',d.dnote_number,
     'dnote_date',(coalesce(w.first_at,w.local_created_at) at time zone 'Africa/Harare')::date,
     'pockets',(select coalesce(sum(l.pockets),0)
       from public.wb_potato_dispatch_line l where l.dispatch_id=d.dispatch_id))
     order by coalesce(w.first_at,w.local_created_at),d.dnote_number)
   from public.wb_potato_dispatch d
   join public.wb_scale_transaction w on w.transaction_id=d.wb_transaction_id
   join public.wb_customer c on c.customer_id=w.customer_id
   where d.status='issued' and w.customer_id is not null
     and not exists(select 1 from public.potato_stock_allocation a
                    where a.dispatch_id=d.dispatch_id)
 ),'[]'::jsonb),true);
 return jsonb_set(ctx,'{season_stock_balances}',coalesce((
   with pending as (
     select d.season_id,l.size_code,sum(l.pockets) pockets
     from public.wb_potato_dispatch d
     join public.wb_potato_dispatch_line l using(dispatch_id)
     where d.status='pending_stock'
     group by d.season_id,l.size_code
   ), seasons_with_stock_activity as (
     select season_id from public.wb_potato_grading_batch where status='posted'
     union
     select season_id from public.wb_potato_dispatch where status in ('issued','pending_stock')
   )
   select jsonb_agg(jsonb_build_object(
     'season_id',s.season_id,'season_name',s.season_name,'size_code',v.size_code,
     'pockets',v.available_pockets-coalesce(p.pockets,0)
   ) order by s.season_name,v.size_code)
   from public.wb_potato_stock_v v
   join public.season s using(season_id)
   join seasons_with_stock_activity a using(season_id)
   left join pending p using(season_id,size_code)
   where not coalesce(s.season_complete,false)
 ),'[]'::jsonb),true);
end $fn$;
revoke all on function public.potato_market_statement_context() from public,anon,authenticated;
grant execute on function public.potato_market_statement_context() to authenticated;
