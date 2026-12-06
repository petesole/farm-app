-- Matching an earlier cash payment records its original date, even if the wages
-- were entered under a later work date. Fresh payments keep the usual date rule.
do $migration$
declare definition text; guard text:='if target_kind=''labour'' and e.entry_date<target.date then';
begin
 select pg_get_functiondef('public.cash_book_reconcile(text,jsonb,uuid)'::regprocedure) into definition;
 if strpos(definition,guard)=0 then raise exception 'Labour payment date check has changed. Review before applying.';end if;
 execute replace(definition,guard,'if p_command=''pay'' and target_kind=''labour'' and e.entry_date<target.date then');
end $migration$;
