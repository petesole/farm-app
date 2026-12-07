create or replace function buying_desk.issue_po(actor uuid,p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare
 entry jsonb; r buying_desk.bo_line; header jsonb; lines jsonb:='[]'; group_id text; child stock_v2.approval_document;
 allocation stock_v2.job_order_allocation; pos integer:=0; q numeric; terms text; issued bigint; ol bigint; tmp jsonb;
begin
 perform stock_v2.workflow_require(actor,true);
 if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100
  or (select count(distinct (x->>'bo',x->>'position')) from jsonb_array_elements(p->'lines') x)<>jsonb_array_length(p->'lines') then raise exception 'Select each BO line once'; end if;
 if p->>'basis' is null or p->>'basis' not in ('Cash','Transfer','Account') or nullif(btrim(p->>'terms'),'') is null or length(p->>'terms')>180 or nullif(p->>'date','')::date is null then raise exception 'Select payment terms and PO date';end if;
 terms:=(p->>'basis')||' · '||btrim(p->>'terms');
 for entry in select value from jsonb_array_elements(p->'lines') loop
  select * into strict r from buying_desk.bo_line where id=(entry->>'bo')::uuid and position=(entry->>'position')::int and status='approved';
  q:=(entry->>'quantity')::numeric;
  if q is null or q<=0 or q>r.available or r.price is null or r.price<0 then raise exception 'Check the approved quantity and price for %',r.item;end if;
  if header is null then header:=jsonb_build_object('supplier',r.supplier,'owner_code',r.owner,'order_date',p->>'date','payment_terms',terms);
   select header||jsonb_strip_nulls(jsonb_build_object('contract_id',payload->'contract_id')) into header from stock_v2.approval_document where id=r.id;
   group_id:=r.origin;
  elsif r.supplier<>header->>'supplier' or r.owner<>header->>'owner_code' or group_id<>r.origin then raise exception 'Select lines for one supplier, stock owner and receipt workflow'; end if;
  lines:=lines||jsonb_build_array(r.line||jsonb_build_object('quantity',q));
 end loop;
 header:=header||jsonb_strip_nulls(jsonb_build_object('contract_id',p->'contract'))||jsonb_build_object('lines',lines);
 if group_id='job' then header:=header||'{"job_requirements":true}'::jsonb;end if;
 perform set_config('jspl.job_po_command','submit',true);
 insert into stock_v2.approval_document(id,kind,status,payload,created_by,updated_by)
 values(gen_random_uuid(),'po','pending',header,actor,actor) returning * into child;
 if group_id='job' then
  for entry in select value from jsonb_array_elements(p->'lines') loop
   pos:=pos+1;q:=(entry->>'quantity')::numeric;
   select * into strict allocation from stock_v2.job_order_allocation where document_id=(entry->>'bo')::uuid and position=(entry->>'position')::int and order_line_id is null for update;
   if allocation.quantity<q then raise exception 'Refresh the approved quantity';end if;
   if allocation.quantity=q then delete from stock_v2.job_order_allocation where document_id=allocation.document_id and position=allocation.position;
   else update stock_v2.job_order_allocation set quantity=quantity-q where document_id=allocation.document_id and position=allocation.position;end if;
   insert into stock_v2.job_order_allocation(document_id,position,part_id,supplier_line_id,quantity)
   values(child.id,pos,allocation.part_id,allocation.supplier_line_id,q);
  end loop;
  tmp:=stock_v2.job_requirements_command(actor,'authorise',jsonb_build_object('id',child.id,'version',child.version,'payment_terms',terms));
 else
  tmp:=stock_v2.buying_workflow_command(actor,gen_random_uuid(),'approve',jsonb_build_object('id',child.id,'version',child.version));
  tmp:=stock_v2.buying_workflow_command(actor,gen_random_uuid(),'finalise',jsonb_build_object('id',child.id,'version',tmp->'version'));
 end if;
 select target_order_id into strict issued from stock_v2.approval_document where id=child.id;
 pos:=0;
 for entry in select value from jsonb_array_elements(p->'lines') loop
  pos:=pos+1;
  if group_id='job' then select order_line_id into strict ol from stock_v2.job_order_allocation where document_id=child.id and position=pos;
  else select l.order_line_id into strict ol from stock_v2.order_line l join stock_v2.item i using(item_id) where l.order_id=issued and i.item_code=lines->(pos-1)->>'item_code';end if;
  insert into buying_desk.issue_line values((entry->>'bo')::uuid,(entry->>'position')::int,issued,ol,(entry->>'quantity')::numeric);
 end loop;
 if p->>'trip' is not null then
  if exists(select from jsonb_array_elements(lines) z where z->>'kind'='repair') then raise exception 'Issue the repair PO directly, then plan collection from Out for Repair';end if;
  if not exists(select from stock_v2.town_trip where id=(p->>'trip')::uuid and line_plan and finalised_at is null for update) then raise exception 'Select an open town trip';end if;
  insert into stock_v2.trip_plan_line(trip_id,order_line_id,quantity,payment_basis,terms_note)
   select (p->>'trip')::uuid,order_line_id,ordered_quantity,p->>'basis',p->>'terms' from stock_v2.order_line where order_id=issued;
  update stock_v2.town_trip set plan_version=plan_version+1 where id=(p->>'trip')::uuid;
 end if;
 return jsonb_build_object('po',issued);
end $$;
create or replace function buying_desk.snapshot(actor uuid) returns jsonb language sql stable set search_path='' as $$
select jsonb_build_object(
 'access',stock_v2.workflow_access(actor)||jsonb_build_object('is_buyer',stock_v2.can_buy(actor)),
 'bos',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('date',d.payload->>'order_date','reason',d.decision_reason) order by b.number desc,b.position) from buying_desk.bo_line b join stock_v2.approval_document d on d.id=b.id),'[]'),
 'pos',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('reference',h.order_number) order by p.po desc,p.id) from buying_desk.po_line p join stock_v2.order_header h on h.order_id=p.po),'[]'),
 'trips',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'number',t.trip_number,'date',t.trip_date,'version',t.plan_version,'closed',t.finalised_at is not null,'driver',coalesce(u.raw_user_meta_data->>'full_name',split_part(u.email,'@',1)),
 'lines',coalesce((select jsonb_agg(jsonb_build_object('line',pl.order_line_id,'po',p.po,'reference',h.order_number,'supplier',p.supplier,'item',p.item,'quantity',pl.quantity,'basis',pl.payment_basis,'price',p.price,'collected',rl.collected) order by p.supplier,p.id) from stock_v2.trip_plan_line pl join buying_desk.po_line p on p.id=pl.order_line_id join stock_v2.order_header h on h.order_id=p.po left join buying_desk.trip_return_line rl on rl.trip_id=pl.trip_id and rl.order_line_id=pl.order_line_id where pl.trip_id=t.id),'[]'),
 'repairs',coalesce((select jsonb_agg(jsonb_build_object('repair',rh.repair_id,'item',r.description,'supplier',r.supplier_name,'movement',rh.movement,'outcome',rh.outcome,'po',p.po,'reference',h.order_number)) from buying_desk.repair_handover rh join stock_v2.job_requirements r on r.supplier_line_id=rh.repair_id left join buying_desk.po_line p on p.ref=r.ref and p.status='approved' left join stock_v2.order_header h on h.order_id=p.po where rh.trip_id=t.id),'[]'),
 'payments',coalesce((select jsonb_agg(jsonb_build_object('po',po_id,'amount',amount,'reference',reference)) from buying_desk.trip_payment where trip_id=t.id),'[]')) order by t.trip_number desc)
 from stock_v2.town_trip t join auth.users u on u.id=t.driver_id where t.line_plan),'[]'),
 'repairs',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'key',r.key,'job_number',r.job_number,'item',r.description,'destination',r.destination,'ref',r.ref,'supplier',r.supplier_name,'sent',s.sent_on,'closed',s.returned_on,'declined',s.declined_on,'quote',s.quote_ref,'ready',rr.repair_id is not null,'trip',rh.trip_id,'collected',rh.outcome='collected','stage',case when s.returned_on is not null then 'Returned' when rh.outcome='collected' then 'Awaiting receipt' when rh.trip_id is not null and rh.outcome is null then 'On town list' when rr.repair_id is not null or s.declined_on is not null then 'Ready for collection' when s.sent_on is null then 'Awaiting dispatch' when s.quote_ref is null then 'Awaiting quote' else 'Quoted' end) order by s.id desc)
 from stock_v2.job_supplier_line s join stock_v2.job_requirements r on r.supplier_line_id=s.id left join buying_desk.repair_ready rr on rr.repair_id=s.id
 left join lateral(select * from buying_desk.repair_handover x where x.repair_id=s.id and (x.outcome='collected' or x.outcome is null) limit 1) rh on true where s.kind='repair'),'[]'),
 'drivers',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'label',coalesce(u.raw_user_meta_data->>'full_name',split_part(u.email,'@',1)))) from auth.users u where u.id in (select user_id from public.app_user_role where lower(role_name)='driver' union select user_id from stock_v2.buying_staff_role where role_name='driver')),'[]'),
 'suppliers',coalesce((select jsonb_agg(jsonb_build_object('id',supplier_name,'label',supplier_name) order by supplier_name) from stock_v2.supplier where active),'[]'),
 'owners',coalesce((select jsonb_agg(jsonb_build_object('id',replace(o.owner_code,'TEST_',''),'label',c.company_name) order by c.company_name) from stock_v2.owner o join stock_v2.issue_company c using(owner_id) where c.enabled and o.active and o.owner_code like 'TEST\_%'),'[]'),
 'contracts',coalesce((select jsonb_agg(jsonb_build_object('id',contract_id::text,'label',contract_name) order by contract_name) from stock_v2.contracts where active),'[]'),
 'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.item_code,'label',i.item_name) order by i.item_name) from stock_v2.item i where stock_v2.po_without_job_card(i)),'[]')
);$$;
