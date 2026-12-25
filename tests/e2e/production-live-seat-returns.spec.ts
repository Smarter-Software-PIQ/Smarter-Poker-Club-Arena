import { expect, test } from '@playwright/test';
import { requirePlayableTables, TABLE_READINESS_TIMEOUT } from './support/servingTableReadiness';
import { isReadOnlySpectatorSocketType } from './support/spectatorSocketRead';
import { openLobbyGameSection } from './support/lobbyGameSections';
import { CASH_TABLE_CARD_SELECTOR } from './support/cashTableCandidates';
import { prepareCashLobbyActions } from './support/cashLobbyOverlays';
import { diamondEntryRead, settleDiamondSpinsOffer } from './support/diamondInvitationOffer';
import { lobbyTabLabel } from './support/lobbyGameTabs';
import { missingFixtureError, proveCashSubjectAbsence } from './support/productionFixture';

/**
 * A LIVE SEAT COMES BACK ON THE PUBLISHED CLIENT (Dan 2026-12-24).
 *
 * No chips are spent and nobody is seated: this browser alone is ANSWERED that
 * its isolated account holds a seat at a real live table. Everything after the
 * answer is the published client: the retry, the pill and the tap. Every write
 * that could reach a seat, a wallet or the engine is refused.
 */
test.beforeAll(async () => {
  if (process.env.E2E_REQUIRE_AUTH === '1') {
    test.setTimeout(TABLE_READINESS_TIMEOUT);
    await requirePlayableTables();
  }
});

const CLUB_ID = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
test.use({ viewport: { width: 393, height: 852 }, trace: 'off', video: 'off' });

test('a failed seat read is asked again, the pill returns and one tap is back at the table', async ({
  page,
  context,
}, info) => {
  test.setTimeout(150_000);
  expect(
    /^ca-customization-cert-postdeploy-.*@example\.invalid$/.test(process.env.SP_EMAIL || '')
  ).toBe(true);

  await context.routeWebSocket(
    (url) => url.hostname === 'engine.smarter.poker',
    (client) => {
      const server = client.connectToServer();
      server.onMessage((message) => client.send(message));
      client.onMessage((message) => {
        let type = '';
        try {
          type = String(JSON.parse(String(message)).type || '');
        } catch {
          /* refused below */
        }
        if (!isReadOnlySpectatorSocketType(type, message)) return;
        server.send(message);
      });
    }
  );
  await context.route(
    /engine\.smarter\.poker\/|\/rest\/v1\/(?:table_seats|tournament_players|wallet_transactions|rpc\/[a-z_]*(?:seat|join|buy|leave|rebuy|cash|register|waitlist)[a-z_]*)(?:[/?#]|$)/,
    async (route) =>
      ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())
        ? route.fallback()
        : route.abort('blockedbyclient')
  );

  let seatAt: string | null = null;
  let refusals = 0;
  let answers = 0;
  await context.route('**/rest/v1/table_seats?**', async (route) => {
    const url = new URL(route.request().url());
    const select = (url.searchParams.get('select') || '').replace(/\s+/g, '');
    if (!seatAt || select !== 'table_id,joined_at,leave_pending') return route.fallback();
    const headers = { 'access-control-allow-origin': '*' };
    if (refusals === 0) {
      refusals++;
      return route.fulfill({ status: 500, headers, json: { message: 'controlled failure' } });
    }
    answers++;
    return route.fulfill({
      status: 200,
      headers,
      json: [{ table_id: seatAt, joined_at: new Date().toISOString(), leave_pending: false }],
    });
  });

  const cashCatalogue = page
    .waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          url.pathname.endsWith('/rest/v1/tables') &&
          (url.searchParams.get('select') || '')
            .replace(/\s+/g, '')
            .startsWith('id,name,game_variant,') &&
          url.searchParams.get('tournament_id') === 'is.null'
        );
      },
      { timeout: 35_000 }
    )
    .then(async (response) => {
      const rows: unknown = response.ok() ? await response.json() : null;
      return Array.isArray(rows) ? rows : null;
    })
    .catch(() => null);
  const offer = diamondEntryRead(page);
  await page.goto(`clubs/${CLUB_ID}`, { waitUntil: 'domcontentloaded' });
  await prepareCashLobbyActions(page);
  await openLobbyGameSection(page, 'ALL');
  await settleDiamondSpinsOffer(page, offer);
  await page.getByRole('tab', { name: lobbyTabLabel('ALL'), exact: true }).click();
  const cards = page.locator(`${CASH_TABLE_CARD_SELECTOR}:visible`);
  await cards
    .first()
    .waitFor({ state: 'visible', timeout: 30_000 })
    .catch(() => {});
  const ids = (
    await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-id')))
  ).filter((id): id is string => /^[0-9a-f-]{36}$/i.test(id || ''));
  if (ids.length === 0)
    throw missingFixtureError(proveCashSubjectAbsence(ids, await cashCatalogue), {
      selector: 'The returning seat needs one live cash table in the lobby',
      considered: ids,
    });

  const lobbyPath = new URL(page.url()).pathname;
  const pill = page.locator(`.table-tab-bar:visible [data-tabid="${ids[0]}"]`);
  await expect(pill).toHaveCount(0);
  seatAt = ids[0];
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));

  // The first answer is a failure; only the client's own retry can bring this.
  await expect(pill).toBeVisible({ timeout: 25_000 });
  expect({ refusals, answered: answers > 0 }).toEqual({ refusals: 1, answered: true });
  expect(new URL(page.url()).pathname, 'the pill appears; the player is never moved').toBe(
    lobbyPath
  );
  await info.attach('live-seat-pill-in-the-lobby.png', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await pill.click();
  await expect(page).toHaveURL(new RegExp(`/table/${ids[0]}(?:[?#]|$)`), { timeout: 30_000 });
  await expect(page.locator('.table-surface:visible')).toBeVisible({ timeout: 30_000 });
});
