-- The Fuel Issue screen marks vehicle issues awaiting later allocation with [UNPLANNED].
-- Keep the existing programme guard for other inserts and for edits to vehicle or date.
do $migration$
begin
  if to_regprocedure('tractor_programme.check_issue_entry()') is not null then
    drop trigger if exists tractor_programme_check_issue_entry on public.fuel_issue;
    drop trigger if exists tractor_programme_check_issue_edit on public.fuel_issue;
    create trigger tractor_programme_check_issue_entry
      before insert on public.fuel_issue for each row
      when (not starts_with(coalesce(new.notes, ''), '[UNPLANNED] '))
      execute function tractor_programme.check_issue_entry();
    create trigger tractor_programme_check_issue_edit
      before update of vehicle_id, fuel_issue_date on public.fuel_issue for each row
      execute function tractor_programme.check_issue_entry();
  end if;
end
$migration$;
