-- Keep the BO book number on either supplier invoice when Admin reconciles cash.
create or replace view buying_desk.finance_document_reference with(security_invoker=true) as
WITH source AS (
         SELECT 'stock_note'::text AS kind,
            l.document_id::text AS source,
            l.order_line_id
           FROM stock_v2.demo_grv_line_link l
        UNION ALL
         SELECT 'job_note'::text,
            j.receipt_id::text AS receipt_id,
            j.order_line_id
           FROM stock_v2.job_delivery_line j
        UNION ALL
         SELECT 'invoice'::text,
            g.grv_id::text AS grv_id,
            m.order_line_id
           FROM buying_desk.job_note_match m
             JOIN stock_v2.accounting_grv_line g ON g.id = m.invoice_line_id
        UNION ALL
         SELECT 'invoice'::text,
            g.grv_id::text AS grv_id,
            l.order_line_id
           FROM stock_v2.accounting_grv_allocation a
             JOIN stock_v2.accounting_grv_line g ON g.id = a.grv_line_id
             JOIN stock_v2.document_line d ON d.line_id = a.receipt_line_id
             JOIN stock_v2.demo_grv_line_link l USING (document_id)
             JOIN stock_v2.order_line ol ON ol.order_line_id = l.order_line_id AND ol.item_id = d.item_id
        UNION ALL
         SELECT 'invoice'::text,
            r.posting_result ->> 'grv_id'::text,
            l.order_line_id
           FROM stock_v2.receipt_verification r
             CROSS JOIN LATERAL stock_v2.po_receipt_rows(r.receipt_action, r.payload) l(order_line_id, qty, price)
          WHERE r.status = 'posted'::text AND (r.posting_result ->> 'grv_id'::text) IS NOT NULL
        )
 SELECT DISTINCT s.kind,
    s.source,
    b.requisition_no
   FROM source s
     JOIN buying_desk.issue_line i USING (order_line_id)
     JOIN buying_desk.bo b ON b.document_id = i.bo_id
  WHERE b.finance_aid
union all
select 'invoice',i.grv::text,b.paper
from buying_desk.diesel_invoice i join buying_desk.diesel_load l on l.receipt=i.receipt
join buying_desk.diesel_po p on p.id=l.po join buying_desk.diesel_bo b on b.id=p.bo
where b.funded and b.paper is not null;
