-- A verified Job Card delivery note records physical receipt. Supplier invoices are matched later.
create table buying_desk.job_note_match(
 receipt_id uuid not null,order_line_id bigint not null,
 invoice_line_id bigint primary key references stock_v2.accounting_grv_line(id),
 quantity numeric not null check(quantity>0),price numeric not null check(price>=0),
 actor uuid not null references auth.users,matched_at timestamptz not null default now(),
 foreign key(receipt_id,order_line_id) references stock_v2.job_delivery_line(receipt_id,order_line_id)
);
alter table buying_desk.job_note_match enable row level security;
create index buying_job_note_receipt on buying_desk.job_note_match(receipt_id,order_line_id);
create view buying_desk.unbilled_job_note with(security_invoker=true) as
 select v.id receipt,v.request_number,v.payload->>'delivery_note' note,v.payload->>'supplier' supplier,v.payload->>'owner_code' owner,v.payload->>'receipt_date' received,
 dl.order_line_id line,r.job_number,r.destination,r.description item,r.kind,dl.quantity-coalesce(m.qty,0) available,ol.ordered_unit_price price,h.owner_id
 from stock_v2.receipt_verification v join stock_v2.job_delivery_line dl on dl.receipt_id=v.id join stock_v2.order_line ol using(order_line_id)
 join stock_v2.order_header h using(order_id) join stock_v2.job_order_allocation a using(order_line_id)
 join stock_v2.job_requirements r on r.key=coalesce('S'||a.supplier_line_id,'P'||a.part_id)
 left join lateral(select sum(x.quantity) qty from buying_desk.job_note_match x where x.receipt_id=v.id and x.order_line_id=dl.order_line_id) m on true
 where v.status='posted' and v.payload->>'document_type'='delivery_note' and dl.quantity>coalesce(m.qty,0);
