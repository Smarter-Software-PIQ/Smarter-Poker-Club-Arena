import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { diamondPackCardsFixture } from './helpers/diamond-pack-cards-fixture.mjs';

const checkoutCss = readFileSync('src/components/vip/DiamondTopUpModal.css', 'utf8');

test.describe('mobile Diamond Store', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('keeps a secure, touch-safe checkout catalog inside the phone viewport', async ({
    page,
  }) => {
    await page.route('http://club-arena.test/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.startsWith('/assets/') || pathname.startsWith('/images/')) {
        await route.fulfill({ body: readFileSync(resolve('public', `.${pathname}`)) });
        return;
      }
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><html></html>' });
    });
    await page.goto('http://club-arena.test/');
    const packs = [
      ['Pocket Change', '100', '$0.99'],
      ['First Stack', '500', '$3.99'],
      ['Table Builder', '1,400', '$7.99'],
      ['Most Popular', '3,750', '$14.99'],
      ['High Roller', '8,500', '$29.99'],
      ['Diamond Vault', '20,000', '$49.99'],
    ];
    await page.setContent(`
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <style>${checkoutCss}</style>
      <div class="diamond-modal-overlay">
        <section class="diamond-modal" role="dialog" aria-label="Add Diamonds">
          <header class="diamond-modal__header"><div><span class="diamond-modal__eyebrow">Secure Player Checkout</span><h2>Add Diamonds</h2></div><button class="diamond-modal__close">Close</button></header>
          <div class="diamond-modal__body">
            <p class="diamond-modal__desc">Choose A Pack. Secure Checkout Confirms The Price Before Payment, Then Your Balance Updates From The Server.</p>
            <div class="diamond-modal__grid">
              ${packs
                .map(
                  ([name, amount, price], index) => `
                  <article class="diamond-package ${index === 3 ? 'diamond-package--popular' : ''}">
                    ${index === 3 ? '<span class="diamond-package__badge">Most Popular</span>' : ''}
                    <div class="diamond-package__amount">
                      <span class="diamond-package__art" data-tier="${index}" style="--diamond-package-atlas: url('/images/marketplace/diamond-packages/diamond-package-atlas-v1.webp')" aria-hidden="true"></span>
                      <span class="diamond-package__diamond-copy">
                        <strong class="diamond-package__diamonds">${amount} Diamonds</strong>
                        ${index > 1 ? '<span class="diamond-package__bonus">Bonus Included</span>' : ''}
                      </span>
                    </div>
                    <span class="diamond-package__name">${name}</span>
                    <button class="diamond-package__btn">${price}</button>
                  </article>`
                )
                .join('')}
            </div>
          </div>
          <footer class="diamond-modal__trust"><span>Secure Checkout</span><span>Server-Priced</span><span>Permanent Balance</span></footer>
        </section>
      </div>
    `);

    await expect(page.locator('.diamond-modal')).toHaveCSS('width', '390px');
    await expect(page.locator('.diamond-modal')).toHaveCSS('height', '844px');
    const columns = await page
      .locator('.diamond-modal__grid')
      .evaluate(
        (node) => getComputedStyle(node).gridTemplateColumns.split(' ').filter(Boolean).length
      );
    expect(columns).toBe(2);
    const descriptionBox = await page.locator('.diamond-modal__desc').boundingBox();
    expect(descriptionBox?.height).toBeGreaterThanOrEqual(55);
    for (const selector of ['.diamond-modal__close', '.diamond-package__btn']) {
      const box = await page.locator(selector).first().boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(43.9);
    }
    const popularBadgeBox = await page.locator('.diamond-package__badge').boundingBox();
    const popularCopyBox = await page
      .locator('.diamond-package--popular .diamond-package__diamond-copy')
      .boundingBox();
    expect((popularBadgeBox?.y || 0) + (popularBadgeBox?.height || 0)).toBeLessThanOrEqual(
      popularCopyBox?.y || 0
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await expect(page.locator('.diamond-modal__header')).toBeVisible();
    await expect(page.locator('.diamond-modal__trust')).toBeVisible();

    if (process.env.CAPTURE_CUSTOMIZATION_VISUALS) {
      await page.screenshot({ path: 'test-results/diamond-checkout-mobile.png' });
    }

    // A shorter phone keeps the hardware/header fixed and gives scrolling to
    // the package rail—not to the page underneath the checkout.
    await page.setViewportSize({ width: 390, height: 667 });
    expect(
      await page
        .locator('.diamond-modal__grid')
        .evaluate((node) => node.scrollHeight > node.clientHeight)
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(667);
    await expect(page.locator('.diamond-modal__header')).toBeVisible();
    await expect(page.locator('.diamond-modal__trust')).toBeVisible();
  });
});

