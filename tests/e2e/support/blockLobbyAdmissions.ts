import type { Page } from '@playwright/test';

const admissionPaths = new Set([
  '/rest/v1/rpc/fn_cash_game_join',
  '/rest/v1/rpc/atomic_table_buyin',
  '/rest/v1/rpc/fn_lightning_join',
  '/rest/v1/rpc/fn_lightning_buy_in',
]);

/** A request observer alone reports a regression after the server can act.
 * Stop the request before dispatch and still fail the caller's zero-call assertion. */
export async function blockLobbyAdmissions(page: Page): Promise<string[]> {
  const attempts: string[] = [];
  await page.route(
    (url) => admissionPaths.has(url.pathname),
    async (route) => {
      attempts.push(new URL(route.request().url()).pathname);
      await route.abort('blockedbyclient');
    }
  );
  return attempts;
}
