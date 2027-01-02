import { expect, test } from '@playwright/test';

const USER_UUID = '11111111-2222-4333-8444-555555555555';
const TABLE_UUID = '11111111-2222-4333-8444-555555555555';
const CLUSTER_UUID = '33333333-4444-4555-8666-777777777777';
const CLUB_UUID = '44444444-5555-4666-8777-888888888888';
const FIXTURE_URL = 'tests/browser/fixtures/table-invite-flows/index.html';

test.beforeEach(async ({ context }) => {
  await context.addInitScript((userId: string) => {
    const token = `e30.${btoa(
      JSON.stringify({ sub: userId, session_id: 'table-invite-e2e', exp: 4102444800 })
    )}.sig`;
    localStorage.setItem(
      'smarter-poker-auth',
      JSON.stringify({
        access_token: token,
        refresh_token: 'fixture',
        expires_at: 4102444800,
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: userId },
      })
    );
  }, USER_UUID);

  await context.route(/\/auth\/v1\//, (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { user: { id: USER_UUID } },
    })
  );

  await context.route(/\/rest\/v1\//, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': '*' };
    if (pathname.endsWith('/rpc/fn_club_invite_resolve')) {
      return route.fulfill({
        headers,
        json: {
          found: true,
          join_path: `/hub/club-arena/invite/${CLUB_UUID}?i=ABC2345&ref=77`,
        },
      });
    }
    if (pathname.endsWith('/rpc/fn_club_invite_claim')) {
      return route.fulfill({
        headers,
        json: {
          success: true,
          join_path: `/hub/club-arena/invite/${CLUB_UUID}?i=ABC2345&ref=77`,
        },
      });
    }
    if (pathname.endsWith('/rpc/get_my_full_profile')) {
      return route.fulfill({
        headers,
        json: {
          id: USER_UUID,
          username: 'Player',
          display_name: 'Player',
          alias: 'Player',
          tier: 'Newcomer',
          is_vip: false,
          created_at: '2026-01-01T00:00:00Z',
        },
      });
    }
    if (pathname.endsWith('/clubs')) {
      return route.fulfill({
        headers,
        json: [
          {
            id: CLUB_UUID,
            club_id: 77777,
            slug: 'kings-club',
            name: 'Kings Club',
            member_count: 120,
            is_public: true,
            asset: 'chips',
          },
        ],
      });
    }
    if (pathname.endsWith('/club_members')) {
      return route.fulfill({
        headers,
        json: [{ user_id: USER_UUID, status: 'active' }],
      });
    }
    return route.fulfill({ headers, json: [] });
  });
});

test('HeadsUpWaitingModal builds canonical invite URL and copies cleanly inside top-layer <dialog> even when Clipboard API is denied', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () =>
          Promise.reject(new DOMException('Write permission denied', 'NotAllowedError')),
      },
    });
    const origExec = document.execCommand.bind(document);
    (window as unknown as { __copiedText?: string; __copyInsideModal?: boolean }).__copiedText = '';
    document.execCommand = ((cmd: string) => {
      if (cmd === 'copy') {
        const active = document.activeElement as HTMLTextAreaElement | null;
        (window as unknown as { __copiedText?: string }).__copiedText = active?.value ?? '';
        (window as unknown as { __copyInsideModal?: boolean }).__copyInsideModal = Boolean(
          active?.closest('dialog:modal')
        );
        return true;
      }
      return origExec(cmd);
    }) as typeof document.execCommand;
  });

  await page.goto(`${FIXTURE_URL}#/hu-dialog`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Waiting For Opponent')).toBeVisible();
  await page.getByRole('button', { name: 'Specific Player' }).click();

  const expectedUrl = `https://smarter.poker/g/${TABLE_UUID}?i=ABC2345&invite=hu_hold_99`;
  await expect(page.getByText(expectedUrl)).toBeVisible();

  await page.getByRole('button', { name: 'Copy Link' }).click();
  // Said in the popup: a toast would sit behind the dialog.
  await expect(
    page.getByText('Game Invite Link Copied. Paste It Anywhere To Send It.')
  ).toBeVisible();

  const copied = await page.evaluate(() => ({
    text: (window as unknown as { __copiedText?: string }).__copiedText,
    insideModal: (window as unknown as { __copyInsideModal?: boolean }).__copyInsideModal,
  }));
  expect(copied.insideModal).toBe(true);
  expect(copied.text).toContain(expectedUrl);
});

