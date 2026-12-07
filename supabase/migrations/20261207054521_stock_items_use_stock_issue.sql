-- Keep Stock-only items out of Buying even when a catalogue search matches an existing name or part number.
create function stock_v2.check_job_stock_input() returns trigger
language plpgsql set search_path='' as $$
begin
  if exists(select from stock_v2.item i where i.item_id=new.item_id and
    (stock_v2.stock_order_input(i) or stock_v2.equipment_issue_kind(i.item_id)='PETROL')) then
    raise exception 'Use Stock for this item. Issue parts and lubricants against a Job Card in Buying.';
  end if;
  return new;
end $$;
create trigger check_job_stock_input before insert or update of item_id on stock_v2.job_card_part
for each row execute function stock_v2.check_job_stock_input();
create trigger check_job_catalogue_stock_input before insert or update of item_id on stock_v2.buying_item_category
for each row execute function stock_v2.check_job_stock_input();
revoke all on function stock_v2.check_job_stock_input() from public,anon,authenticated;
