import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { lobbyRowsBundle, serveFixtureArtwork } from './fixtureBundle';

export function registerCompactLobbyRowsCases() {
  test('phone lobby keeps the crown clear, MTT images painted and italic NLH intact', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(2027, 2, 30, 12, 15));
    const bundle = await lobbyRowsBundle();
    const sheets = [
      'lobby/LobbyTable',
      'lobby/CompactLobbyRows',
      'tournament/MttArtwork',
      'lobby/PremiumMttRows',
      'lobby/ClubMembershipCard',
      'lobby/ClubLobbyDesign',
    ]
      .map((name) => readFileSync(`src/components/${name}.css`, 'utf8'))
      .join('\n');
    await page.route('https://fixture.invalid/**', (route) => route.fulfill({ json: null }));
    await serveFixtureArtwork(page, bundle);
    await page.route('**/roboto-condensed-latin.woff2', (route) =>
      route.fulfill({
        path: 'tests/e2e/fixtures/table-art/fonts/roboto-condensed-latin.woff2',
        headers: { 'Access-Control-Allow-Origin': '*' },
      })
    );
    await page.setViewportSize({ width: 320, height: 810 });
    for (const kind of ['tournaments', 'cash']) {
      await page.setContent(
        `<base href="https://fixture.invalid/"><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>@font-face{font-family:"Roboto Condensed";src:url(roboto-condensed-latin.woff2);font-weight:100 900}
        *{box-sizing:border-box}body{margin:0 6px}${sheets}</style>
        <body data-test-membership data-lobby-fixture="${kind}"><div id="root"></div></body>`
      );
      await page.addScriptTag({ content: bundle.script });
      const table = page.locator('.compact-lobby');
      if (kind === 'tournaments') {
        const image = table.locator('.mtt-scene > img').first();
        await expect(image).toBeVisible();
        await image.evaluate((el: HTMLImageElement) => el.decode());
        // A decoded image with empty CSS content still renders blank on WebKit.
        await expect(image).toHaveCSS('content', 'normal');
      } else {
        const title = table.locator('.premium-lobby-title-fit').filter({ hasText: /^NLH$/ });
        await expect(title).toHaveCSS('overflow', 'visible');
        await page.evaluate(() => document.fonts.ready);
        const card = page.locator('.club-membership');
        for (const width of [320, 390, 430]) {
          await page.setViewportSize({ width, height: 810 });
          await expect(async () => {
            const clear = await card.evaluate((element) => {
              const { left, width } = element.getBoundingClientRect();
              const title = element.querySelector('h1')!.getBoundingClientRect();
              const alias = element
                .querySelector('.club-membership__alias')!
                .getBoundingClientRect();
              // Crown and spade are painted into the membership background.
              return (
                title.left >= left + 0.31 * width &&
                title.right <= left + 0.65 * width &&
                title.bottom + 4 <= alias.top
              );
            });
            expect(clear).toBe(true);
          }).toPass({ timeout: 5000 });
        }
      }
    }
  });

  test('illustrated cash panels receive their own clicks on desktop and phone', async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(2027, 2, 30, 12, 15));
    const bundle = await lobbyRowsBundle();
    const sheets = [
      'common/PlayerNoteMarker',
      'lobby/LobbyTable',
      'lobby/CompactLobbyRows',
      'lobby/PremiumMttRows',
      'lobby/ClubLobbyDesign',
    ]
      .map((name) => readFileSync(`src/components/${name}.css`, 'utf8'))
      .join('\n');
    await page.route('https://fixture.invalid/**', (route) => route.fulfill({ json: null }));
    await serveFixtureArtwork(page, bundle);
    for (const width of [1440, 393]) {
      await page.setViewportSize({ width, height: 900 });
      await page.setContent(
        `<base href="https://fixture.invalid/"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0}*{box-sizing:border-box}${sheets}</style><div id="root"></div>`
      );
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
      await page.addScriptTag({ content: bundle.script });
      await expect(page.locator('.compact-lobby, .lobby-table').first()).toBeAttached();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          Array.from(document.images).map(async (img) => {
            if (!img.complete) {
              await new Promise<void>((done) => {
                img.addEventListener('load', () => done(), { once: true });
                img.addEventListener('error', () => done(), { once: true });
              });
            }
            await img.decode().catch(() => {});
          })
        );
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
      });
      for (const id of ['fixture-classic', 'fixture-madness']) {
        const row = page.locator(`tr[data-board-scene] + tr[data-id="${id}"]:visible`);
        await row.scrollIntoViewIfNeeded();
        await row.locator('.lt-fav').click({ timeout: 4000 });
        await expect(page.locator('body')).toHaveAttribute('data-favorite', id);
        await expect(page.locator('body')).not.toHaveAttribute('data-selected', 'true');
        await row.click({ timeout: 4000 });
        await expect(page.locator('body')).toHaveAttribute('data-selected', 'true');
        await page.evaluate(() => {
          delete document.body.dataset.selected;
        });
      }
    }
  });
  test('premium cash Details is contained by its own row and favorites remain separate', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 812 });
    await page.setContent(
      `<base href="https://fixture.invalid/"><meta name="viewport" content="width=device-width,initial-scale=1"><main class="club-home"><nav class="lobby-sticky-filters" aria-label="Quick Lobby Filters" hidden><button>Browse Game Types</button></nav><div class="lobby-table-wrap"><table class="compact-lobby has-premium-chassis"><tbody>${['first', 'second', 'third'].map((id) => `<tr data-game-heading="${id}" data-kind="cash"><td><span class="lt-tournament-heading"><span class="lt-tournament-icon">Cash Game</span></span></td></tr><tr data-id="${id}" data-kind="cash"><td><button class="lt-fav" aria-label="Favorite ${id}" onclick="document.body.dataset.favorite='${id}'">Star</button><button class="compact-lobby__open" aria-label="Details: ${id}" onclick="document.body.dataset.details='${id}'"><span class="premium-cash-style">Classic</span></button></td><td data-label="Stakes">1/2</td><td>6</td><td>Running</td></tr>`).join('')}</tbody></table></div></main>`
    );
    await page.addStyleTag({
      content: [
        'LobbyTable.css',
        'CompactLobbyRows.css',
        'PremiumMttRows.css',
        'StickyLobbyFilters.css',
      ]
        .map((name) => readFileSync('src/components/lobby/' + name, 'utf8'))
        .join('\n'),
    });
    const details = page.getByRole('button', { name: 'Details: third', exact: true });
    // Scrolling past the main controls reveals this rail between measuring a
    // tap and dispatching it. The same screen point must still open this game.
    const point = await details.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page
      .locator('.lobby-sticky-filters')
      .evaluate((element) => element.removeAttribute('hidden'));
    await expect(page.getByRole('button', { name: 'Browse Game Types' })).toBeVisible();
    await page.mouse.click(point.x, point.y);
    await expect(page.locator('body')).toHaveAttribute('data-details', 'third', { timeout: 1000 });
    const geometry = await details.evaluate((button) => {
      const row = button.closest('tr')!.getBoundingClientRect();
      const hit = button.getBoundingClientRect();
      return {
        width: hit.width,
        rowWidth: row.width,
        top: hit.top - row.top,
        bottom: hit.bottom - row.bottom,
      };
    });
    expect(geometry.width).toBeCloseTo(geometry.rowWidth, 0);
    expect(Math.abs(geometry.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry.bottom)).toBeLessThanOrEqual(1);
    const scroll = page.locator('.lobby-table-wrap');
    await scroll.evaluate((element) => {
      element.style.maxHeight = '160px';
      element.style.overflowY = 'auto';
    });
    for (const id of ['third', 'second', 'first']) {
      const entry = page.getByRole('button', { name: 'Details: ' + id, exact: true });
      await entry.click();
      await expect(page.locator('body')).toHaveAttribute('data-details', id);
      await page.locator('body').evaluate((element) => element.removeAttribute('data-details'));
      await entry.locator('.premium-cash-style').click();
      await expect(page.locator('body')).toHaveAttribute('data-details', id);
    }
    await details.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-details', 'third');
    await page.getByRole('button', { name: 'Favorite third', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-favorite', 'third');
  });
  test('premium MTT Details and its separate countdown both receive clicks', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.setContent(
      `<main class="club-home"><div class="lobby-table-wrap"><table class="compact-lobby has-premium-chassis"><tbody><tr data-id="fixture" data-kind="mtt"><td><button class="compact-lobby__open" aria-label="Details: Tournament" onclick="document.body.dataset.details='opened'">Tournament</button><span class="lt-name__meta"><button class="premium-lobby-start-toggle" onclick="document.body.dataset.clock='toggled'"><strong class="premium-lobby-clock__value">6:23:24</strong></button></span></td><td>10</td><td>20</td><td>Running</td></tr></tbody></table></div></main>`
    );
    await page.addStyleTag({
      content: readFileSync('src/components/lobby/PremiumMttRows.css', 'utf8'),
    });
    const crop = await page.locator('tr[data-id="fixture"]').evaluate((row) => {
      const paint = getComputedStyle(row, '::before');
      const imageHeight = Number.parseFloat(paint.backgroundSize.split(' ')[1]);
      const offset = Number.parseFloat(paint.backgroundPositionY);
      return {
        firstPixel: (-offset / imageHeight) * 793,
        lastPixel: ((row.getBoundingClientRect().height - offset) / imageHeight) * 793,
      };
    });
    expect(crop.firstPixel).toBeCloseTo(407, 0);
    expect(crop.lastPixel).toBeCloseTo(635, 0);
    await page.getByRole('button', { name: 'Details: Tournament', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-details', 'opened');
    await page.locator('.premium-lobby-start-toggle').click();
    await expect(page.locator('body')).toHaveAttribute('data-clock', 'toggled');
  });
  test('game counts stay centered under Players and row details wrap', async ({
    page,
  }, testInfo) => {
    await page.clock.setFixedTime(new Date(2027, 2, 30, 12, 15));
    const bundle = await lobbyRowsBundle();
    const fontStylesheet = readFileSync('index.html', 'utf8').match(
      /href="(https:\/\/fonts\.googleapis\.com\/css2[^"]+)"/
    )?.[1];
    expect(fontStylesheet, 'Load the same approved fonts as the real application').toBeTruthy();
    const sheets = [
      ...new Set([
        'src/components/common/PlayerNoteMarker.css',
        'src/components/lobby/LobbyTable.css',
        'src/components/lobby/CompactLobbyRows.css',
        'src/components/lobby/PremiumMttRows.css',
      ]),
    ]
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    await page.route('https://fixture.invalid/**', (route) => route.fulfill({ json: null }));
    await serveFixtureArtwork(page, bundle);
    for (const width of [320, 393, 616, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await page.setContent(
        `<base href="https://fixture.invalid/"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${fontStylesheet}"><style>html,body{margin:0;background:#000}*{box-sizing:border-box}${sheets}</style><div id="root"></div>`
      );
      await page.addScriptTag({ content: bundle.script });
      const table = page.locator(width <= 900 ? '.compact-lobby' : '.lobby-table');
      await expect(table).toBeVisible();
      await expect(table.locator('.lt-seats--game')).toHaveCount(5);
      await page.evaluate(async () => {
        const loaded = await document.fonts.load('600 12px "Roboto Condensed"');
        await document.fonts.ready;
        if (!loaded.length || !loaded.every((face) => face.status === 'loaded')) {
          throw new Error(
            'The actual Roboto Condensed face must load; fallback metrics are not proof'
          );
        }
      });
      const geometry = await table.evaluate((root) => {
        const center = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.x + r.width / 2;
        };
        return {
          deltas: [
            ...root.querySelectorAll(
              '.lt-seats--game .lt-seats__num, .lt-seats--game .lt-seats__tables'
            ),
          ].map((el) => Math.abs(center(el) - center(el.closest('td')!))),
          overflow: root.scrollWidth - root.clientWidth,
          meta: [...root.querySelectorAll('.compact-lobby__meta')].map((el) => ({
            whiteSpace: getComputedStyle(el).whiteSpace,
            height: el.getBoundingClientRect().height,
            lineHeight: parseFloat(getComputedStyle(el).lineHeight),
          })),
        };
      });
      expect(
        geometry.deltas.every((delta) => delta <= 1),
        `${width}px player center deltas: ${geometry.deltas}`
      ).toBe(true);
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      await testInfo.attach(`compact-rows-${width}px`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      const classic = table.locator('tr[data-id="fixture-classic"]');
      const heading = table.locator('tr[data-game-heading="fixture-classic"]');
      const style = classic.locator('.premium-cash-style');
      const rules = heading.locator('.lt-tournament-heading__format');
      const waiting = classic.locator('.premium-cash-waiting');
      await expect(style).toHaveText('Classic');
      await expect(rules).toHaveText('Big Blind Ante - 50% Min VPIP');
      await expect(table.locator('.lt-mine')).toHaveCount(0);
      await expect(table.locator('.lt-flag--new')).toHaveCount(0);
      await expect(page.locator('.lobby-table tr[data-id="fixture-classic"]')).toHaveClass(
        /\bis-mine\b/
      );
      await expect(heading.locator('.lt-heading-badges .player-note-marker')).toHaveCount(2);
      await expect(heading.locator('.lt-heading-badges .lt-tagged')).toBeVisible();
      await expect(waiting.locator('.premium-cash-waiting__label')).toHaveText('Waiting');
      await expect(waiting.locator('strong')).toHaveText('0');
      await expect(table.locator('tr[data-id="fixture-madness"] .premium-cash-style')).toHaveText(
        'Lightning'
      );
      await expect(
        table.locator('tr[data-id="fixture-straight-madness"] .premium-cash-style')
      ).toHaveText('Madness');
      await expect(page.locator('.lobby-table tr[data-id="fixture-straight-madness"]')).toHaveClass(
        /\bis-mine\b/
      );

      await expect(async () => {
        const titles = await table.locator('tr[data-game-heading]').evaluateAll((rows) =>
          Object.fromEntries(
            rows.map((row) => {
              const title = row.querySelector('.premium-lobby-title-fit')!;
              const style = row.nextElementSibling!.querySelector('.premium-cash-style > span')!;
              const rules = row.querySelector('.lt-tournament-heading__format');
              const badges = row
                .querySelector('.lt-heading-badges:not(:empty)')
                ?.getBoundingClientRect();
              const plate = row.querySelector('.lt-tournament-heading__guarantee')!;
              const icon = row.querySelector('.lt-tournament-icon')!.getBoundingClientRect();
              const card = row.getBoundingClientRect();
              const panel = row.nextElementSibling!;
              const price = panel.querySelector('[data-label="Stakes"]')!.getBoundingClientRect();
              const buyIn = plate.getBoundingClientRect();
              const favorite = panel.querySelector('.lt-fav')!.getBoundingClientRect();
              const line = document.createRange();
              line.selectNodeContents(title);
              const ink = line.getBoundingClientRect();
              return [
                row.getAttribute('data-game-heading')!,
                {
                  text: title.textContent,
                  size: parseFloat(getComputedStyle(title).fontSize),
                  styleSize: parseFloat(getComputedStyle(style).fontSize),
                  plateSize: parseFloat(getComputedStyle(plate).fontSize),
                  lines: line.getClientRects().length,
                  clipped: title.scrollWidth > title.clientWidth + 1,
                  fitsFrame:
                    ink.left >= card.left + 2 &&
                    ink.right <= card.right - 2 &&
                    ink.top >= card.top + 2 &&
                    ink.bottom <= price.top &&
                    icon.top >= price.top &&
                    icon.right < price.left &&
                    price.right <= buyIn.left + 1 &&
                    buyIn.right <= favorite.left + 1 &&
                    favorite.right <= card.right + 1 &&
                    icon.bottom <= style.getBoundingClientRect().top + 1,
                  fitsAboveRules:
                    !rules ||
                    title.getBoundingClientRect().bottom <= rules.getBoundingClientRect().top + 0.5,
                  badgesFit:
                    !badges ||
                    (badges.top >= (rules ?? title).getBoundingClientRect().bottom - 0.5 &&
                      badges.bottom <= price.top - 2 &&
                      badges.left >= card.left + 2 &&
                      badges.right <= card.right - 2),
                },
              ] as const;
            })
          )
        );
        for (const [id, gameTitle] of [
          ['fixture-plain-classic', 'PLO'],
          ['fixture-classic', 'PLO6'],
          ['fixture-straight-madness', 'PLO5'],
          ['fixture-madness', 'Lightning PLO'],
        ]) {
          expect(titles[id], `${width}px ${gameTitle}`).toMatchObject({
            text: gameTitle,
            lines: 1,
            clipped: false,
            fitsFrame: true,
            fitsAboveRules: true,
            badgesFit: true,
          });
        }
        for (const title of Object.values(titles)) {
          expect(title.size).toBeGreaterThan(title.styleSize);
          expect(title.size).toBeGreaterThan(title.plateSize * 1.08);
        }
      }).toPass({ timeout: 5_000 });

      // Measure the actual font ink and each field's available glass, across
      // both renderers. An ellipsis or clipped title must not count as a fit.
      const paintedFields = () =>
        table.evaluate((root) => {
          const row = root.querySelector('tr[data-id="fixture-classic"]')!;
          const title = root.querySelector('tr[data-game-heading="fixture-classic"]')!;
          const fields = [
            [
              row.querySelector('.premium-cash-style > span')!,
              row.querySelector('.premium-cash-style')!,
            ],
            [
              row.querySelector('.premium-cash-waiting__label')!,
              row.querySelector('.premium-cash-waiting')!,
            ],
            [
              row.querySelector('.premium-cash-waiting strong')!,
              row.querySelector('.premium-cash-waiting')!,
            ],
            [
              title.querySelector('.lt-tournament-heading__format')!,
              title.querySelector('.lt-tournament-heading__name')!,
            ],
          ];
          return fields.map(([text, glass]) => {
            const range = document.createRange();
            range.selectNodeContents(text);
            const ink = range.getBoundingClientRect();
            const box = glass.getBoundingClientRect();
            return {
              text: text.textContent,
              fontSize: parseFloat(getComputedStyle(text).fontSize),
              left: ink.left,
              right: ink.right,
              top: ink.top,
              bottom: ink.bottom,
              fits:
                ink.width > 0 &&
                ink.height > 0 &&
                ink.left >= box.left - 1 &&
                ink.right <= box.right + 1 &&
                ink.top >= box.top - 1 &&
                ink.bottom <= box.bottom + 1 &&
                text.scrollWidth <= text.clientWidth + 1,
            };
          });
        });
      await expect.poll(async () => (await paintedFields()).every((item) => item.fits)).toBe(true);
      const [styleInk, waitLabel, waitCount, ruleInk] = await paintedFields();
      expect(styleInk.fontSize).toBeGreaterThanOrEqual(14);
      expect(styleInk.right).toBeLessThanOrEqual(Math.min(waitLabel.left, waitCount.left) + 1);
      expect(waitLabel.bottom).toBeLessThanOrEqual(waitCount.top + 1);
      expect(ruleInk.bottom).toBeLessThan(styleInk.top);
      await testInfo.attach(`cash-style-painted-fields-${width}px`, {
        body: JSON.stringify([styleInk, waitLabel, waitCount, ruleInk]),
        contentType: 'application/json',
      });
      if (width <= 900) {
        expect(geometry.meta.every((meta) => meta.whiteSpace === 'normal')).toBe(true);
        await table.locator('.compact-lobby__open').first().click();
        await expect(page.locator('body')).toHaveAttribute('data-selected', 'true');
      }
    }
  });
  // Each profile mounts a fresh real-font fixture and captures its own proof.
  // These renders cannot share one browser test's 30-second deadline.
  // The clock is fixed, because the fixture's events start an hour from now: at noon their cards
  // name a time today, and at 11:15 PM, with notes, the weekday of tomorrow as well.
  for (const width of [320, 375, 390, 393, 616, 1024]) {
    for (const dense of [false, true]) {
      test(`tournament titles share one size and centered chips without pills or clipping at ${width}px ${dense ? 'with notes' : 'regular'}`, async ({
        page,
      }, testInfo) => {
        // Desktop WebKit also captures the full-height illustrated board on CI.
        if (width === 1024 && testInfo.project.name === 'webkit-footer') {
          test.setTimeout(90_000);
        }
        await page.clock.setFixedTime(new Date(2027, 2, 30, dense ? 23 : 12, 15));
        const bundle = await lobbyRowsBundle();
        const fontStylesheet = readFileSync('index.html', 'utf8').match(
          /href="(https:\/\/fonts\.googleapis\.com\/css2[^"]+)"/
        )?.[1];
        expect(fontStylesheet).toBeTruthy();
        const sheets = [
          'src/components/common/PlayerNoteMarker.css',
          'src/components/lobby/LobbyTable.css',
          'src/components/lobby/CompactLobbyRows.css',
          'src/components/tournament/MttArtwork.css',
          'src/components/lobby/PremiumMttRows.css',
        ]
          .map((file) => readFileSync(file, 'utf8'))
          .join('\n');
        await page.route('https://fixture.invalid/**', (route) => route.fulfill({ json: null }));
        await serveFixtureArtwork(page, bundle);
        const badges = [
          ['rebuy', 'rebuy-addon-chip-stack-v1.webp', 'Rebuy + Add On'],
          ['bounty', 'bounty-steel-target-v1.webp', 'Bounty'],
          ['pko', 'progressive-ko-v1.webp', 'Progressive Knockout'],
          ['mystery', 'mystery-chest-cobalt-v1.webp', 'Mystery Bounty'],
        ] as const;
        for (const [, file] of badges) {
          await page.route(`https://fixture.invalid/game-card-icons/${file}`, (route) =>
            route.fulfill({ path: `public/game-card-icons/${file}` })
          );
        }
        await page.route('**/rpc/fn_mtt_lobby_entry_counts', (route) => {
          const ids: string[] = route.request().postDataJSON().p_tournament_ids;
          return route.fulfill({
            json: ids.map((id) => ({
              tournament_id: id,
              entries: id === 'daily-main' ? 1598 : 0,
            })),
          });
        });
        await page.setViewportSize({ width, height: 1600 });
        // The live 390px phone leaves a 378px card after its two 6px insets.
        const inset = width === 390 ? 6 : 0;
        await page.setContent(
          `<base href="https://fixture.invalid/"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="${fontStylesheet}"><style>html,body{margin:0;background:#000}*{box-sizing:border-box}body{padding-inline:${inset}px}${sheets}</style><body data-lobby-fixture="tournaments" data-lobby-fixture-dense="${dense}"><div id="root"></div></body>`
        );
        await page.addScriptTag({ content: bundle.script });
        const table = page.locator(width <= 900 ? '.compact-lobby' : '.lobby-table');
        await expect(table.locator('tr[data-tournament-heading]')).toHaveCount(8);
        const scenes = table.locator('tr[data-mtt-artwork] .mtt-scene > img');
        await expect(scenes).toHaveCount(4);
        await expect(table.locator('.lt-mine,.lt-flag--new')).toHaveCount(0);
        await expect(table.locator('tr[data-id="free-buy"] .lt-flags')).toHaveCount(0);
        await expect(page.locator('.lobby-table tr[data-id].is-mine')).toHaveCount(dense ? 8 : 1);
        await expect(
          table.locator('tr[data-tournament-heading="free-buy"] .premium-lobby-title-fit')
        ).toHaveText('Midway Free Buy');
        await expect(
          table.locator('tr[data-tournament-heading="satellite-nightly"] .premium-lobby-title-fit')
        ).toHaveText('Satellite Into Nightly 20K');
        await page.evaluate(async () => {
          for (const weight of [400, 500, 600, 700, 800]) {
            const loaded = await document.fonts.load(`${weight} 20px "Roboto Condensed"`);
            if (!loaded.length || !loaded.every((face) => face.status === 'loaded')) {
              throw new Error('Tournament fit must use the actual Roboto Condensed face');
            }
          }
          await document.fonts.ready;
        });
        // Illustrated headers split the title and the opaque information panel. Measure their
        // own frame and note rail independently of the four split-plaque rows.
        const artwork = table.locator('tr[data-mtt-artwork]');
        await expect(artwork).toHaveCount(4);
        for (const [kind, file, label] of badges) {
          const icon = artwork.locator(`[data-tournament-icon="${kind}"]`);
          const image = icon.locator('img');
          await expect(image).toHaveAttribute('src', `/game-card-icons/${file}`);
          await image.evaluate((element: HTMLImageElement) => element.decode());
          if (label) {
            const caption = icon.locator('.lt-format-caption');
            await expect(caption).toHaveText(label);
            expect(
              await caption.evaluate((element) => {
                const labelBox = element.getBoundingClientRect();
                const iconBox = element.parentElement!.getBoundingClientRect();
                const imageBox = element.previousElementSibling!.getBoundingClientRect();
                return (
                  getComputedStyle(element).clipPath === 'none' &&
                  imageBox.height > 0 &&
                  imageBox.bottom <= labelBox.top &&
                  labelBox.bottom <= iconBox.bottom + 1 &&
                  element.scrollWidth <= element.clientWidth + 1
                );
              })
            ).toBe(true);
          }
        }
        // Exercise the optional club badge on one of the actual row layouts.
        await artwork
          .first()
          .locator('.mtt-scene')
          .evaluate((scene) => {
            const badge = document.createElement('span');
            badge.className = 'mtt-badge mtt-badge--logoUrl';
            scene.append(badge);
          });
        // Render all four illustrations for the full-table proof in one paint.
        // Four sequential WebKit scrolls each force a recapture of the large table.
        await artwork.locator('.mtt-scene > img').evaluateAll(async (images) => {
          await Promise.all(
            images.map((element) => {
              const image = element as HTMLImageElement;
              image.loading = 'eager';
              return image.decode();
            })
          );
        });
        await expect(async () => {
          const measurements = await artwork.evaluateAll((rows) =>
            rows.map((row) => {
              const scene = row.querySelector('.mtt-scene')!;
              const box = scene.getBoundingClientRect();
              const panel = scene.querySelector('.lt-mtt-panel')!;
              const panelBox = panel.getBoundingClientRect();
              const icon = panel.querySelector('.lt-tournament-icon')!.getBoundingClientRect();
              const title = scene.querySelector('.mtt-scene-title')!;
              const image = scene.querySelector(':scope > img') as HTMLImageElement;
              const copy = [
                ...scene.querySelectorAll(
                  '.mtt-scene-title,.lt-tournament-heading__format,.mtt-scene-gtd,.mtt-scene-meta'
                ),
              ];
              let bottom = box.top;
              const fits = copy.map((el) => {
                const r = el.getBoundingClientRect();
                const valid =
                  r.height > 0 &&
                  r.width > 0 &&
                  r.left >= box.left &&
                  r.right <= box.right + 1 &&
                  r.top >= bottom - 1 &&
                  r.bottom <= box.bottom + 1 &&
                  el.scrollWidth <= el.clientWidth + 1 &&
                  (panel.contains(el)
                    ? r.left >= icon.right && r.top >= panelBox.top
                    : r.bottom <= panelBox.top);
                bottom = r.bottom;
                return [el.textContent, valid] as const;
              });
              return {
                id: row.getAttribute('data-tournament-heading'),
                fits,
                split:
                  image.getBoundingClientRect().bottom <= panelBox.top + 1 &&
                  getComputedStyle(panel).backgroundColor === 'rgb(0, 16, 37)' &&
                  icon.width > 0 &&
                  icon.top >= panelBox.top &&
                  icon.bottom <= panelBox.bottom + 1,
                logoClear: [...scene.querySelectorAll('.mtt-badge--logoUrl')].every(
                  (badge) =>
                    badge.getBoundingClientRect().bottom <= title.getBoundingClientRect().top
                ),
                width: box.width,
                image: image.complete && image.naturalWidth > 0,
                font: parseFloat(getComputedStyle(title).fontSize),
                notesClear: [...row.querySelectorAll('.lt-noted,.lt-tagged')].every(
                  (mark) =>
                    mark.getBoundingClientRect().top >= bottom - 1 &&
                    mark.getBoundingClientRect().bottom <=
                      row.nextElementSibling!.getBoundingClientRect().top
                ),
              };
            })
          );
          for (const item of measurements) {
            expect(item.image, item.id!).toBe(true);
            expect(item.width).toBeGreaterThanOrEqual(Math.min(300, width - inset * 2));
            expect(item.font).toBeGreaterThanOrEqual(16);
            expect(item.logoClear, item.id!).toBe(true);
            expect(item.split, item.id!).toBe(true);
            expect(item.notesClear, item.id!).toBe(true);
            expect(item.fits.length).toBeGreaterThanOrEqual(3);
            for (const [str, fits] of item.fits)
              expect(fits, str + JSON.stringify(item)).toBe(true);
          }
        }).toPass({ timeout: 5000 });
        await expect(
          table.locator('tr[data-tournament-heading]:not([data-mtt-artwork])')
        ).toHaveCount(4);
        const footers = table.locator('tr[data-mtt-artwork] + tr[data-id]');
        await expect(footers).toHaveCount(4);
        await expect(
          table.locator('tr[data-id="daily-main"] .premium-lobby-clock__label')
        ).toHaveText(dense ? 'Starts Wed 12:15 AM' : 'Starts 1:15 PM');
        for (const footer of await footers.all()) {
          await expect(footer.locator('[data-label="Buy-In"]')).toBeHidden();
          // Two widest forms are measured as well as the one this clock shows.
          for (const startLabel of [null, 'Starts Wed 12:30 PM', 'Starts Mar 30 12:30 AM']) {
            const bounds = await footer.evaluate((row, text) => {
              const label = row.querySelector('[data-start-label] .premium-lobby-clock__label');
              const shown = label?.firstChild?.nodeValue ?? null;
              if (text && label) label.firstChild!.nodeValue = text;
              const scene = row
                .previousElementSibling!.querySelector('.mtt-scene')!
                .getBoundingClientRect();
              const panel = row.previousElementSibling!.querySelector('.lt-mtt-panel')!;
              const icon = panel.querySelector('.lt-tournament-icon')!.getBoundingClientRect();
              const star = row.querySelector('.lt-fav')!.getBoundingClientRect();
              const controls = ['.premium-lobby-start-toggle', '.lt-seats__num', '.lt-status'].map(
                (selector) => row.querySelector(selector)!.getBoundingClientRect()
              );
              const measured = {
                clean: ['::before', '::after'].every(
                  (side) => getComputedStyle(row, side).display === 'none'
                ),
                inside: controls.every(
                  (box, i) =>
                    box.width > 0 &&
                    box.height > 0 &&
                    box.top >= row.getBoundingClientRect().top &&
                    box.bottom <= scene.bottom &&
                    box.left >= (i ? controls[i - 1].right : icon.right) &&
                    box.right <= scene.right
                ),
                star:
                  star.top >= panel.getBoundingClientRect().top - 1 &&
                  star.bottom <= row.getBoundingClientRect().top + 1 &&
                  star.left >=
                    panel.querySelector('.mtt-scene-gtd')!.getBoundingClientRect().right - 1 &&
                  star.right <= scene.right + 1,
                touch: [controls[0], star].every((box) => box.width >= 44 && box.height >= 44),
                // The words themselves, not only the boxes that hold them.
                whole: [
                  '.premium-lobby-clock__label',
                  '.premium-lobby-clock__value',
                  '.lt-seats__num',
                  '.lt-status',
                ].every((selector) => {
                  const words = document.createRange();
                  words.selectNodeContents(row.querySelector(selector)!);
                  const cell = row.querySelector(selector)!.closest('td')!.getBoundingClientRect();
                  return [...words.getClientRects()].every(
                    (line) =>
                      line.width > 0 &&
                      line.left >= cell.left - 0.5 &&
                      line.right <= cell.right + 0.5
                  );
                }),
              };
              // Put back in the same breath, before the card's next tick.
              if (text && label) label.firstChild!.nodeValue = shown;
              return measured;
            }, startLabel);
            expect(bounds, `${width}px ${startLabel ?? 'as shown'}`).toEqual({
              clean: true,
              inside: true,
              star: true,
              touch: true,
              whole: true,
            });
          }
        }
        const late = table.locator('tr[data-id="long-pko"] [data-clock-tone="late"]');
        await expect(late).toContainText('Late Reg Ends');
        await expect(late.locator('.premium-lobby-clock__value')).toHaveCSS(
          'color',
          'rgb(255, 91, 110)'
        );
        const main = table.locator('tr[data-id="daily-main"]');
        await expect(main.locator('.lt-seats__num')).toHaveText('1,598');
        const toggle = main.locator('.premium-lobby-start-toggle');
        // Exercise real finger taps on the iPhone profile. Verify the hit
        // target at the measured point before sending the touch sequence.
        const activate = async (target: typeof toggle) => {
          if (!testInfo.project.use.hasTouch) return target.click();
          await expect(target).toBeVisible();
          await expect(target).toBeEnabled();
          const point = await target.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
          });
          expect(point.hit).toBe(true);
          await page.touchscreen.tap(point.x, point.y);
        };
        await activate(toggle);
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await activate(toggle);
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        await activate(main.locator('.lt-fav'));
        await expect(page.locator('body')).toHaveAttribute('data-favorite', 'daily-main');
        await expect(page.locator('body')).not.toHaveAttribute('data-selected', 'true');
        await activate(main.locator(width <= 900 ? '.compact-lobby__open' : '.lt-status'));
        await expect(page.locator('body')).toHaveAttribute('data-selected', 'true');
        const geometry = () =>
          table.locator('tr[data-tournament-heading]').evaluateAll((rows) => {
            // Range rectangles include unused font ascender and descender space.
            // Painted glyph bounds expose hidden clipping and real frame clearance.
            const glyphs = (el: Element) => {
              const canvas = document.createElement('canvas').getContext('2d')!;
              const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
              const painted: Array<{ left: number; right: number; top: number; bottom: number }> =
                [];
              let node: Node | null;
              while ((node = walker.nextNode())) {
                const text = node.textContent ?? '';
                if (!text.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                const style = getComputedStyle(node.parentElement!);
                canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
                const metrics = canvas.measureText(
                  style.textTransform === 'uppercase' ? text.toUpperCase() : text
                );
                for (const rect of range.getClientRects()) {
                  painted.push({
                    left: rect.left,
                    right: rect.right,
                    top: rect.top + metrics.fontBoundingBoxAscent - metrics.actualBoundingBoxAscent,
                    bottom:
                      rect.top + metrics.fontBoundingBoxAscent + metrics.actualBoundingBoxDescent,
                  });
                }
              }
              return {
                left: Math.min(...painted.map((r) => r.left)),
                right: Math.max(...painted.map((r) => r.right)),
                top: Math.min(...painted.map((r) => r.top)),
                bottom: Math.max(...painted.map((r) => r.bottom)),
                lines: painted.length,
              };
            };
            return rows.map((row) => {
              const card = row.getBoundingClientRect();
              const title = row.querySelector('.premium-lobby-title-fit')!;
              const text = glyphs(title);
              const titleBox = title.getBoundingClientRect();
              const scene = row.querySelector('.mtt-scene');
              const name = scene
                ? row.querySelector('.lt-mtt-context')!
                : row.querySelector('.lt-tournament-heading__name')!;
              const rule = row.querySelector('.lt-tournament-heading__format');
              const marks = [...name.querySelectorAll('.lt-noted,.lt-tagged')].map((mark) =>
                mark.getBoundingClientRect()
              );
              const iconElement = row.querySelector('.lt-tournament-icon')!;
              const icon = iconElement.getBoundingClientRect();
              const chipStyle = getComputedStyle(iconElement);
              const panel = row.nextElementSibling!.getBoundingClientRect();
              const plate = row.querySelector('.lt-tournament-heading__guarantee')!;
              const plateBox = plate.getBoundingClientRect();
              const plateInk = glyphs(plate);
              // Illustrated MTTs place the format emblem beside the price below the picture.
              // Satellite and seat-first events use a single full-color chip in the lower panel.
              const sceneBox = scene?.getBoundingClientRect();
              const meta = scene && glyphs(row.querySelector('.mtt-scene-meta')!);
              const sceneWidth = sceneBox
                ? sceneBox.width - 2 * parseFloat(getComputedStyle(scene!).paddingLeft)
                : 0;
              const ruleInk = rule && glyphs(rule);
              const copy = [text, ...(ruleInk ? [ruleInk] : [])];
              const fields = [...copy, ...marks];
              const container = row.closest('.arena-lobby-card-list,.lobby-table-wrap')!;
              const containerStyle = getComputedStyle(container);
              const contentWidth =
                container.clientWidth -
                parseFloat(containerStyle.paddingLeft) -
                parseFloat(containerStyle.paddingRight);
              return {
                id: row.getAttribute('data-tournament-heading'),
                size: parseFloat(getComputedStyle(title).fontSize),
                contentWidth,
                fit: Number(getComputedStyle(title).getPropertyValue('--fit') || 1),
                wrapped: title.getAttribute('data-fit-wrap') === 'true',
                scene: !!scene,
                targetSize: scene
                  ? title.textContent!.length <= 16
                    ? Math.min(40, Math.max(19, sceneWidth * 0.064))
                    : Math.min(34, Math.max(16, sceneWidth * 0.055))
                  : Math.min(36, Math.max(15, contentWidth * 0.049)),
                lines: text.lines,
                chip: scene
                  ? null
                  : {
                      width: icon.width,
                      height: icon.height,
                      art: chipStyle.backgroundImage,
                      size: chipStyle.backgroundSize,
                      position: chipStyle.backgroundPosition,
                      centered:
                        Math.abs((icon.left + icon.width / 2 - card.left) / card.width - 0.11) <
                        0.005,
                      inside:
                        icon.top >= panel.top &&
                        icon.bottom <= panel.bottom &&
                        icon.right < plateBox.left,
                    },
                titleFits:
                  text.left >= titleBox.left - 1 &&
                  text.right <= titleBox.right + 1 &&
                  text.top >= titleBox.top - 1 &&
                  text.bottom <= titleBox.bottom + 1 &&
                  title.scrollWidth <= title.clientWidth + 1,
                clearance:
                  sceneBox && meta
                    ? {
                        left: text.left - sceneBox.left,
                        right: sceneBox.right - text.right,
                        top: icon.top - text.bottom,
                        bottom: sceneBox.bottom - meta.bottom,
                      }
                    : {
                        left: Math.min(...fields.map((field) => field.left - icon.right)),
                        right: Math.min(
                          ...fields.map((field) => card.left + card.width * 0.652 - field.right)
                        ),
                        top: Math.min(
                          ...fields.map(
                            (field) => field.top - (card.top + card.height * (0.026 / 0.1434))
                          )
                        ),
                        bottom: Math.min(
                          ...fields.map(
                            (field) => card.top + card.height * (0.133 / 0.1434) - field.bottom
                          )
                        ),
                      },
                fieldsFit:
                  sceneBox && meta
                    ? sceneBox.width >= card.width - 4 &&
                      icon.top >= (ruleInk?.bottom ?? text.bottom) + 1 &&
                      Math.min(plateInk.left, meta.left) >= icon.right &&
                      plateInk.top >= (ruleInk?.bottom ?? text.bottom) + 1 &&
                      meta.top >= plateInk.bottom + 1 &&
                      [...copy, plateInk, meta].every(
                        (field) =>
                          field.left >= sceneBox.left + 2 &&
                          field.right <= sceneBox.right - 2 &&
                          field.top >= sceneBox.top + 2 &&
                          field.bottom <= sceneBox.bottom - 2
                      ) &&
                      marks.every(
                        (mark) =>
                          mark.top >= meta!.bottom - 1 &&
                          mark.bottom <= card.bottom + 1 &&
                          mark.left >= card.left &&
                          mark.right <= card.right
                      )
                    : fields.every(
                        (field) =>
                          field.left >= card.left + 2 &&
                          field.right <= card.right - 2 &&
                          field.top >= card.top + 2 &&
                          field.bottom <= panel.top - 1
                      ) &&
                      plateBox.top >= panel.top - 1 &&
                      plateBox.bottom <= panel.bottom,
                rulesClear: !rule || rule.getBoundingClientRect().top >= titleBox.bottom + 1,
                badgesClear:
                  !marks.length ||
                  marks.every(
                    (mark) => mark.top >= (rule?.getBoundingClientRect() ?? titleBox).bottom + 1
                  ),
                plateFits:
                  plateInk.left >= plateBox.left - 1 &&
                  plateInk.right <= plateBox.right + 1 &&
                  plateInk.top >= plateBox.top - 1 &&
                  plateInk.bottom <= plateBox.bottom + 1,
              };
            });
          });
        await expect(async () => {
          const fields = await geometry();
          for (const field of fields) {
            const label = `${width}px ${dense ? 'registered with notes' : 'regular'} ${field.id} ${JSON.stringify(field)}`;
            expect(field, label).toMatchObject({
              titleFits: true,
              fieldsFit: true,
              rulesClear: true,
              badgesClear: true,
              plateFits: true,
            });
            expect(field.lines, label).toBeLessThanOrEqual(2);
            expect(field.size, label).toBeCloseTo(field.targetSize, 1);
            if (width === 390 && field.id === 'satellite-nightly') {
              expect(field.contentWidth, label).toBe(378);
              expect(field.fit, label).toBe(1);
            }
            if (!field.scene) {
              expect(field.chip, label).toMatchObject({
                size: 'contain',
                position: '50% 50%',
                centered: true,
                inside: true,
              });
              const icon =
                field.id === 'satellite-nightly'
                  ? 'satellite'
                  : field.id === 'spin'
                    ? 'spin'
                    : 'sit';
              expect(field.chip!.art, label).toContain(icon + '-chip.webp');
              expect(field.chip!.width, label).toBeGreaterThan(30);
              expect(field.chip!.width, label).toBeCloseTo(field.chip!.height, 1);
            }
          }
          const short = fields.find((field) => field.id === 'heads-up')!;
          for (const field of fields.filter((field) => !field.scene)) {
            expect(
              field.size,
              `${width}px ${field.id} matches the two-line title size`
            ).toBeCloseTo(short.size, 1);
          }
        }).toPass({ timeout: 5_000 });
        await testInfo.attach(`tournament-title-fields-${width}px-${dense}`, {
          body: JSON.stringify(await geometry()),
          contentType: 'application/json',
        });
        await testInfo.attach(`tournament-title-cards-${width}px-${dense}`, {
          // The board is the entire fixture. Capture it at device scale without
          // scrolling the live, ticking table through a second stability check.
          body: await page.screenshot({ fullPage: true }),
          contentType: 'image/png',
        });
      });
    }
  }
}
