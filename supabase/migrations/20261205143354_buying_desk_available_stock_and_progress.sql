-- Keep Buying Orders distinct in the original document lists and show stock available for each requirement.
create function buying_desk.flag_bo() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_schema='buying_desk' then
  perform set_config('jspl.job_po_command','authorise',true);
  update stock_v2.approval_document set payload=payload||'{"buying_order":true}'::jsonb where id=new.document_id;
 elsif exists(select from buying_desk.bo b where b.document_id=new.id) then new.payload:=new.payload||'{"buying_order":true}'::jsonb;
 end if;
 return new;
end $$;
create trigger register_bo after insert on buying_desk.bo for each row execute function buying_desk.flag_bo();
create trigger buying_order_marker before update on stock_v2.approval_document for each row execute function buying_desk.flag_bo();
revoke all on function buying_desk.flag_bo() from public,anon,authenticated;
create function buying_desk.item_availability(actor uuid) returns jsonb language sql stable set search_path='' as $$
 with relevant as (
 select distinct i.item_id,i.item_code from stock_v2.item i
 where exists(select from stock_v2.job_requirements r where r.item_code=i.item_code and r.closed_at is null)
 or exists(select from buying_desk.bo_line b where b.line->>'item_code'=i.item_code and b.available>0 and b.status in ('draft','pending','approved','rejected'))
 ), held as (
 select v.item_id,v.owner_id,r.job_number,r.destination,sum(v.quantity) qty from stock_v2.job_part_reserved v
 join relevant i using(item_id) join stock_v2.job_requirements r on r.part_id=v.part_id
 where v.quantity>0 group by 1,2,3,4
 ), balances as (
 select b.item_id,b.owner_id,sum(b.quantity) total from stock_v2.quantity_balance b join relevant using(item_id) group by 1,2 having sum(b.quantity)>0
 )
 select coalesce(jsonb_agg(jsonb_build_object('code',i.item_code,'owner',replace(o.owner_code,'TEST_',''),'free',greatest(0,b.total-coalesce(h.reserved,0)),'held',coalesce(h.details,'[]'))),'[]')
 from balances b join relevant i using(item_id) join stock_v2.owner o using(owner_id) join stock_v2.issue_company c using(owner_id)
 left join lateral(select sum(qty) reserved,jsonb_agg(jsonb_build_object('job',job_number,'destination',destination,'quantity',qty)) details from held x where x.item_id=b.item_id and x.owner_id=b.owner_id) h on true where c.enabled;
$$;
alter function buying_desk.snapshot(uuid) rename to order_snapshot;
create function buying_desk.snapshot(actor uuid) returns jsonb language sql stable set search_path='' as $$
 select buying_desk.order_snapshot(actor)||jsonb_build_object('availability',buying_desk.item_availability(actor))
$$;
revoke all on function buying_desk.snapshot(uuid),buying_desk.item_availability(uuid) from public,anon,authenticated;
-- Keep the old progress calculation available for every pre-existing PO and only relabel registered BOs.
do $migration$
declare original text;
begin
 original:=rtrim(pg_get_viewdef('stock_v2.trip_job_progress'::regclass,true),E'; \t\r\n');
 execute 'create or replace view stock_v2.trip_job_progress with(security_invoker=true) as with prior as ('||original||')
 select p.key,case when b.document_id is null then p.stage when d.status=''approved'' then ''Awaiting PO issue'' else ''Awaiting BO authorisation'' end as stage,
 p.qty,case when b.document_id is not null then ''BO-''||d.request_number else p.po end as po,p.trip,p.invoice,p.receipt_date,p.price,p.supplier,p.source,p.job_id,p.job_number,p.card_type,p.destination,p.category_name,p.description,p.ref
 from prior p left join stock_v2.approval_document d on p.stage=''Awaiting PO Approval'' and p.po=''Request ''||d.request_number
 left join buying_desk.bo b on b.document_id=d.id';
end $migration$;
