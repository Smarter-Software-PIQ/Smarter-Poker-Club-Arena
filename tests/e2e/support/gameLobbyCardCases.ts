import { expect, test } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { gameLobbyCardBundle, serveFixtureArtwork } from './fixtureBundle';

export function registerGameLobbyCardCases() {
  // Each route/viewport has its own budget for rendering, waitlist toggles,
  // scrolling, ticker entry, keyboard focus and pointer navigation.
  for (const viewport of [
    { width: 375, height: 812 },
    { width: 812, height: 375 },
  ]) {
    for (const kind of ['cash', 'cash-full', 'cash-nlh', 'mtt', 'spin', 'sng', 'satellite']) {
      test(`selected ${kind} card survives overflowing details at ${viewport.width}px`, async ({
        page,
      }) => {
        // Linux WebKit reached the final click after 30s in CI. Preserve every
        // interaction and leave headroom for the complete journey.
        test.setTimeout(60_000);
        const bundled = await gameLobbyCardBundle();
        const readStyle = (file: string): string =>
          readFileSync(resolve(file), 'utf8').replace(
            /^\s*@import\s+(?:url\()?['"]([^'"]+)['"]\)?\s*;/gm,
            (_, imported: string) => readStyle(resolve(dirname(file), imported))
          );
        const sheets = [
          ...new Set([
            'src/styles/club-engine.css',
            'src/styles/metallic-popups.css',
            'src/components/layouts/AppLayout.module.css',
            'src/components/navigation/GlobalHeader.module.css',
            ...bundled.inputs.filter((file) => file.endsWith('.css')),
          ]),
        ];
        const css = sheets.map(readStyle).join('\n');
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.route('**/*', async (route) => {
          const url = new URL(route.request().url());
          if (
            url.hostname === 'game-card.fixture' &&
            url.pathname === '/console-art/poker-spin-nlh.webp'
          )
            return route.fulfill({
              path: resolve('src/components/lobby/console-art/poker-spin-nlh.webp'),
            });
          if (kind === 'cash-nlh') {
            if (url.pathname === '/rest/v1/rpc/fn_cash_game_lobby')
              return route.fulfill({
                json: {
                  waitlist: {
                    waiting: 2,
                    players: [
                      { user_id: 'fixture-player-1', alias: 'FixtureAce', position: 1 },
                      { user_id: 'fixture-player-2', alias: 'FixtureKing', position: 2 },
                    ],
                  },
                },
              });
            if (url.pathname === '/rest/v1/cash_games')
              return route.fulfill({
                json: { last_tick_at: new Date().toISOString(), last_tick_actions: [] },
              });
            if (url.pathname === '/rest/v1/hand_history_for_viewer')
              return route.fulfill({ json: [{ pot_size: 25 }] });
          }
          if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: null });
          if (url.hostname === 'game-card.fixture' && url.pathname === '/')
            return route.fulfill({
              contentType: 'text/html',
              // The real shell isolates route content beneath persistent chrome.
              // A dialog can be visible yet have its Close control covered by it.
              body: `<html data-kind="${url.searchParams.get('kind')}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body style="overflow:auto"><div id="ticker-root"></div><header class="header"><button style="width:100%;height:44px">Messages</button></header><main class="casinoStage"><div id="root"></div></main><nav aria-label="Fixture Footer" style="position:fixed;bottom:0;width:100%;height:60px;z-index:1000">Footer</nav></body></html>`,
            });
          const file = resolve(
            'public',
            url.pathname.replace(/^\/hub\/club-arena\//, '').replace(/^\//, '')
          );
          if (file.startsWith(resolve('public') + '/') && existsSync(file))
            return route.fulfill({ body: readFileSync(file) });
          return route.fulfill({ status: 404, body: '' });
        });
        // Registered after the catch-all, so it answers the fixture's pictures first.
        await serveFixtureArtwork(page, bundled);
        await page.setViewportSize(viewport);
        await page.goto(`http://game-card.fixture/?kind=${kind}`);
        await page.addScriptTag({ content: bundled.script });
        if (kind === 'cash-nlh') {
          const header = page.locator('.glp__head');
          const emblem = header.locator('img');
          await expect(emblem).toHaveAttribute('src', /classic-spade-chip-v1-opt-v1\.webp$/);
          await expect
            .poll(() => emblem.evaluate((img: HTMLImageElement) => img.naturalWidth))
            .toBeGreaterThan(0);
          await expect(header.getByRole('button')).toHaveCount(1);
          const close = await header
            .getByRole('button', { name: 'Close Game Lobby' })
            .boundingBox();
          expect(close!.height).toBeGreaterThanOrEqual(44);
          expect(close!.width).toBeGreaterThanOrEqual(44);
          await expect(page.getByRole('heading', { name: 'Seating & Waitlist' })).toBeVisible();
          await expect(page.getByRole('button', { name: 'Invite To Game' })).toBeVisible();
          await expect(page.locator('.glp__seating-icon svg')).toBeVisible();
          await expect(page.locator('.glp__invitebtn')).toHaveCSS(
            'border-image-source',
            /table-command-invite-v1\.webp/
          );
          await expect(
            page.getByRole('link', { name: 'Back To All Games', exact: true })
          ).toHaveCSS('border-image-source', /table-command-back-v1\.webp/);
          const facts = page.locator('.glp__command-facts');
          await expect(facts.locator('..')).toHaveCSS(
            'border-image-source',
            /table-command-panel-v1\.webp/
          );
          const game = await facts.getByRole('heading', { name: 'Game Information' }).boundingBox();
          const activity = await facts
            .getByRole('heading', { name: 'Table Activity' })
            .boundingBox();
          expect(activity!.x).toBeGreaterThan(game!.x);
          await expect(facts.locator('h3 svg')).toHaveCount(2);
          expect(activity!.y).toBeCloseTo(game!.y, 0);
          await expect(facts.getByText('Buy-In', { exact: true })).toBeVisible();
          await expect(facts.getByText('Players', { exact: true })).toBeVisible();
          const runningLines = await facts.getByText('Running', { exact: true }).evaluate((el) => {
            const text = el.ownerDocument.createRange();
            text.selectNodeContents(el);
            return text.getClientRects().length;
          });
          expect(runningLines).toBe(1);
          await expect(page.locator('.glp__rules li > svg')).toHaveCount(4);
          await expect(page.locator('.glp__waitlist .glp__wl-pos')).toHaveText(['1', '2']);
          await expect(page.getByTestId('glp-staff-tick').locator('svg')).toHaveCount(1);
        }
        const card = page.locator('.glp__arena-card');
        await expect(card, kind).toBeVisible();
        const before = await card.boundingBox();
        expect(
          before!.height,
          `${kind} selected card collapsed into its flex scroll body`
        ).toBeGreaterThan(200);
        if (kind === 'cash-full') {
          const originalUrl = page.url();
          await expect(card.getByText('Full', { exact: true }).first()).toBeVisible();
          const primary = page.getByRole('dialog').locator('button[data-zone="primaryAction"]');
          await expect(primary).toHaveAccessibleName('Join Waitlist');
          await expect(primary).toBeEnabled();
          await primary.click();
          await expect(primary).toHaveAccessibleName('Leave Waitlist');
          await expect(page).toHaveURL(originalUrl);
          await expect(page.getByTestId('fixture-waitlist-calls')).toHaveText(
            JSON.stringify([{ tableId: 'fixture-cash-full', joining: true }])
          );
          await primary.click();
          await expect(primary).toHaveAccessibleName('Join Waitlist');
          await expect(page).toHaveURL(originalUrl);
          await expect(page.getByTestId('fixture-waitlist-calls')).toHaveText(
            JSON.stringify([
              { tableId: 'fixture-cash-full', joining: true },
              { tableId: 'fixture-cash-full', joining: false },
            ])
          );
          await expect(page.getByTestId('fixture-join-table-calls')).toHaveText('[]');
        }
        if (kind === 'spin' || kind === 'sng' || kind === 'satellite') {
          await expect(card.locator('[data-zone=primaryAction]')).toContainText('11 Chips');
          await expect(card.locator('.es-invite')).toBeVisible();
          await expect(card.locator('.es-banner h2')).toHaveCSS('text-shadow', 'none');
          if (kind === 'spin') {
            await expect(card.locator('.es-banner h2')).toHaveAccessibleName('Poker Spins');
            await expect(card.locator('.es-banner')).toHaveCSS(
              'background-image',
              /poker-spin-nlh/
            );
            await card.locator('.es-banner').evaluate(async (banner) => {
              const image = new Image();
              image.src = getComputedStyle(banner).backgroundImage.match(/url\("([^"]+)"\)/)![1];
              await image.decode();
            });
            await expect(card.locator('.es-people span > img')).toHaveCount(1);
            await expect(card.locator('.es-people svg')).toHaveCount(0);
          }
          await page.locator('.es-details summary').click();
          await expect(page.locator('.es-details')).toHaveAttribute('open', '');
        }
        const scroll = page.locator('.glp__scroll');
        await scroll.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        const after = await card.boundingBox();
        expect(after!.height, `${kind} card shrank while scrolling details`).toBeCloseTo(
          before!.height,
          1
        );
        expect(
          await scroll.evaluate((el) => el.scrollHeight > el.clientHeight),
          `${kind} details remain scrollable`
        ).toBe(true);
        await expect(page.locator('.glp__close')).toBeVisible();
        await page.getByRole('button', { name: 'Close Game Lobby', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        // The real fixed ticker remains a working registration entry once the
        // modal closes; only the dialog should own their overlapping pixels.
        await expect(page.locator('.mtt-ticker')).toBeVisible();
        await page.locator('.mtt-ticker__track').click();
        await expect(page.locator('body')).toHaveAttribute('data-ticker-opened', 'true');
        await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('auto');
        const reopen = page.getByRole('button', { name: 'Open Game Lobby', exact: true });
        // Safari touch clicks need not focus buttons. Restore keyboard focus
        // from a keyboard opening, then exercise pointer entry separately.
        await reopen.focus();
        await reopen.press('Enter');
        await expect(
          page.getByRole('button', { name: 'Close Game Lobby', exact: true })
        ).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(reopen).toBeFocused();
        await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('auto');
        await reopen.click();
        await page.getByRole('link', { name: 'Back To All Games', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(errors).toEqual([]);
      });
    }
  }
}
