import { expect, test } from '@playwright/test';

// The UI test intercepts all Supabase traffic. The corresponding PostgreSQL test
// exercises the actual RPCs, roles, source guards and Cashbook state changes.
for (const width of [1280, 390]) {
  test('select outstanding casual jobs and submit the exact request at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    const job = (id: number, day: string, week: string, trace: string, company: string, status = 'Unpaid') => ({
      source_id: String(id), source_type: 'App', labour_date: day, week_start: week, labour_week: '26/50',
      tracecode_name: trace, field_name: trace + ' field', farm_name: 'Heyshott', crop_name: 'Maize',
      activity_name: 'Weeding', season_name: 'Summer', company, payment_status: status,
      unit_cost: 5, total_cost: 15, labour_qty: 3, kgs: null,
    });
    const jobs = [
      job(1,'2026-12-06','2026-12-05','HSCP1','JS'),
      job(2,'2026-12-06','2026-12-05','HSCP1','JS'),
      job(3,'2026-12-06','2026-12-05','HSCP2','AO'),
      job(4,'2026-12-11','2026-12-05','HSCP3','JS','Requested'),
      job(5,'2026-12-12','2026-12-12','HSCP4','JS'),
    ];
    for (let id = 6; id < 57; id++) jobs.push(job(id,'2026-12-10','2026-12-05','Field '+id,'JS'));
    let draft: typeof jobs = [];
    let submitted = false;
    await page.route('**/*.supabase.co/**', async route => {
      const rpc = new URL(route.request().url()).pathname.split('/').pop();
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: {
          'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS',
          'access-control-allow-headers': '*',
        } });
      }
      let result: unknown = [];
      if (rpc === 'labour_payment_outstanding') result = jobs;
      if (rpc === 'labour_payment_read') result = draft.length && !submitted
        ? { id: 'draft-1', request_number: 1, requested_date: '2026-12-13', lines: draft } : null;
      if (rpc === 'labour_payment_change') {
        const input = route.request().postDataJSON();
        if (input.p_action === 'add') {
          expect(input.p_date).toBe('2026-12-13');
          const ids = input.p_sources.map((source: { source_id: string }) => source.source_id).sort();
          expect(ids).toEqual(['1','2','3']);
          draft = jobs.filter(row => ids.includes(row.source_id));
          draft.forEach(row => { row.payment_status = 'Requested'; });
        } else {
          expect(input.p_action).toBe('submit');
          expect(input.p_request).toBe('draft-1');
          submitted = true;
        }
        result = 1;
      }
      await route.fulfill({ json: result });
    });
    await page.goto('/labour-payments');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const select = (name: string) => page.getByLabel(name, { exact: true });
    await expect(page.getByText('HSCP1', { exact: true }).filter({ visible: true }).last()).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Select' }).first()).toBeEnabled();
    await page.getByRole('checkbox', { name: 'Select' }).first().click();
    await expect(page.getByText(/1 selected.*30\.00/)).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select' }).first().click();
    await select('Filter by').selectOption('week');
    await select('Work week').selectOption('2026-12-05');
    await expect(select('Work week').locator('option:checked')).toHaveText('05/12/2026 – 11/12/2026');
    await button('Check All').click();
    await expect(page.getByText(/53 selected.*810\.00/)).toBeVisible();
    await button('Next').click();
    await expect(page.getByRole('checkbox', { checked: true }).first()).toBeVisible();
    await button('Uncheck All').click();
    await select('Filter by').selectOption('day');
    await select('Work date').selectOption('2026-12-06');
    await select('Company').selectOption('AO');
    await expect(select('Field').locator('option')).toHaveCount(2);
    await button('Check All').click();
    await expect(page.getByText(/1 selected.*15\.00/)).toBeVisible();
    await select('Company').selectOption('');
    await button('Check All').click();
    await expect(page.getByText(/2 selected.*45\.00/)).toBeVisible();
    await select('Requested payment date').fill('13/12/2026');
    await button('Confirm Payment Request').click();
    await expect(page.getByText(/Request total.*45\.00/)).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Select' }).first()).toBeDisabled();
    await button('Send to Cashbook').click();
    await expect(page.getByText('Request 1 sent to Cashbook.')).toBeVisible();
    await expect(button('Check All')).toBeDisabled();
    expect(submitted).toBe(true);
  });
}