test('Mobile 390px MTT display card omits front-facing .lt-invite-btn and keeps status cleanly framed', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${FIXTURE_URL}#/mobile-mtt`, { waitUntil: 'domcontentloaded' });

  // Compact mobile MTT display card renders NO front-facing Invite button
  // (Invite lives inside TournamentDetails once clicked).
  await expect(
    page.locator(".compact-lobby tr[data-kind='mtt'] [data-testid='lobby-invite-btn']")
  ).toHaveCount(0);
  await expect(page.locator(".compact-lobby tr[data-kind='mtt'] .lt-status")).toBeVisible();

  // Exercise the non-compact .lobby-table mobile MTT card CSS by hiding the
  // compact sibling so .lobby-table-wrap renders directly at 390px.
  await page.evaluate(() => {
    document.querySelector('.arena-lobby-card-list')?.remove();
  });

  await expect(
    page.locator(".lobby-table tr[data-kind='mtt'] [data-testid='lobby-invite-btn']")
  ).toHaveCount(0);

  const layout = await page.evaluate(() => {
    const statusCell = document.querySelector(
      ".lobby-table tr[data-kind='mtt'] td.lt-col-status"
    ) as HTMLElement | null;
    const row = statusCell?.closest("tr[data-kind='mtt']") as HTMLElement | null;
    const table = row?.closest('table.lobby-table') as HTMLElement | null;
    const nameCell = row?.querySelector('td.lt-col-name') as HTMLElement | null;

    // Measure standard (non-premium-chassis) mobile MTT card layout.
    const hadPremium = Boolean(table?.classList.contains('has-premium-chassis'));
    if (hadPremium && table) table.classList.remove('has-premium-chassis');
    const standardPaddingRight = nameCell ? parseFloat(getComputedStyle(nameCell).paddingRight) : 0;
    const standardStatusCellDisplay = statusCell ? getComputedStyle(statusCell).display : null;
    if (hadPremium && table) table.classList.add('has-premium-chassis');

    return {
      standardStatusCellDisplay,
      standardPaddingRight,
    };
  });

  expect(layout.standardStatusCellDisplay).toBe('none');
  expect(layout.standardPaddingRight).toBe(0);
});

test('/i/:code?next=/table/:id preserves ?next= through InviteCodePage and InvitePage directly to the table', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.sessionStorage.setItem('fixture-joined-club', '1');
  });
  const nextPath = `/table/${TABLE_UUID}?cluster=${CLUSTER_UUID}`;
  await page.goto(`${FIXTURE_URL}#/i/ABC2345?next=${encodeURIComponent(nextPath)}`, {
    waitUntil: 'domcontentloaded',
  });

  await expect(page.getByTestId('table-opened')).toHaveText(`Table Opened:${nextPath}`);
});

test('Signed-in /table/:id?i=CODE unavailable overlay shows Join Club & Open Table and routes back to table after invite join', async ({
  page,
}) => {
  const tableUrl = `/table/${TABLE_UUID}?i=ABC2345&cluster=${CLUSTER_UUID}`;
  await page.goto(`${FIXTURE_URL}#${tableUrl}`, { waitUntil: 'domcontentloaded' });

  await expect(page.getByText('Table Unavailable')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back To Lobby' })).toBeVisible();
  const joinBtn = page.getByRole('button', { name: 'Join Club & Open Table' });
  await expect(joinBtn).toBeVisible();

  await page.evaluate(() => {
    window.sessionStorage.setItem('fixture-joined-club', '1');
  });
  await joinBtn.click();

  await expect(page.getByTestId('table-opened')).toHaveText(
    `Table Opened:/table/${TABLE_UUID}?cluster=${CLUSTER_UUID}`
  );
});

// The layout of every lobby card is checked where GitHub runs it:
// tests/e2e/css/every-button-on-a-lobby-card-takes-a-tap.spec.ts.

test('Invite on a scrolled Spin and Sit N Go card opens the popup on screen and leaves the page where it was', async ({
  page,
}) => {
  await page.route('**/health', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { privateGameHolds: 1, privateSitAndGoHolds: 1 },
    })
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${FIXTURE_URL}#/lobby-cards`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('lobby-invite-btn').first()).toBeAttached();
  await page.evaluate(() => {
    const spacer = document.createElement('div');
    spacer.style.height = '2000px';
    document.body.prepend(spacer);
  });
  for (const name of ['Invite To 5 Chip Deep Stack Spin NLH', 'Invite To 50 Chip Heads-Up NLH']) {
    const invite = page.getByLabel(name).locator('visible=true').first();
    await invite.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(500);
    // A real tap: it fails when another row covers the button.
    await invite.click({ timeout: 5000 });
    const dialog = page.getByTestId('private-game-invite-modal');
    await expect(dialog).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    await expect(dialog.getByRole('button', { name: 'Share With Player' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
  }
});
