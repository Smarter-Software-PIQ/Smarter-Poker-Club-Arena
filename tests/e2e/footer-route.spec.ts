import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * THE FRAME, NOT THE BOX (2026-09-09). This spec used to prove the footer by
 * asserting that the nav's bounding box reaches the bottom of the viewport. It
 * did, on every run, while the painted frame floated above the edge with the
 * lobby showing through: the transparent safe-area padding inside the box
 * reached the edge and the artwork did not. The box is the wrong thing to
 * measure. A player sees the artwork, so that is what is asserted now, on the
 * default phone and on the narrowest one, where the 44px touch floor is taller
 * than the artwork's own height and used to leave its slack under the frame.
 */
async function expectFrameOnTheBottomEdge(page: Page, nav: Locator) {
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  /* Where a fixed element at bottom: 0 lands is the bottom edge. The viewport
     height is not: WebKit's mobile emulation reports it 12px taller than the
     layout viewport fixed elements attach to, while Chromium reports them
     equal, so a comparison against the number fails on the one engine an iPad
     actually runs. */
  const edgeBottom = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:1px;pointer-events:none';
    document.body.appendChild(probe);
    const edge = probe.getBoundingClientRect().bottom;
    probe.remove();
    return edge;
  });
  // The diamond overlay is a second image; measure the approved base frame.
  const artwork = nav.locator('picture').locator('..');
  await expect(artwork).toHaveCount(1);
  const frame = await artwork.boundingBox();
  expect(frame).not.toBeNull();
  expect(
    Math.abs(frame!.y + frame!.height - edgeBottom),
    'strip between the painted frame and the bottom edge'
  ).toBeLessThan(1);

  // The box is still fixed to the edge as well; it just is not the evidence.
  const navBox = await nav.boundingBox();
  expect(navBox).not.toBeNull();
  expect(Math.abs(navBox!.y + navBox!.height - edgeBottom)).toBeLessThan(4);
}

test.describe('Club Arena footer route contract', () => {
  test('the production-safe probe route renders one fixed complete footer', async ({ page }) => {
    await page.goto('dev/footer');
    await expect(page).toHaveURL(/\/hub\/club-arena\/dev\/footer\/?$/);

    const nav = page.getByRole('navigation', { name: 'Poker Arena' });
    await expect(nav).toHaveCount(1);
    await expect(nav).toBeVisible();
    await expect(nav).toHaveCSS('position', 'fixed');
    await expect(nav.locator('[data-footer-control]')).toHaveCount(6);

    await expectFrameOnTheBottomEdge(page, nav);

    const viewport = page.viewportSize();
    for (const control of await nav.locator('[data-footer-control]').all()) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(-1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
  });

  test('Game Lobby keeps the current query-scoped club', async ({ page }) => {
    await page.goto('dev/footer?club=kings-club');
    const nav = page.getByRole('navigation', { name: 'Poker Arena' });
    const lobby = nav.getByRole('link', { name: 'Game Lobby' });
    await expect(lobby).toHaveAttribute('href', '/hub/club-arena/clubs/kings-club');
    await expect(nav.locator('[data-footer-control="game-lobby"]')).toHaveCount(1);
    await expect(nav.getByRole('link', { name: 'Market', exact: true })).toHaveCount(0);
    // A second club must replace the previous destination immediately.
    await page.goto('dev/footer?club=deep-stack-society');
    await expect(lobby).toHaveAttribute('href', '/hub/club-arena/clubs/deep-stack-society');
  });

  test.describe('on the narrowest phone', () => {
    test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });

    test('the touch floor leaves its slack above the frame, never under it', async ({ page }) => {
      await page.goto('dev/footer');
      const nav = page.getByRole('navigation', { name: 'Poker Arena' });
      await expect(nav).toBeVisible();
      await expectFrameOnTheBottomEdge(page, nav);
    });
  });
});

