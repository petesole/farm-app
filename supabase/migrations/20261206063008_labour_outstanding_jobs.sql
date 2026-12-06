-- Historical settlement is a source marker, never a Cashbook posting. A batch of
-- historical markers shares one table lock instead of holding one advisory lock per job.
create or replace function labour_payments.guard_request_source()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.refer_historical then
    lock table cash_book.labour_payment_source in share row exclusive mode;
    if not exists (select from public.labour_v2_report_rows r
      where r.source_type = new.source_type and r.source_id = new.source_id) then
      raise exception 'No reportable Labour line matches the historical source.';
    end if;
  else
    perform labour_payments.lock_source(new.source_type, new.source_id);
  end if;
  if exists (select from cash_book.labour_payment_source p where p.active
    and p.source_type = new.source_type and p.source_id = new.source_id::text) then
    raise exception 'This Labour line is already reserved or paid in Cashbook.';
  end if;
  return new;
end;
$$;

-- Opening position confirmed by JSPL on 06/12/2026. Capture existing jobs once.
-- Later backdated entries are reviewed normally. Keep explicit requests and references.
lock table cash_book.labour_payment_source, public.labour_payment_lines in share row exclusive mode;
insert into public.labour_payment_lines(source_type, source_id, refer_historical)
select r.source_type, r.source_id, true
from public.labour_v2_report_rows r
where r.labour_date <= date '2026-12-05' and round(r.total_cost, 2) > 0 and r.unit_cost is not null
  and not exists (select from public.labour_payment_lines l
    where l.source_type = r.source_type and l.source_id = r.source_id)
  and not exists (select from cash_book.labour_payment_source p
    where p.active and p.source_type = r.source_type and p.source_id = r.source_id::text);

create function public.labour_payment_outstanding()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (coalesce(public.my_farm_app_roles(), array[]::text[]) && array['admin','manager','labour']) then
    raise exception 'Labour access required' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(job)
    order by labour_date desc, tracecode_name, activity_name, source_type, source_id), '[]'::jsonb)
    from (
      select r.source_type, r.source_id::text, r.labour_date, r.labour_week,
        (r.labour_date - ((extract(dow from r.labour_date)::int + 1) % 7)) as week_start,
        r.tracecode_id::text, r.tracecode_name, f.field_name, r.activity_id::text, r.activity_name, r.labour_qty, r.kgs, r.unit_cost,
        round(r.total_cost, 2) as total_cost, r.farm_name, r.crop_name, s.season_name,
        case when r.report_farm = 'AgriOrange' then 'AO' else 'JS' end as company,
        case when l.request_id is not null or p.entry_id is not null then 'Requested' else 'Unpaid' end as payment_status
      from public.labour_v2_report_rows r
      join public.tracecode t on t.tracecode_id = r.tracecode_id
      join public.field f on f.field_id = t.field_id
      left join public.season s on s.season_id = t.season_id
      left join public.labour_payment_lines l on l.source_type = r.source_type and l.source_id = r.source_id
      left join cash_book.labour_payment_source p on p.active and p.source_type = r.source_type and p.source_id = r.source_id::text
      left join cash_book.entry e on e.id = p.entry_id
      where r.unit_cost is not null and round(r.total_cost, 2) > 0
        and l.refer_historical is not true and e.status is distinct from 'confirmed'
    ) job);
end;
$$;
revoke all on function public.labour_payment_outstanding() from public, anon;
grant execute on function public.labour_payment_outstanding() to authenticated;

-- A reversed request is available to Admin again, with the original entry and
-- inactive source links retained in Cashbook. Voided drafts already support reissue.
create function labour_payments.reopen_on_reversal() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.labour_payment_requests set cashbook_entry_id = null where cashbook_entry_id = new.reversal_of;
  return new;
end;
$$;
create trigger reopen_labour_on_reversal after insert on cash_book.entry
  for each row when (new.reversal_of is not null) execute function labour_payments.reopen_on_reversal();

create function labour_payments.check_payment_funds() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select from cash_book.labour_payment_source where entry_id = new.id and active) then
    perform 1 from cash_book.account where id = new.account_id for update;
    if (select balance from cash_book.account_balance where id = new.account_id) < new.amount then
      raise exception 'Insufficient funds in the selected Cashbook account for this Labour payment.';
    end if;
  end if;
  return new;
end;
$$;
-- Acquire the account lock before the existing check_cash_entry trigger.
create trigger check_available_labour_funds before update of status on cash_book.entry for each row
  when (old.status = 'draft' and new.status = 'confirmed') execute function labour_payments.check_payment_funds();