/**
 * The words on a pack card stay on the black plate. Until 2026-12-23 the art and the copy shared one
 * row of the square shell, which left the copy about 60px on a phone, so "Diamonds" and the bonus ran
 * over the metal frame and the blue gem. Measured on the real components, by the text itself.
 */
const LADDER: Array<[string, number, number]> = [
  ['micro', 100, 1],
  ['small', 500, 5],
  ['medium', 1000, 10],
  ['standard', 2500, 25],
  ['large', 5000, 50],
  ['value', 10000, 100],
  ['premium', 25000, 250],
  ['whale', 50000, 500],
];
const packsFor = (bonusLabel: string | undefined, bonus: (diamonds: number) => number) =>
  LADDER.map(([id, diamonds, priceUsd]) => ({
    id,
    name: id[0].toUpperCase() + id.slice(1),
    diamonds,
    bonus: bonus(diamonds),
    bonusLabel,
    priceUsd,
    priceCents: priceUsd * 100,
    popular: id === 'standard',
    cardCheckoutReady: true,
    diamondCheckoutReady: false,
  }));
const BUYERS = {
  'first purchase': packsFor('First Pack', (d) => (d === 50000 ? 5000 : Math.min(d, 2500))),
  VIP: packsFor('+10% VIP', (d) => d / 10),
  // The longest amount with the longest bonus line, on every card.
  'longest values': packsFor('First Pack', () => 5000).map((p) => ({ ...p, diamonds: 50000 })),
};
const PLAN = (planKey: string, priceUsd: number) => ({
  id: `vip-${planKey}`,
  planKey,
  checkoutPlan: `vip-${planKey}`,
  cardCheckoutReady: true,
  diamondCheckoutReady: false,
  name: `${planKey} VIP`,
  period: 'Per Term',
  priceUsd,
  priceDiamonds: priceUsd * 100,
  features: ['VIP'],
});

async function openPackCards(page: Page, view: 'top-up' | 'vault', buyer: keyof typeof BUYERS) {
  page.on('pageerror', (error) => {
    throw error;
  });
  const fixture = await diamondPackCardsFixture();
  await page.route('**/*', async (route) => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== 'club-arena.test') return route.abort();
    if (pathname.startsWith('/assets/') || pathname.startsWith('/images/'))
      return route.fulfill({ path: resolve('public', `.${pathname}`) });
    if (pathname === '/api/club-arena/store-catalog')
      return route.fulfill({
        json: {
          success: true,
          warnings: [],
          diamondCatalogSource: 'database',
          chipPackages: [],
          diamondsPerDollar: 100,
          diamondPackages: BUYERS[buyer],
          vipPlans: [PLAN('monthly', 20), PLAN('yearly', 200), PLAN('lifetime', 500)],
          shopCategories: [
            { name: 'Time Banks', grantType: 'time_bank', grantUnit: 'uses', secondsPerUse: 20 },
            { name: 'Throwables', grantType: 'throwable', grantUnit: 'throws' },
          ],
        },
      });
    return route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><div id="root"></div>',
    });
  });
  await page.goto('http://club-arena.test/');
  await page.addStyleTag({ content: fixture.css });
  await page.evaluate((cards) => Object.assign(window, { fixtureCards: cards }), {
    view,
    packs: BUYERS[buyer],
  });
  await page.addScriptTag({ content: fixture.javascript });
  await page.waitForLoadState('networkidle');
}

for (const view of ['top-up', 'vault'] as const) {
  test(`eight different package portraits fit the phone in ${view}`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await openPackCards(page, view, 'VIP');
    await expect(page.locator('[data-tier]')).toHaveCount(8);
    const portraits = await page.locator('[data-tier]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        return [style.backgroundImage, style.backgroundPosition].join(' ');
      })
    );
    expect(portraits).toHaveLength(8);
    expect(portraits.some((value) => value.startsWith('none'))).toBe(false);
    expect(new Set(portraits).size).toBe(8);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(393);
  });
}

