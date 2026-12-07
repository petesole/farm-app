export type MarketActivity = {
  customer_id: number; market: string; crop_id: number; crop: string; currency: string;
  entry_date: string; entry_id: string; reference: string; kind: string; sale: number; receipt: number;
};
export type StatementLine = {
  date?: string; kind: string; reference?: string; crop?: string; sale?: number; receipt?: number; balance: number;
};

export function marketStatement(activity: MarketActivity[], market: number, crop: number | null, currency: string, from: string, to: string) {
  const rows = activity.filter(row => row.customer_id === market && (!crop || row.crop_id === crop)
    && row.currency === currency && (!to || row.entry_date <= to))
    .sort((a,b) => a.entry_date.localeCompare(b.entry_date) || a.entry_id.localeCompare(b.entry_id) || a.crop_id-b.crop_id);
  let balance = 0, opening = 0, sales = 0, receipts = 0;
  const lines: StatementLine[] = [];
  for (const row of rows) {
    const debit = Math.round(Number(row.sale)*100), credit = Math.round(Number(row.receipt)*100);
    balance += debit-credit;
    if (from && row.entry_date < from) {
      opening = balance;
      continue;
    }
    sales += debit;
    receipts += credit;
    lines.push({date:row.entry_date, kind:row.kind, reference:row.reference, crop:row.crop,
      sale:debit/100, receipt:credit/100, balance:balance/100});
  }
  return [
    {kind:'Opening balance', date:from || undefined, balance:opening/100},
    ...lines,
    {kind:'Closing balance', date:to || undefined, sale:sales/100, receipt:receipts/100, balance:balance/100}
  ] as StatementLine[];
}