CREATE OR REPLACE FUNCTION stock_v2.job_delivery_command(actor uuid, cmd text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare rec stock_v2.receipt_verification; h stock_v2.order_header; l stock_v2.order_line;
 a stock_v2.job_order_allocation; r stock_v2.job_requirements; x jsonb; rows jsonb:='[]';
 number text; qty numeric; price numeric; observed text; item bigint; actual text; posted jsonb;
 goods jsonb:='[]'; totals jsonb; grv bigint; pending numeric; receipt_date date; verified_qty numeric;
begin
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 if cmd='receive' then
  if not coalesce((stock_v2.workflow_access(actor)->>'is_stock')::boolean,false) then raise exception 'Stores access required';end if;
  select * into strict h from stock_v2.order_header where order_id=(p->>'order_id')::bigint and status='approved' for update;
  if p->>'document_type'='delivery_note' and not exists(select from buying_desk.issue_line where po_id=h.order_id) then raise exception 'Use the original receipt workflow for this PO';end if;
  if nullif(btrim(case when p->>'document_type'='delivery_note' then p->>'delivery_note' else p->>'invoice_number' end),'') is null or p->>'date' is null or jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 then raise exception 'Enter the receipt reference, date and received lines';end if;
  if (select count(distinct z->>'order_line_id') from jsonb_array_elements(p->'lines') z)<>jsonb_array_length(p->'lines') then raise exception 'Receive each PO line once';end if;
  for x in select value from jsonb_array_elements(p->'lines') loop
   select * into strict l from stock_v2.order_line where order_id=h.order_id and order_line_id=(x->>'order_line_id')::bigint for update;
   select * into strict a from stock_v2.job_order_allocation where order_line_id=l.order_line_id;
   select * into strict r from stock_v2.job_requirements where key=coalesce('S'||a.supplier_line_id,'P'||a.part_id);
   select coalesce(sum((z->>'quantity')::numeric),0) into pending from stock_v2.receipt_verification v cross join jsonb_array_elements(v.payload->'lines') z where v.status='pending' and v.receipt_action='job_delivery' and z->>'order_line_id'=l.order_line_id::text;
   qty:=(x->>'quantity')::numeric;price:=case when p->>'document_type'='delivery_note' then l.ordered_unit_price else (x->>'unit_price')::numeric end;
   if qty is null or qty<=0 or qty+pending+l.received_quantity>l.ordered_quantity or price is null or price<0 or price>999999999 then raise exception 'Check remaining quantity and invoice price for %',r.description;end if;
   if r.kind='repair' and price is distinct from l.ordered_unit_price then raise exception 'Repair price differs from the approved quote. Return for authorisation.';end if;
   rows:=rows||jsonb_build_array(jsonb_build_object('order_line_id',l.order_line_id,'kind',r.kind,'ref',r.ref,'item_name',r.description,'quantity',qty,'unit_price',price,'marking',left(btrim(x->>'marking'),150),'expected_number',(select z->>'part_number' from stock_v2.approval_document d,jsonb_array_elements(d.payload->'lines') z where d.id=a.document_id and z->>'source_key'=r.key)));
  end loop;
  if p->>'trip_id' is not null and not exists(select from stock_v2.town_trip_order where trip_id=(p->>'trip_id')::uuid and order_id=h.order_id and outcome='collected') then raise exception 'Select a collected order on this trip';end if;
  if p->>'replaces_id' is not null and not exists(select from stock_v2.receipt_verification v where v.id=(p->>'replaces_id')::uuid and v.status='returned' and v.receipt_action='job_delivery' and v.payload->>'order_id'=h.order_id::text and v.town_trip_id is not distinct from (p->>'trip_id')::uuid) then raise exception 'Select the original returned receipt';end if;
  insert into stock_v2.receipt_verification(id,receipt_action,town_trip_id,replaces_id,payload,submitted_by) values(gen_random_uuid(),'job_delivery',(p->>'trip_id')::uuid,(p->>'replaces_id')::uuid,jsonb_build_object('order_id',h.order_id,'supplier',h.supplier_name,'owner_code',(select replace(owner_code,'TEST_','') from stock_v2.owner where owner_id=h.owner_id),'receipt_date',(p->>'date')::date,'invoice_date',case when p->>'document_type' is distinct from 'delivery_note' then coalesce(p->>'invoice_date',p->>'date')::date end,'invoice_number',case when p->>'document_type' is distinct from 'delivery_note' then btrim(p->>'invoice_number') end,'lines',rows)||case when p->>'document_type'='delivery_note' then jsonb_build_object('document_type','delivery_note','delivery_note',btrim(p->>'delivery_note')) else '{}'::jsonb end,actor) returning * into rec;
  return jsonb_build_object('id',rec.id,'request_number',rec.request_number);
 end if;
 perform stock_v2.workflow_require(actor,true);
 select * into strict rec from stock_v2.receipt_verification where id=(p->>'receipt_id')::uuid and receipt_action='job_delivery' and status='pending' for update;
 if cmd='return_receipt' then
  if length(btrim(coalesce(p->>'reason','')))<5 then raise exception 'Enter the discrepancy or reason';end if;
  update stock_v2.receipt_verification set status='returned',decided_at=now(),decided_by=actor,decision_reason=btrim(p->>'reason') where id=rec.id;
  return jsonb_build_object('id',rec.id,'status','returned');
 end if;
 if cmd<>'verify' then raise exception 'Unknown receipt action';end if;
 select * into strict h from stock_v2.order_header where order_id=(rec.payload->>'order_id')::bigint and status='approved' for update;
 receipt_date:=(rec.payload->>'receipt_date')::date;
 for x in select value from jsonb_array_elements(rec.payload->'lines') loop
  select * into strict l from stock_v2.order_line where order_id=h.order_id and order_line_id=(x->>'order_line_id')::bigint for update;
  select * into strict a from stock_v2.job_order_allocation where order_line_id=l.order_line_id;
  select * into strict r from stock_v2.job_requirements where key=coalesce('S'||a.supplier_line_id,'P'||a.part_id);
  qty:=(x->>'quantity')::numeric;price:=(x->>'unit_price')::numeric;
  if qty+l.received_quantity>l.ordered_quantity then raise exception 'Receipt exceeds the remaining approved quantity';end if;
  if not r.expense then
   goods:=goods||jsonb_build_array(jsonb_build_object('order_line_id',l.order_line_id,'item_code',r.item_code,'quantity',qty,'unit_price',price));
   continue;
  end if;
  item:=l.item_id;
  if r.kind='sample' then
   number:=nullif(btrim(p->'numbers'->>l.order_line_id::text),'');
   if number is null or length(number)>100 then raise exception 'Confirm the part number for %',r.ref;end if;
   if (x->>'expected_number' is not null and lower(number)<>lower(x->>'expected_number')) or (r.part_number is not null and lower(number)<>lower(r.part_number)) then raise exception 'Part number differs for %. Return the discrepancy for review.',r.ref;end if;
   select item_id into item from stock_v2.item where lower(buying_part_number)=lower(number) and active;
   if not found then insert into stock_v2.item(item_code,item_name,base_unit,input_type,input_category,buying_part_number)
    values('PART-'||gen_random_uuid(),r.description,'each','Parts',r.category_name,number) returning item_id into item;end if;
   insert into stock_v2.buying_item_category(item_id,category_id) values(item,r.category_id) on conflict do nothing;
   update stock_v2.job_supplier_line set item_id=item where id=r.supplier_line_id;
  end if;
  update stock_v2.order_line set received_quantity=received_quantity+qty where order_line_id=l.order_line_id;
  insert into stock_v2.job_delivery_line values(rec.id,l.order_line_id,item,qty,price);
  if r.kind='repair' and r.verified_quantity+qty>=r.quantity then update stock_v2.job_supplier_line set returned_on=receipt_date where id=r.supplier_line_id;end if;
 end loop;
 if rec.payload->>'document_type'='delivery_note' then
  if jsonb_array_length(goods)>0 then posted:=stock_v2.buying_post_multi_po_dnote(rec.id,rec.payload||jsonb_build_object('lines',goods));else posted:='{}'::jsonb;end if;
  posted:=posted||jsonb_build_object('delivery_note',rec.payload->>'delivery_note');
 elsif jsonb_array_length(goods)>0 then
  if exists(select from jsonb_array_elements(goods) z group by z->>'item_code' having min((z->>'unit_price')::numeric)<>max((z->>'unit_price')::numeric)) then raise exception 'Different stock prices for the same product require separate invoice lines or correction';end if;
  select jsonb_agg(jsonb_build_object('item_code',code,'quantity',g.qty,'invoice_quantity',g.qty,'unit_price',g.price)) into totals from
   (select z->>'item_code' code,sum((z->>'quantity')::numeric) qty,min((z->>'unit_price')::numeric) price from jsonb_array_elements(goods) z group by 1) g;
  posted:=stock_v2.buying_post_combined_grv(rec.id,rec.payload||jsonb_build_object('actor_id',actor,'allocations','[]'::jsonb,'po_allocations',goods,'new_receipts',totals,'invoice_lines',totals));
  grv:=(posted->>'grv_id')::bigint;
 else
  insert into stock_v2.accounting_grv(owner_id,supplier_name,invoice_number,invoice_date,status) values(h.owner_id,h.supplier_name,rec.payload->>'invoice_number',(rec.payload->>'invoice_date')::date,'matched') returning id into grv;
  posted:=jsonb_build_object('grv_id',grv);
 end if;
 if grv is not null then
 insert into stock_v2.accounting_grv_line(grv_id,job_order_line_id,invoice_quantity,invoice_unit_price)
 select grv,dl.order_line_id,dl.quantity,dl.unit_price from stock_v2.job_delivery_line dl where dl.receipt_id=rec.id;
 end if;
 if not exists(select from stock_v2.order_line where order_id=h.order_id and ordered_quantity>received_quantity) then update stock_v2.order_header set status='closed' where order_id=h.order_id;end if;
 update stock_v2.receipt_verification set status='posted',decided_by=actor,decided_at=now(),posting_result=posted where id=rec.id;
 return posted;
end $function$;
create function buying_desk.match_job_notes(actor uuid,p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare x jsonb; r buying_desk.unbilled_job_note; g bigint; gl bigint; amount numeric; unit_price numeric; vendor text; own bigint; ref text:=nullif(btrim(p->>'invoice'),''); invoice_date date:=(p->>'date')::date;
begin
 perform stock_v2.workflow_require(actor,true);
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 if ref is null or invoice_date is null or jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 then raise exception 'Select the invoice, date and delivery note lines';end if;
 for x in select value from jsonb_array_elements(p->'lines') loop
  select * into strict r from buying_desk.unbilled_job_note where receipt=(x->>'receipt')::uuid and line=(x->>'line')::bigint;
  amount:=(x->>'quantity')::numeric;unit_price:=(x->>'price')::numeric;
  if amount is null or amount<=0 or amount>r.available or unit_price is null or unit_price<0 or unit_price>999999999 or (r.kind='repair' and unit_price<>r.price) then raise exception 'Check invoice quantity and authorised price for %',r.item;end if;
  if g is null then
   vendor:=r.supplier;own:=r.owner_id;
   if exists(select from stock_v2.accounting_grv a where a.owner_id=own and lower(a.supplier_name)=lower(vendor) and lower(a.invoice_number)=lower(ref)) then raise exception 'Supplier invoice already entered';end if;
   insert into stock_v2.accounting_grv(owner_id,supplier_name,invoice_number,invoice_date,status) values(own,vendor,ref,invoice_date,'matched') returning id into g;
  elsif vendor<>r.supplier or own<>r.owner_id then raise exception 'Select lines for one supplier and company';end if;
  insert into stock_v2.accounting_grv_line(grv_id,job_order_line_id,invoice_quantity,invoice_unit_price) values(g,r.line,amount,unit_price) returning id into gl;
  insert into buying_desk.job_note_match(receipt_id,order_line_id,invoice_line_id,quantity,price,actor) values(r.receipt,r.line,gl,amount,unit_price,actor);
  update stock_v2.job_delivery_line dl set unit_price=(select (sum(m.quantity*m.price)+(dl.quantity-sum(m.quantity))*r.price)/dl.quantity from buying_desk.job_note_match m where m.receipt_id=r.receipt and m.order_line_id=r.line) where dl.receipt_id=r.receipt and dl.order_line_id=r.line;
 end loop;
 return jsonb_build_object('grv',g);
end $$;
alter function buying_desk.run(uuid,text,jsonb,uuid) rename to order_command;
create function buying_desk.run(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
begin
 if cmd='job_note_invoice' then return buying_desk.match_job_notes(actor,p);end if;
 if cmd='job_note_receive' then return stock_v2.job_delivery_command(actor,'receive',p||'{"document_type":"delivery_note"}'::jsonb);end if;
 return buying_desk.order_command(actor,cmd,p,op);
end $$;
alter function buying_desk.snapshot(uuid) rename to stock_snapshot;
create function buying_desk.snapshot(actor uuid) returns jsonb language sql stable set search_path='' as $$
 select buying_desk.stock_snapshot(actor)||jsonb_build_object('job_notes',coalesce((select jsonb_agg(to_jsonb(n)-'owner_id' order by n.received desc,n.request_number desc) from buying_desk.unbilled_job_note n),'[]'))
$$;
revoke all on buying_desk.job_note_match,buying_desk.unbilled_job_note from public,anon,authenticated;
revoke all on function buying_desk.run(uuid,text,jsonb,uuid),buying_desk.match_job_notes(uuid,jsonb),buying_desk.snapshot(uuid) from public,anon,authenticated;