/** Every rendered line of the pack copy, against the content area inside the slim chrome (1105 x 1133). */
const strayCopy = (page: Page) =>
  page.evaluate(() => {
    const stray: string[] = [];
    const cards = [...document.querySelectorAll('.diamond-package')];
    for (const card of cards) {
      const shell = [card, ...card.querySelectorAll('*')].find((node) =>
        getComputedStyle(node).borderImageSource.includes('chrome-stat.webp')
      )!;
      const box = shell.getBoundingClientRect();
      const badge = card.querySelector('.diamond-package__badge')?.getBoundingClientRect();
      const art = card.querySelector('.diamond-package__art')!.getBoundingClientRect();
      if (badge && badge.bottom > art.top + 1) stray.push(`the badge covers the art`);
      const plate = {
        left: box.left + (box.width * 200) / 1105,
        right: box.left + (box.width * 905) / 1105,
        top: box.top + (box.height * 193) / 1133,
        bottom: box.top + (box.height * 907) / 1133,
      };
      for (const copy of card.querySelectorAll(
        '.diamond-package__diamonds, .diamond-package__bonus'
      )) {
        const size = parseFloat(getComputedStyle(copy).fontSize);
        const range = document.createRange();
        range.selectNodeContents(copy);
        for (const line of range.getClientRects())
          if (
            line.left < plate.left - 0.5 ||
            line.right > plate.right + 0.5 ||
            line.top < plate.top - 0.5 ||
            line.bottom > plate.bottom + 0.5
          )
            stray.push(
              `${copy.textContent}: ${[line.left - plate.left, plate.right - line.right, line.top - plate.top, plate.bottom - line.bottom].map((n) => n.toFixed(1)).join(' ')}`
            );
        if (size < 12) stray.push(`${copy.textContent}: ${size}px`);
        for (let node: Element | null = copy; node && node !== card; node = node.parentElement)
          if (
            node.scrollWidth > node.clientWidth + 1 &&
            getComputedStyle(node).display !== 'inline'
          )
            stray.push(`${copy.textContent}: cut off`);
      }
    }
    return { cards: cards.length, stray };
  });

for (const [width, height] of [
  [360, 740],
  [390, 844],
  [430, 932],
  [1280, 900],
])
  for (const buyer of Object.keys(BUYERS) as Array<keyof typeof BUYERS>)
    test(`top-up pack copy stays on the black plate at ${width}px: ${buyer}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openPackCards(page, 'top-up', buyer);
      await expect(page.locator('.diamond-package__bonus')).toHaveCount(8);
      expect(await strayCopy(page)).toEqual({ cards: 8, stray: [] });
    });

for (const [width, height] of [
  [360, 740],
  [390, 844],
  [430, 932],
  [1280, 900],
])
  for (const buyer of Object.keys(BUYERS) as Array<keyof typeof BUYERS>)
    test(`Diamond Vault pack copy and badges keep their own space at ${width}px: ${buyer}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await openPackCards(page, 'vault', buyer);
      await expect(page.locator('[class*=bonusBadge]')).toHaveCount(8);
      const stray = await page.evaluate(() => {
        const found: string[] = [];
        const lines = (node: Element) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return [...range.getClientRects()];
        };
        for (const badge of document.querySelectorAll('[class*=bonusBadge]')) {
          const card = badge.closest('button')!;
          const box = card.getBoundingClientRect();
          const plate = badge.getBoundingClientRect();
          const label = `${card.textContent}`;
          if (parseFloat(getComputedStyle(badge).fontSize) < 12) found.push(`${label}: badge type`);
          // The badge raster's chamfered chrome takes 7% at each end.
          for (const line of lines(badge))
            if (
              line.left < plate.left + plate.width * 0.07 ||
              line.right > plate.right - plate.width * 0.07 ||
              line.top < plate.top ||
              line.bottom > plate.bottom
            )
              found.push(`${label}: badge copy leaves its plate`);
          const others = [
            ...card.querySelectorAll(
              '[class*=popularBadge], [class*=pkgLabel], [class*=pkgAmount]'
            ),
          ].flatMap((node) =>
            node.className.includes('popularBadge') ? [node.getBoundingClientRect()] : lines(node)
          );
          for (const other of others)
            if (
              other.left < plate.right &&
              other.right > plate.left &&
              other.top < plate.bottom &&
              other.bottom > plate.top
            )
              found.push(`${label}: badge covers other copy`);
          // The side rails of the card's shell are 5% wide.
          for (const node of card.querySelectorAll('[class*=pkgAmount], [class*=pkgSub]'))
            for (const line of lines(node))
              if (line.right > box.right - box.width * 0.05)
                found.push(`${label}: copy on the rail`);
        }
        return found;
      });
      expect(stray).toEqual([]);
    });
