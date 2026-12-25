import { expect, type Locator, type Page, type Response } from '@playwright/test';

/** Observe the ledger read caused by this tab before classifying its result. */
export async function openTradeRecord(page: Page, tablist: Locator): Promise<Response> {
  const [feed] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().includes('/rest/v1/rpc/fn_cashier_history_feed'),
      { timeout: 30_000 }
    ),
    tablist.getByRole('tab', { name: 'Transaction History', exact: true }).click(),
  ]);
  await expect(page.getByRole('tabpanel', { name: 'Transaction History' })).toHaveAttribute(
    'aria-busy',
    'false',
    { timeout: 30_000 }
  );
  return feed;
}

/** Today can have zero entries while earlier dates still have receipts. */
export function emptyTradeRecordMessage(filter: {
  p_kind: string;
  p_from: string | null;
  p_person: string | null;
}) {
  return filter.p_kind === 'all' && filter.p_from === null && filter.p_person === null
    ? 'No Transactions Recorded Yet.'
    : 'No Transactions Match These Filters.';
}