test('routed content reserves the footer exactly once through both scroll directions', async ({
  page,
}) => {
  const { readFileSync } = await import('node:fs');
  const sheets = [
    'styles/globals.css',
    'styles/club-engine.css',
    'components/layouts/AppLayout.module.css',
    'components/layouts/StandardContentLayout.module.css',
    'components/lobby/ArenaWorkspace.css',
    'components/club/ClubBottomNav.module.css',
    'pages/PlayerWalletArena.css',
    'pages/LeaderboardPage.css',
    'pages/NotificationsPage.css',
    'pages/ClubHomePage.css',
    'pages/CashierTradePage.module.css',
    'pages/ClubSettingsPage.css',
    'pages/tournament/TournamentDetails.css',
    'pages/ReportReviewPage.css',
    'pages/LightningEntryPage.css',
    'pages/club/ClubDashboard.module.css',
    'pages/BlacklistManagerPage.module.css',
  ]
    .map((file) => readFileSync('src/' + file, 'utf8'))
    .join('\n');
  for (const [width, height, inset] of [
    [320, 640, 0],
    [390, 844, 34],
    [844, 390, 20],
    [1280, 900, 0],
  ]) {
    await page.setViewportSize({ width, height });
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>
    ${sheets.replace(/env\(safe-area-inset-bottom[^)]*\)/g, inset + 'px')}
    .legacy { min-height: 100dvh; padding-bottom: 120px }
    </style><div class="layout"><header style="height:60px"></header>
    <main class="main casinoStage" id="main-content"><div id="route"><div id="content"></div></div></main></div>
    <nav class="bottomNav" data-footer-hidden="false"></nav>`);
    const cases = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const route = document.getElementById('route')!;
      const content = document.getElementById('content')!;
      const footer = document.querySelector('nav')!;
      return [
        'wallet-page arena-workspace',
        'pageContainer',
        'legacy',
        'arena-workspace dashboard',
        'arena-workspace lightning-entry-page',
        'tournament-details arena-workspace error',
        'tournament-details arena-workspace loading',
        'club-settings-page arena-workspace',
        'report-review-page arena-workspace',
        'page arena-workspace',
        'ca-notif arena-workspace',
        'leaderboard-page has-sticky-prize-bar',
        'page simple arena-workspace',
      ].map((name) => {
        main.classList.toggle('mainFlush', name.startsWith('ca-notif'));
        route.className = name;
        const panels: Record<string, string> = {
          'arena-workspace dashboard': 'chat',
          'arena-workspace lightning-entry-page': 'lightning-entry',
          'report-review-page arena-workspace': 'report-workspace',
          'page arena-workspace': 'workspace',
        };
        content.className = panels[name] ?? '';
        content.style.height = '48px';
        route.querySelector('aside')?.remove();
        if (name.includes('settings') || name.includes('prize-bar') || name.includes('simple')) {
          const bar = document.createElement('aside');
          bar.className = name.includes('settings')
            ? 'unsaved-bar'
            : name.includes('simple')
              ? 'dock'
              : 'lb-sticky-prize-dock';
          bar.style.height = name.includes('settings')
            ? '62px'
            : name.includes('simple')
              ? '100px'
              : '48px';
          route.append(bar);
        }
        const shortOverflow = document.documentElement.scrollHeight - innerHeight;
        content.style.height = '2400px';
        const fullHeight = document.documentElement.scrollHeight;
        for (const hidden of [true, false]) {
          footer.dataset.footerHidden = String(hidden);
          footer.style.transform = hidden ? 'translateY(100%)' : 'none';
          document.documentElement.style.setProperty(
            '--ca-bottom-chrome-h',
            hidden ? '0px' : footer.offsetHeight + 'px'
          );
          window.scrollTo({ top: hidden ? 400 : fullHeight, behavior: 'instant' });
          if (document.documentElement.scrollHeight !== fullHeight)
            throw Error(name + ' changed document height');
        }
        const dock = route.querySelector('aside');
        const edge = (dock?.getClientRects().length ? dock : footer).getBoundingClientRect().top;
        return {
          name,
          shortOverflow,
          gap:
            edge -
            content.getBoundingClientRect().bottom +
            parseFloat(getComputedStyle(content).paddingBottom),
        };
      });
    });
    for (const { name, shortOverflow, gap } of cases) {
      const context = width + ' ' + name;
      expect.soft(shortOverflow, context).toBeLessThanOrEqual(1);
      expect.soft(gap, context).toBeGreaterThanOrEqual(-1);
      expect.soft(gap, context).toBeLessThanOrEqual(24);
    }
  }
});

test('pages without navigation end after their content', async ({ page }) => {
  const { readFileSync } = await import('node:fs');
  const styles = [
    'styles/globals.css',
    'components/layouts/AppLayout.module.css',
    'pages/SimPage.css',
    'pages/share/HandReplayerPage.css',
    'pages/share/SharedHandReplayPage.css',
  ]
    .map((file) => readFileSync('src/' + file, 'utf8'))
    .join('\n');
  await page.setViewportSize({ width: 320, height: 640 });
  for (const name of [
    'sim-page',
    'arena-workspace hand-replayer-workspace',
    'arena-workspace shared-replay-workspace',
    'main casinoStage',
  ]) {
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1">
      <style>${styles}</style><main class="${name}"><div id="content" style="height:1600px"></div></main>`);
    const gap = await page.evaluate(() => {
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
      return (
        document.querySelector('main')!.getBoundingClientRect().bottom -
        document.querySelector('#content')!.getBoundingClientRect().bottom
      );
    });
    expect.soft(gap, name).toBeGreaterThanOrEqual(0);
    expect.soft(gap, name).toBeLessThanOrEqual(16);
  }
});
